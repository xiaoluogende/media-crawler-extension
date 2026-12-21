// 弹窗的渲染测试。
//
// 走的是真的 popup.js：桩掉 chrome.* 和 DOM，然后让 init() → runScan() 这条真实
// 链路跑完，直接断言最后写进 programList.innerHTML 的那段 HTML。
//
// 重点：节目区留哪一条。
//   - 抖音推荐流靠 视频id↔媒体token 的映射精确收窄到**当前这个视频**（第 9 节）——
//     这是"刷一条多一张卡"的根治手段。
//   - 映射不可用时退回"请求活动"排序：先刷长视频再切短视频，留下的必须是短视频。
//     体积是 URL 的静态属性，永远不反映"现在在看哪个"。
//   - 认不出来时不折叠（宁可让用户自己挑，也不猜）。
//
// Run: node test/popup.test.js
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var ROOT = path.join(__dirname, '..');

// ---------- 极简 DOM ----------
function makeEl(tag) {
  var el = {
    tagName: String(tag || 'div').toUpperCase(),
    textContent: '',
    value: '',
    style: {},
    disabled: false,
    children: [],
    _classes: {},
    _listeners: {},
    classList: {
      add: function (c) { el._classes[c] = true; },
      remove: function (c) { delete el._classes[c]; },
      contains: function (c) { return !!el._classes[c]; },
      toggle: function (c) { el._classes[c] ? delete el._classes[c] : (el._classes[c] = true); }
    },
    addEventListener: function (type, fn) { el._listeners[type] = fn; },
    appendChild: function (c) { el.children.push(c); return c; },
    removeChild: function (c) { var i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); return c; },
    querySelector: function () { return makeEl('div'); },
    querySelectorAll: function () { return []; },
    getAttribute: function () { return null; },
    setAttribute: function () {},
    closest: function () { return null; }
  };
  // escHtml() 是 createElement + textContent + innerHTML 取转义结果，桩里得真转义
  var text = '';
  Object.defineProperty(el, 'textContent', {
    get: function () { return text; },
    set: function (v) { text = v == null ? '' : String(v); }
  });
  Object.defineProperty(el, 'innerHTML', {
    get: function () {
      return text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    },
    set: function (v) { el._html = String(v); }
  });
  el._html = '';
  return el;
}

function makeDocument() {
  var byId = {};
  // 这两个是真控件，初值跟 popup.html 里一致 —— 否则 filterItems() 拿到的值是 ''，
  // 会把所有资源都过滤掉，裸列表看起来是空的。
  byId['type-filter'] = makeEl('select');
  byId['type-filter'].value = 'all';
  byId['filter'] = makeEl('input');
  byId['filter'].value = '';
  return {
    title: '',
    getElementById: function (id) {
      if (!byId[id]) byId[id] = makeEl('div');
      return byId[id];
    },
    createElement: function (t) { return makeEl(t); },
    querySelectorAll: function () { return []; },
    querySelector: function () { return null; },
    addEventListener: function () {},
    _byId: byId
  };
}

// ---------- 媒体样本 ----------
var MB = 1048576;
var T0 = Date.now();
function ago(ms) { return T0 - ms; }

// 一条抖音式的混流视频。hits 是它被请求的时刻，背景脚本会一直往里追加
// （见 background.js 的 noteHit）—— 判据全在这上面。
function muxed(url, sizeMB, hits) {
  hits = hits || [];
  return {
    url: url,
    kind: 'video', muxed: true, container: 'mp4',
    groupId: 'dy:' + url,
    pageTitle: '说一天到晚笑哈哈',
    size: Math.round(sizeMB * 1048576),
    hits: hits,
    lastSeen: hits.length ? hits[hits.length - 1] : 0,
    timestamp: hits.length ? hits[hits.length - 1] : 0,
    origin: 'network'
  };
}

// 一条持续在播的 URL：过去 60 秒里每 2 秒拉一次，最后一次就在刚刚。
function streaming() {
  var h = [];
  for (var t = 60000; t >= 0; t -= 2000) h.push(ago(t));
  return h;
}
// 已经停了 msAgo 毫秒的一条（之前也一直在播）。
function playedThenStopped(msAgo) {
  var h = [];
  for (var t = msAgo + 60000; t >= msAgo; t -= 2000) h.push(ago(t));
  return h;
}

var V_BIG = 'https://v3-web.douyinvod.com/aaa/1111/video/tos/cn/big.mp4';    // 100MB 长视频
var V_SMALL = 'https://v3-web.douyinvod.com/bbb/2222/video/tos/cn/small.mp4'; // 5MB 短视频

// ---------- 启动 ----------
function boot(opts) {
  opts = opts || {};
  var doc = makeDocument();
  var tabSent = [];
  var runtimeSent = [];
  var intervals = [];

  var sandbox = {
    console: { log: function () {}, warn: function () {}, error: function () {} },
    document: doc,
    navigator: { clipboard: { writeText: function () {} } },
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    setInterval: function (fn) { intervals.push(fn); return intervals.length; },
    clearInterval: function () {},
    Promise: Promise, Map: Map, Set: Set, JSON: JSON, Math: Math, Date: Date,
    URL: URL, Uint8Array: Uint8Array, ArrayBuffer: ArrayBuffer,
    chrome: {
      runtime: {
        lastError: null,
        sendMessage: function (msg, cb) {
          runtimeSent.push(msg);
          if (msg.action === 'getMedia') {
            var resp = { media: opts.media || [], awemeMap: opts.awemeMap || {} };
            // 现读，测试中途改 opts.currentAwemeId 就能模拟"用户刷到了下一条"
            if ('currentAwemeId' in opts) resp.currentAwemeId = opts.currentAwemeId;
            if ('contextVersion' in opts) resp.contextVersion = opts.contextVersion;
            cb(resp);
            return;
          }
          if (cb) cb({ success: true, ok: true });
        },
        onMessage: { addListener: function () {} },
        openOptionsPage: function () {}
      },
      tabs: {
        query: function (q, cb) { cb([{ id: 1, url: opts.pageUrl || 'https://www.douyin.com/?recommend=1' }]); },
        sendMessage: function (tabId, msg, cb) {
          tabSent.push({ tabId: tabId, msg: msg });
          if (msg.action === 'ping') { cb({ ok: true }); return; }
          if (msg.action === 'scan') {
            var scanResp = { media: [], playing: opts.playing || [],
              context: opts.context || { noteId: '', awemeId: '', since: 0 } };
            if ('contextVersion' in opts) scanResp.contextVersion = opts.contextVersion;
            cb(scanResp);
            return;
          }
          cb && cb({});
        }
      },
      scripting: { executeScript: function (o, cb) { cb && cb(); } },
      storage: {
        local: { get: function (k, cb) { cb({}); } },
        onChanged: { addListener: function () {} }
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  // popup.html 先加载 note-group.js（popup.js 把 imageKey 委托给它），再加载 popup.js
  ['content/note-group.js', 'popup/popup.js'].forEach(function (rel) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sandbox, { filename: rel });
  });
  return {
    sandbox: sandbox, doc: doc, opts: opts, tabSent: tabSent, runtimeSent: runtimeSent,
    programList: doc.getElementById('program-list'),
    // 手动催一次 popup 的轮询（startPolling 注册的那个回调）
    poll: function () { intervals.forEach(function (fn) { fn(); }); }
  };
}

function settle() {
  var p = Promise.resolve();
  for (var i = 0; i < 6; i++) p = p.then(function () { return new Promise(function (r) { setImmediate(r); }); });
  return p;
}
// 模拟点击节目卡片上的按钮（data-act）
function clickCard(app, gidx, act) {
  var fakeCard = makeEl('div');
  fakeCard.getAttribute = function (k) { return k === 'data-gidx' ? String(gidx) : null; };
  var btn = { disabled: false, getAttribute: function (k) { return k === 'data-act' ? act : null; } };
  var target = {
    closest: function (sel) {
      if (sel === 'button[data-act]') return btn;
      if (sel === '.program-card') return fakeCard;
      return null;
    }
  };
  app.programList._listeners.click({ target: target, stopPropagation: function () {} });
}
var clickCard21 = clickCard;
function cards(html) { return (html.match(/data-act="muxed"/g) || []).length; }

// ---------- 1. 长视频之后切到短视频，留下的必须是短视频 ----------
//
// 用户报的原话：先刷到一个时间长的视频，再继续刷下一个，插件就判断上一个是长视频
// 字节数大，于是下载的还是上一个。100MB 那条的请求早就停了，5MB 那条正在拉。
var app = boot({
  media: [
    muxed(V_BIG, 100, playedThenStopped(1500)),   // 1.5 秒前停的，但确实停了
    muxed(V_SMALL, 5, [ago(400), ago(200), ago(50)])
  ]
});

settle().then(function () {
  var html = app.programList._html;
  assert.strictEqual(cards(html), 1, '节目区只有一张卡片');
  assert.ok(/5\.0MB/.test(html), '留下的是正在播的那条（5.0MB），不是字节数更大的 100MB');
  assert.ok(!/100\.0MB/.test(html), '旧的长视频不占节目卡片');
  assert.ok(/正在加载/.test(html), '并且标明判据是"正在加载"');

  // 其余的下放到「其他媒体资源」，一条都没丢
  var raw = app.doc.getElementById('media-list')._html;
  assert.strictEqual((raw.match(/data-idx="/g) || []).length, 2,
    '两条都还在裸列表里，想下哪条自己挑');

  // ---------- 2. 同一部片子的多条 URL：恰好同时被请求时，取更完整的那档 ----------
  // 抖音一个页面会抓好几条同路径不同签名的 URL。它们是同一时刻拉下来的
  // （recent 和 age 都一样），这时才轮到体积说话 —— 但它只在这一层说话。
  var same = boot({
    media: [
      muxed('https://x/1/video/tos/cn/a.mp4', 29.0, [ago(300)]),
      muxed('https://x/2/video/tos/cn/b.mp4', 14.9, [ago(300)]),
      muxed('https://x/3/video/tos/cn/c.mp4', 51.4, [ago(300)]),
      muxed('https://x/4/video/tos/cn/d.mp4', 2.4, [ago(300)])
    ]
  });
  return settle().then(function () {
    var h = same.programList._html;
    assert.strictEqual(cards(h), 1, '同一部片子只留一张卡');
    assert.ok(/51\.4MB/.test(h), '一样新的话取更完整的那档');
    assert.strictEqual((same.doc.getElementById('media-list')._html.match(/data-idx="/g) || []).length, 4,
      '另外三条在裸列表里');

    // ---------- 3. 内容脚本直接读到在播的那条 → 体积更小也它赢 ----------
    var live = boot({
      media: [muxed(V_BIG, 100, streaming()), muxed(V_SMALL, 5, [])],
      playing: [V_SMALL]
    });
    return settle().then(function () {
      var lh = live.programList._html;
      assert.strictEqual(cards(lh), 1, '还是一张卡片');
      assert.ok(/5\.0MB/.test(lh), '从 <video> 上读到的在播那条胜出，哪怕它更小');
      assert.ok(/正在播放/.test(lh), '标明是观测到的在播');

      // ---------- 4. 全都很久没动静 → 不折叠，也不假装知道 ----------
      var cold = boot({
        media: [
          muxed(V_BIG, 100, playedThenStopped(30 * 60 * 1000)),
          muxed(V_SMALL, 5, playedThenStopped(20 * 60 * 1000))
        ]
      });
      return settle().then(function () {
        var ch = cold.programList._html;
        assert.strictEqual(cards(ch), 2, '认不出来就一张都不动 —— 宁可让用户自己挑');
        assert.ok(/没有近期请求记录/.test(ch), '并且说清楚为什么没有替他选');
        assert.ok(/program-hint/.test(ch), '提示行渲染出来了');

        // ---------- 5. 当前页面上下文能排除掉上一个视频 ----------
        // 内容脚本报了"第 10 秒时切到了这一篇"。100MB 那条最后一次请求在第 20 秒，
        // 在那之前 —— 不属于当前页面。
        var noted = boot({
          media: [
            muxed(V_BIG, 100, [ago(20000)]),
            muxed(V_SMALL, 5, [ago(5000)])
          ],
          context: { noteId: '7660438885171875118', since: ago(10000) }
        });
        return settle().then(function () {
          var nh = noted.programList._html;
          assert.strictEqual(cards(nh), 1, '只留当前这篇笔记的');
          assert.ok(/5\.0MB/.test(nh), '切换之后才被请求的那条');
          assert.ok(/当前页面/.test(nh), '标明判据是页面归属');

          // ---------- 6. B站的 DASH 配对卡片不能被合并掉 ----------
          var dash = [
            { url: 'https://x/upgcxcode/1/2/100/100-1-30080.m4s', kind: 'video', code: 30080,
              groupId: 'path:/upgcxcode/1/2/100/100', size: 500, timestamp: T0, hits: [T0] },
            { url: 'https://x/upgcxcode/3/4/200/200-1-30080.m4s', kind: 'video', code: 30080,
              groupId: 'path:/upgcxcode/3/4/200/200', size: 600, timestamp: T0, hits: [T0] }
          ];
          var bili = boot({ media: dash });
          return settle().then(function () {
            var b = bili.programList._html;
            assert.strictEqual((b.match(/data-act="merge"/g) || []).length, 2,
              'B站的两个节目还是两张卡 —— 只合并 muxed 的那种');

            // ---------- 7. 同名卡片必须区分得开 ----------
            var hls = boot({
              media: [
                { url: 'https://x/a/index.m3u8', kind: 'stream', container: 'hls',
                  groupId: 'g1', pageTitle: '同一个标题', timestamp: T0, hits: [T0] },
                { url: 'https://x/b/index.m3u8', kind: 'stream', container: 'hls',
                  groupId: 'g2', pageTitle: '同一个标题', timestamp: T0, hits: [T0] }
              ]
            });
            return settle().then(function () {
              var m = hls.programList._html;
              var titles = m.match(/class="program-title"[^>]*>([^<]*)</g) || [];
              assert.strictEqual(titles.length, 2, '两条 HLS 各一张卡');
              assert.notStrictEqual(titles[0], titles[1],
                '同名卡片补上 URL 尾巴分开：' + titles.join(' | '));

              // ---------- 8. 音视频分成两条流 → 配成一个节目，标签分开 ----------
              // 实测：100MB 的长视频，扫出来两条都叫「视频」。下载求证后一条纯画面、
              // 一条纯声音，而节目卡拿的是画面那条 —— 下下来是部没声音的片子。
              // 真实地址（用户从弹窗里复制出来的，2026-09-19）。两条的媒体段不同：
              // media-video-hvc1 / media-audio-und-mp4a → groupId 不同 → 各自成组，
              // 正是要靠 pairSplitTracks 配起来的那种。
              var VTRACK = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' +
                'oglAKk2agAAQ34SvkqiIAzIC0PPriAagvT2AB/media-video-hvc1/?a=6383&br=233' +
                '&mime_type=video_mp4&signature=ad9230bbddf563effe52d9780df19260';
              var ATRACK = VTRACK.replace('/media-video-hvc1/', '/media-audio-und-mp4a/');
              var split = boot({
                media: [
                  { url: VTRACK, kind: 'video', muxed: true, container: 'mp4', site: 'douyin',
                    groupId: 'dy:/video/tos/cn/tos-cn-ve-15/oglAKk2/media-video-hvc1/', pageTitle: '英语口语练习跟读',
                    size: 68.9 * MB, hits: [ago(300)], timestamp: ago(300), origin: 'network' },
                  { url: ATRACK, kind: 'audio', muxed: false, container: 'mp4', site: 'douyin',
                    groupId: 'dy:/video/tos/cn/tos-cn-ve-15/oglAKk2/media-audio-und-mp4a/', pageTitle: '英语口语练习跟读',
                    size: 17.8 * MB, hits: [ago(300)], timestamp: ago(300), origin: 'network' }
                ]
              });
              return settle().then(function () {
                var sh = split.programList._html;
                assert.strictEqual(cards(sh), 0, '不再是"已混流"那一张卡 —— 它根本不是混流的');
                assert.strictEqual((sh.match(/data-act="merge"/g) || []).length, 1,
                  '配成一张"视频 + 音频"的卡，完整视频按钮可用');
                assert.ok(!/disabled/.test(sh), '两条流都在，合并按钮不该是灰的');
                assert.ok(/视频流/.test(sh) && /音频流/.test(sh),
                  '卡片上视频和音频是两个不同的标签');

                // 裸列表里两条也必须叫得不一样 —— 用户就是在这里分不清的
                var sraw = split.doc.getElementById('media-list')._html;
                assert.ok(/抖音视频轨/.test(sraw), '画面那条标成"视频轨"（它没有声音）');
                assert.ok(/抖音音频/.test(sraw), '声音那条标成"音频"');
                // 旧的那种"什么都叫抖音视频"的写法不能再出现（"抖音视频轨 · "不算）
                assert.strictEqual((sraw.match(/抖音视频 ·/g) || []).length, 0,
                  '不再有笼统的「抖音视频」标签同时指两种东西');
                assert.strictEqual((sraw.match(/抖音视频轨/g) || []).length, 1, '只有画面那条叫视频轨');
                assert.strictEqual((sraw.match(/抖音音频/g) || []).length, 1, '只有声音那条叫音频');
                assert.strictEqual((sraw.match(/data-idx="/g) || []).length, 2,
                  '两条都还在裸列表里，想单独下哪条都行');

                // ---------- 9. 节目区只留当前这个视频 ----------
                // 一条条刷下去时，刷过的视频不该各留一张卡 —— 那就是"过多过杂"。
                // 靠的是 视频id↔媒体token 的映射（内容脚本从 feed 接口响应里读出来的，
                // 实测抖音推荐流一个视频 = 一个 token，画轨音轨共用）。
                var TOK_NOW = 'oQpCAS0gP2QT7IoiAaTgnIAYgPiBAuAuAaEOq';
                var TOK_OLD = 'okEAANvfOLXRsJA9zfnqBAFssAYDDEgAANqM6B';
                var dy = function (tok, track) {
                  return 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' +
                    tok + '/' + track + '/?mime_type=video_mp4';
                };
                var curId = '7678922799968226598';

                // 一条媒体。画轨在适配器眼里是"已混流"的（抖音的默认判断），音轨不是。
                var track = function (url, kind, sizeMB) {
                  var it = muxed(url, sizeMB, [ago(9000)]);
                  it.kind = kind;
                  it.muxed = kind === 'video';
                  return it;
                };
                // 刷过两条：上一条（画轨+音轨）和当前这一条（画轨+音轨）
                var scrolled = [
                  track(dy(TOK_OLD, 'media-video-hvc1'), 'video', 30),
                  track(dy(TOK_OLD, 'media-audio-und-mp4a'), 'audio', 8),
                  track(dy(TOK_NOW, 'media-video-hvc1'), 'video', 68.9),
                  track(dy(TOK_NOW, 'media-audio-und-mp4a'), 'audio', 17.8)
                ];
                var map = {};
                map[TOK_NOW] = curId;
                map[TOK_OLD] = '7676534225621478563';

                var only = boot({
                  media: scrolled,
                  awemeMap: map,
                  context: { noteId: '', awemeId: curId, since: 0 }
                });
                return settle().then(function () {
                  var oh = only.programList._html;
                  assert.strictEqual((oh.match(/68\.9MB/g) || []).length + (oh.match(/17\.8MB/g) || []).length > 0,
                    true, '当前视频的卡片在');
                  assert.ok(!/30\.0MB|8\.0MB/.test(oh), '刷过的上一条不再占节目卡片');
                  assert.strictEqual(only.doc.getElementById('program-count').textContent, '（1）',
                    '节目区只有当前这一条');
                  // 「其他媒体资源」也只剩当前视频自己的几条流 —— 刷过去的那个视频
                  // 在插件里不留任何痕迹（用户的规矩：那是他不喜欢的内容）。
                  assert.strictEqual(
                    (only.doc.getElementById('media-list')._html.match(/data-idx="/g) || []).length, 2,
                    '其他资源里只剩当前视频自己的画轨 + 音轨');
                  assert.ok(!/30\.0MB|8\.0MB/.test(only.doc.getElementById('media-list')._html),
                    '上一个视频连一行都不留');

                  // 映射没建立起来时：这些条目都是 UNKNOWN（身份未确认）——
                  // v1.1 起身份优先于时间：**不再按时间猜着显示**，宁可等映射到达。
                  var noMap = boot({
                    media: scrolled,
                    awemeMap: {},
                    context: { noteId: '', awemeId: curId, since: 0 }
                  });
                  return settle().then(function () {
                    var nh = noMap.programList._html;
                    assert.ok(!/30\.0MB|68\.9MB/.test(nh),
                      '身份未确认（UNKNOWN）的资源不进入当前视频卡片，也不按时间猜');
                    assert.strictEqual(
                      (noMap.doc.getElementById('media-list')._html.match(/data-idx="/g) || []).length, 0,
                      '裸列表也不显示身份未确认的抖音资源');
                    var eh = noMap.doc.getElementById('empty-hint').textContent;
                    assert.ok(/等待视频归属|待确认/.test(eh),
                      '要告诉用户在等归属信息，而不是一片空白 | hint=' + eh + ' | status=' + noMap.doc.getElementById('status-bar').textContent);

                    // ---------- 10. 当前视频 id 每次轮询都要刷新 ----------
                    // 用户报的："视频卡片出现过一次之后就没有刷新了，点击清除之后
                    // 接下来的视频卡片无内容、只有其他资源在增加。"
                    // 根因：id 只在打开弹窗那一次扫到，之后一直停在第一条 —— 新来的
                    // 媒体一条都匹配不上旧 token，节目区就空了。
                    var A_ID = '7678922799968226598';
                    var B_ID = '7676534225621478563';
                    var T_A = 'oQpCAS0gP2QT7IoiAaTgnIAYgPiBAuAuAaEOq';
                    var T_B = 'okEAANvfOLXRsJA9zfnqBAFssAYDDEgAANqM6B';
                    var rollMap = {};
                    rollMap[T_A] = A_ID;
                    rollMap[T_B] = B_ID;

                    var roll = boot({
                      media: [
                        track(dy(T_A, 'media-video-hvc1'), 'video', 10),
                        track(dy(T_B, 'media-video-hvc1'), 'video', 20)
                      ],
                      awemeMap: rollMap,
                      currentAwemeId: A_ID,          // 打开弹窗时在看 A
                      context: { noteId: '', awemeId: A_ID, since: 0 }
                    });
                    return settle().then(function () {
                      assert.ok(/10\.0MB/.test(roll.programList._html),
                        '打开时是 A 那条');

                      // 用户继续往下刷 —— 后台的 currentAwemeId 变了，弹窗还没重新扫过
                      roll.opts.currentAwemeId = B_ID;
                      roll.poll();
                      return settle().then(function () {
                        var rh = roll.programList._html;
                        assert.ok(/20\.0MB/.test(rh), '轮询一次，卡片跟着刷成 B 那条 | html=' + rh.slice(0, 300));
                        assert.ok(!/10\.0MB/.test(rh), 'A 那条不再占节目卡片');

                        // 反过来：后台说"这个页面没有这个锚点"时不许再筛
                        // 这个页面没有锚点了（换站点、换布局）→ 不筛，退回老行为。
                        // 老行为是"所有混流卡收敛成一张、按活动/体积挑"，所以这里会
                        // 变成 B（20MB）—— 和上面被筛选强制成 A 正好相反，说明筛选确实
                        // 关掉了。**关键是它不是空面板。**
                        roll.opts.currentAwemeId = '';
                        roll.poll();
                        return settle().then(function () {
                          assert.strictEqual(
                            roll.doc.getElementById('program-count').textContent, '（1）',
                            '锚点消失 → 不筛 → 退回老行为，一张卡，不是空面板');
                          assert.ok(/20\.0MB/.test(roll.programList._html),
                            '退回老判据挑出来的那条（体积更大的 B）');
                        });
                      });
                    });
                  });
                });
              });
            });
          });
        });
      });
    });
  });
}).then(function () {
  // ---------- 10. 卡片标题取"最可信 + 最新"，不用 items[0] ----------
  //
  // 一组里混着两种条目：网络抓到的（标题是抓取那一刻的）和 feed 给的（desc）。
  // 以前取 items[0]（最早入库那条），常常是上一个视频的名字 —— 而体积取的是最大
  // 那条，于是"大小变了、名字没变"。
  var TOK_T = 'oAWEMETOKEN0123456789abcdef';
  var U_OLD = 'https://v3-web.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOK_T + '/media-video-hvc1/?a=1';
  var U_NEW = 'https://v3-web.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOK_T + '/media-video-hvc1/?a=2';
  var CUR = '7715000000000000001';
  var app10 = boot({
    currentAwemeId: CUR,
    awemeMap: (function () { var m = {}; m[TOK_T] = CUR; return m; })(),
    media: [
      Object.assign(muxed(U_OLD, 30, [ago(3000)]), {
        pageTitle: '上一个视频的文案', groupId: 'dy:' + CUR, awemeAtCapture: CUR
      }),
      Object.assign(muxed(U_NEW, 12, [ago(100)]), {
        pageTitle: '当前视频的文案', origin: 'aweme', groupId: 'dy:' + CUR, awemeAtCapture: CUR
      })
    ]
  });
  return settle().then(function () {
    var html = app10.programList._html;
    assert.ok(/当前视频的文案/.test(html), '卡片标题要用 feed 给的 desc');
    assert.ok(!/上一个视频的文案/.test(html), '不能取最早入库那条的旧标题');
  });
}).then(function () {
  // ---------- 11. 没有映射时：只信 feed 条目，不掺"按时间猜"的 ----------
  //
  // 实测：别的视频的音轨被算进当前这条（9.0MB 对 4.8MB），标题却一样 —— 因为
  // 按时间猜出来的归属被一起改名了。没有映射时，feed 条目是唯一权威的。
  var CUR2 = '7715000000000000002';
  var app11 = boot({
    currentAwemeId: CUR2,
    media: [
      // 网络抓到的：只能按时间归属（猜的），30MB
      Object.assign(muxed('https://v3-web.douyinvod.com/x/1/video/tos/cn/a.mp4', 30, [ago(80)]), {
        pageTitle: '当前视频的文案', groupId: 'dy:' + CUR2, awemeAtCapture: CUR2
      }),
      // feed 给的：desc / 地址 / id 同源（权威），12MB
      Object.assign(muxed('https://v3-web.douyinvod.com/x/2/video/tos/cn/b.mp4', 12, [ago(60)]), {
        pageTitle: '当前视频的文案', origin: 'aweme', groupId: 'dy:' + CUR2, awemeAtCapture: CUR2
      })
    ]
  });
  return settle().then(function () {
    var html = app11.programList._html;
    assert.ok(/12\.0MB/.test(html), '没有映射时用 feed 给的那条（权威）');
    assert.ok(!/30\.0MB/.test(html), '按时间猜的那条不能混进来');
  });
}).then(function () {
  // ---------- 12. 抖音：feed 的完整文件不能被"有独立音频轨"否定 ----------
  //
  // 播放器为 MSE 拉的是分离轨（media-video / media-audio），而 feed 的 play_addr
  // 是完整单文件。以前只要页面上有音频轨，就把所有"已混流"的视频降级成"只有画面"，
  // 逼着走合并 —— 而抖音合并要页面内 fetch，CORS 死结必然失败，最后退成
  // "浏览器直接下载"，文件名变成主机名（实测 douyin.com）。
  //
  // 三条 URL 用同一个 token（真实场景就是如此），这样收窄阶段三条都会留下，
  // 才会走到"有独立音频轨 → 降级"那一步。
  var CUR3 = '7715000000000000003';
  var TOK3 = 'oMUXEDGUARD0123456789abcd';
  var B3 = 'https://v3-web.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOK3 + '/';
  var app12 = boot({
    currentAwemeId: CUR3,
    awemeMap: (function () { var m = {}; m[TOK3] = CUR3; return m; })(),
    media: [
      Object.assign(muxed(B3 + 'media-video-hvc1/?a=1', 30, [ago(80)]), {
        pageTitle: '当前视频的文案', groupId: 'dy:' + CUR3, awemeAtCapture: CUR3
      }),
      {
        url: B3 + 'media-audio-und-mp4a/?a=1',
        kind: 'audio', muxed: false, container: 'mp4', groupId: 'dy:' + CUR3,
        pageTitle: '当前视频的文案', size: 4 * 1048576,
        hits: [ago(70)], lastSeen: ago(70), timestamp: ago(70),
        origin: 'network', awemeAtCapture: CUR3
      },
      Object.assign(muxed(B3 + '?a=2', 34, [ago(60)]), {
        pageTitle: '当前视频的文案', groupId: 'dy:' + CUR3,
        awemeAtCapture: CUR3, origin: 'aweme'
      })
    ]
  });
  return settle().then(function () {
    var html = app12.programList._html;
    assert.ok(/data-act="muxed"/.test(html), 'feed 的完整文件要用单文件下载');
    assert.ok(!/data-act="merge"/.test(html), '不能逼着走合并（抖音合并必失败）');
  });
}).then(function () {
  // ---------- 18. v1.1：conflict 条目不参与任何卡片 ----------
  // 同一 token 被映射到两个不同的视频 → 后台标 conflict。这种条目不能显示、
  // 更不能被下载（宁可不显示，也不能张冠李戴）。
  var CUR18 = '7718000000000000018';
  var CONFLICT_U = 'https://v3-web.douyinvod.com/video/tos/cn/tos-cn-ve-15/oCONFLICTV11TOKEN0000000001/media-video-hvc1/?a=1';
  var GOOD_U = 'https://v3-web.douyinvod.com/video/tos/cn/tos-cn-ve-15/oGOODV11TOKEN00000000000001/?a=1';
  var app18 = boot({
    currentAwemeId: CUR18,
    awemeMap: (function () { var m = {}; m['oGOODV11TOKEN00000000000001'] = CUR18; return m; })(),
    media: [
      Object.assign(muxed(GOOD_U, 9, [ago(70)]), {
        pageTitle: '正常那条', origin: 'aweme', groupId: 'dy:' + CUR18, awemeAtCapture: CUR18
      }),
      Object.assign(muxed(CONFLICT_U, 44, [ago(60)]), {
        pageTitle: '冲突那条', origin: 'network', ownership: 'conflict',
        awemeExact: false, awemeAtCapture: '', groupId: 'dy:tok:oCONFLICTV11TOKEN0000000001'
      })
    ]
  });
  return settle().then(function () {
    var h18 = app18.programList._html;
    assert.ok(/9\.0MB/.test(h18), '身份确认的条目照常显示');
    assert.ok(!/44\.0MB/.test(h18), 'conflict 条目不能进节目卡片');
    assert.ok(!/44\.0MB/.test(app18.doc.getElementById('media-list')._html), 'conflict 条目也不能进裸列表');
  });
}).then(function () {
  // ---------- 19. v1.1：旧上下文的扫描结果不能覆盖新状态 ----------
  // 快速连滑时，前一条的异步扫描结果可能晚到 —— 它带的 contextVersion 比当前已知的
  // 小，必须丢弃（而不是把新视频的卡片刷回上一条）。
  var CUR19 = '7719000000000000019';
  var app19 = boot({
    currentAwemeId: CUR19,
    context: { noteId: '', awemeId: CUR19, since: 0 },
    contextVersion: 5,
    media: [
      Object.assign(muxed('https://v3-web.douyinvod.com/video/tos/cn/tos-cn-ve-15/oCTX19TOKEN000000000000001/?a=1', 11, [ago(70)]), {
        pageTitle: '当前视频（版本 5）', origin: 'aweme', groupId: 'dy:' + CUR19, awemeAtCapture: CUR19
      })
    ]
  });
  return settle().then(function () {
    assert.ok(/11\.0MB/.test(app19.programList._html), '初始上下文（版本 5）的卡片正常显示');
    // 旧版本的扫描结果迟到：版本 3 < 5，且内容属于"上一条"
    app19.opts.contextVersion = 3;
    app19.opts.media = [
      Object.assign(muxed('https://v3-web.douyinvod.com/video/tos/cn/tos-cn-ve-15/oCTX19TOKEN000000000000001/?a=1', 77, [ago(70)]), {
        pageTitle: '旧上下文的视频', origin: 'aweme', groupId: 'dy:' + CUR19, awemeAtCapture: CUR19
      })
    ];
    app19.doc.getElementById('btn-rescan')._listeners.click();
    return settle().then(function () {
      var h19 = app19.programList._html;
      assert.ok(/11\.0MB/.test(h19), '旧上下文的扫描结果被丢弃：仍显示版本 5 的内容');
      assert.ok(!/77\.0MB/.test(h19), '旧版本结果不能覆盖新状态');
      // 新版本的扫描结果（6 > 5）正常应用
      app19.opts.contextVersion = 6;
      app19.doc.getElementById('btn-rescan')._listeners.click();
      return settle().then(function () {
        assert.ok(/77\.0MB/.test(app19.programList._html), '新版本的扫描结果正常应用');
      });
    });
  });
}).then(function () {
  // ---------- 20. 下载文件名用干净标题（rawTitle），不能退回主机名 ----------
  // 程序卡片的 group 以前只有 title、没有 rawTitle：disambiguateTitles 给重名卡片
  // 加 " · 尾巴" 之后，或者 fileBase(undefined) 退回主机名 —— 文件名会变成
  // www.douyin.com.mp4。现在 rawTitle 是干净标题，文件名用它。
  var CUR20 = '7720000000000000020';
  var app20 = boot({
    currentAwemeId: CUR20,
    awemeMap: (function () { var m = {}; m['oFILENAMEV11TOKEN00000000001'] = CUR20; return m; })(),
    media: [
      Object.assign(muxed('https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/oFILENAMEV11TOKEN00000000001/?a=1', 10, [ago(70)]), {
        pageTitle: '文件名应该是这个标题', origin: 'aweme',
        groupId: 'dy:' + CUR20, awemeAtCapture: CUR20
      })
    ]
  });
  return settle().then(function () {
    clickCard(app20, 0, 'muxed');
    // 抖音 CDN 走页面内任务（fetchFull → 字节校验 → pageSave），由 DNR 规则补
    // Referer + CORS 响应头；不再交给 chrome.downloads 直接下远端地址（会落成 标题.txt）。
    var job20 = app20.tabSent.filter(function (x) { return x.msg && x.msg.action === 'job'; }).pop();
    assert.ok(job20, '点击后应该发出下载任务');
    assert.strictEqual(job20.msg.mode, 'raw', '没有抓到分离音频轨时是 raw 任务');
    assert.strictEqual(job20.msg.url, 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/oFILENAMEV11TOKEN00000000001/?a=1');
    assert.strictEqual(job20.msg.filename, '文件名应该是这个标题.mp4', '文件名用视频标题');
    assert.ok(job20.msg.filename.indexOf('www.douyin.com') === -1, '文件名不能退回主机名');
    assert.strictEqual(app20.runtimeSent.filter(function (x) { return x && x.action === 'queueEnqueue'; }).length, 0,
      '抖音 CDN 不再走 offscreen 队列（403 拿不到字节），改走页面内带 CORS 的 fetch');
  });
}).then(function () {
  // ---------- 21. 抖音单文件只有画面 → 带上页面抓到的分离音频轨，入队合并 ----------
  // 实测：feed 的 play_addr 单文件可能只有画面（播放器实际放的是 media-video +
  // media-audio 两条分离轨）。抓到当前视频的音频轨时任务变 merge：视频 URL +
  // audioUrl 一起入队，由 offscreen 检查单文件有没有音轨后再决定要不要合并。
  var CUR21 = '7721000000000000021';
  var TOK21 = 'oPLAYADDRV12TOKEN0000000021';
  var ATOK21 = 'oDASHAUDIOV12TOKEN000000021';
  var VIDEO21 = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOK21 + '/?a=6383';
  var AUDIO21 = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + ATOK21 + '/media-audio-und-mp/?a=6383';
  var app21 = boot({
    currentAwemeId: CUR21,
    awemeMap: (function () { var m = {}; m[TOK21] = CUR21; return m; })(),
    media: [
      Object.assign(muxed(VIDEO21, 12, [ago(80)]), {
        pageTitle: '只有画面的那条', origin: 'aweme',
        groupId: 'dy:' + CUR21, awemeAtCapture: CUR21, awemeToken: TOK21
      }),
      {
        url: AUDIO21, kind: 'audio', muxed: false, container: 'mp4',
        groupId: 'dy:tok:' + ATOK21, awemeToken: ATOK21, awemeExact: false,
        awemeAtCapture: CUR21, pageTitle: '只有画面的那条',
        size: 800 * 1024, hits: [ago(40)], lastSeen: ago(40), timestamp: ago(40),
        origin: 'network'
      }
    ]
  });
  return settle().then(function () {
    var html21 = app21.programList._html;
    assert.ok(/data-act="muxed"/.test(html21), '当前视频仍出一张单文件下载卡片');
    clickCard21(app21, 0, 'muxed');
    var j21 = app21.tabSent.filter(function (x) { return x.msg && x.msg.action === 'job'; }).pop();
    assert.ok(j21, '点击后应该发出下载任务');
    assert.strictEqual(j21.msg.mode, 'merge', '有分离音频轨时走页面内合并任务');
    assert.strictEqual(j21.msg.videoUrl, VIDEO21, '视频地址是 feed 的单文件');
    assert.strictEqual(j21.msg.audioUrl, AUDIO21, '要带上当前视频的分离音频轨');
    assert.strictEqual(j21.msg.base, '只有画面的那条', '文件名基名用视频标题');
    assert.strictEqual(j21.msg.skipIfMuxed, true, '单文件自带音轨时直接保存（由 jobMerge 探测）');
  });
}).then(function () {
  // ---------- 22. v1.4：同组内配出 DASH 分离轨对 → 用播放器实际在用的两条轨（Range）合并 ----------
  // play_addr 单文件直接 GET 会被 CDN 403；播放器实际拉的是同 token 的
  // media-video-hvc1 + media-audio-und-mp。token 映射到位后它们和 feed 条目在同一组，
  // 配对是确定性的：用这两条做 merge（ranged: true）。
  var CUR22 = '7722000000000000022';
  var TOK22 = 'oPLAY22TOKEN0000000000000022';
  var DTOK22 = 'oDASH22TOKEN0000000000000022';
  var PLAY22 = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOK22 + '/?a=6383';
  var DV22 = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + DTOK22 + '/media-video-hvc1/?a=6383';
  var DA22 = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + DTOK22 + '/media-audio-und-mp/?a=6383';
  var map22 = {};
  map22[TOK22] = CUR22;
  map22[DTOK22] = CUR22;
  var app22 = boot({
    currentAwemeId: CUR22,
    awemeMap: map22,
    media: [
      Object.assign(muxed(PLAY22, 18, [ago(80)]), {
        pageTitle: 'DASH 配对测试', origin: 'aweme', groupId: 'dy:' + CUR22, awemeAtCapture: CUR22, awemeToken: TOK22
      }),
      Object.assign(muxed(DV22, 15, [ago(60)]), {
        pageTitle: 'DASH 配对测试', origin: 'network', kind: 'video',
        groupId: 'dy:' + CUR22, awemeAtCapture: CUR22, awemeToken: DTOK22, awemeExact: true
      }),
      {
        url: DA22, kind: 'audio', muxed: false, container: 'mp4',
        groupId: 'dy:' + CUR22, awemeAtCapture: CUR22, awemeToken: DTOK22, awemeExact: true,
        pageTitle: 'DASH 配对测试', size: 900 * 1024,
        hits: [ago(55)], lastSeen: ago(55), timestamp: ago(55), origin: 'network'
      }
    ]
  });
  return settle().then(function () {
    var h22 = app22.programList._html;
    assert.ok(/data-act="muxed"/.test(h22), '当前视频出一张完整视频卡片');
    clickCard21(app22, 0, 'muxed');
    var j22 = app22.tabSent.filter(function (x) { return x.msg && x.msg.action === 'job'; }).pop();
    assert.ok(j22, '应该发出下载任务');
    assert.strictEqual(j22.msg.mode, 'merge', '同组内有 DASH 视频+音频轨对 → merge');
    assert.strictEqual(j22.msg.videoUrl, DV22, '视频地址用 media-video-hvc1 轨（播放器实际在用）');
    assert.strictEqual(j22.msg.audioUrl, DA22, '音频地址用 media-audio-und-mp 轨');
    assert.strictEqual(j22.msg.ranged, true, 'DASH 轨只认 Range 请求，必须按 Range 分块拉');
    assert.strictEqual(j22.msg.base, 'DASH 配对测试', '文件名基名用视频标题');
    assert.strictEqual(j22.msg.videoSize, 15 * 1048576, '带上视频轨的字节数（Range 分块要按总长收）');
  });
}).then(function () {
  console.log('所有断言通过 ✔');
  console.log('  节目区和「其他媒体资源」都只留当前视频；认不出当前视频时不筛（安全退化）');
  console.log('  长视频之后切到短视频，不会再保留下载上一个');
  console.log('  认不出当前这条时一张都不动，并说明原因');
  console.log('  B站 DASH 的配对卡片不受影响；同名卡片自动补 URL 尾巴区分');
  console.log('  卡片标题取 feed 的 desc（最可信 + 最新），不用 items[0]');
  console.log('  没有映射时只信 feed 条目，不掺按时间猜的');
  console.log('  抖音 feed 的完整文件不被"有独立音频轨"否定，走单文件下载');
  console.log('  UNKNOWN / conflict 资源不进入当前视频卡片（身份优先于时间）');
  console.log('  旧上下文的迟到扫描结果被 contextVersion 丢弃');
  console.log('  抖音 CDN 走页面内 fetch（DNR 补 CORS 头），有分离音频轨时走 merge');
  console.log('  同组内配出 DASH 分离轨对时用播放器实际在用的两条轨（Range 分块 + 合并）');
  process.exit(0);
}).catch(function (e) {
  console.error(e);
  process.exit(1);
});
