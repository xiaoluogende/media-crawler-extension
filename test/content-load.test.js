// 内容脚本的"能不能加载"冒烟测试。
//
// 内容脚本是一串 <script>：任何一句在加载期抛异常，**后面的一律不执行** ——
// content.js 整个不跑，控制台只留一个孤零零的栈帧，用户看到的就是
// "content/content.js:442 (匿名函数)" 这种没头没尾的东西。
// 所以加载期不抛是最低要求，值得单独钉住。
//
// 顺带把 title.js 的取名逻辑放进一个假 DOM 里真跑一遍 —— 单测是直接调 API，
// 这里走的是 content.js 里 pageName() 的真实装配（og → 正文 → 标题 → 兜底）。
//
// Run: node test/content-load.test.js
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var ROOT = path.join(__dirname, '..');

// B站 / 抖音 那几组要用到（声明在这里是因为它们跨越了 promise 链的多个 then）
var bili;
var dy2;

// ---------- 假 DOM ----------
// 只做到 content.js 加载 + 一次 scanDOM 所需的程度。
function makeEl(tag, attrs, text, children) {
  return {
    tagName: String(tag || 'div').toUpperCase(),
    attributes: attrs || {},
    textContent: text || '',
    children: children || [],
    parentElement: null,
    src: (attrs && attrs.src) || '',
    currentSrc: (attrs && attrs.src) || '',
    alt: (attrs && attrs.alt) || '',
    href: (attrs && attrs.href) || '',
    getAttribute: function (n) { return this.attributes[n] === undefined ? null : this.attributes[n]; },
    querySelectorAll: function () { return []; },
    closest: function () { return null; }
  };
}

// 让 pageName() 里不同的选择器分别命中。
//   opts.caption  → 老那套 data-e2e 标记
//   opts.marked   → 实测那套 <span data-cur="pointer">
function makeDom(opts) {
  opts = opts || {};
  var all = [];    // querySelectorAll('div, span, p, h1, h2') 的返回
  var marked = []; // querySelectorAll('[data-cur="pointer"]') 的返回
  var vids = [];   // querySelectorAll('video, audio') 的返回
  var ldScripts = []; // querySelectorAll('script[type="application/ld+json"]') 的返回
  var bySel = {};  // querySelector 的返回
  (opts.videos || []).forEach(function (v) {
    var el = makeEl('video', { src: v.src });
    el.readyState = v.readyState === undefined ? 4 : v.readyState;
    el.paused = v.paused === undefined ? false : v.paused;
    el.currentTime = v.currentTime || 0;
    el.currentSrc = v.currentSrc || v.src;
    vids.push(el);
  });
  if (opts.caption) bySel['[data-e2e="detail-desc"]'] = makeEl('div', {}, opts.caption);
  if (opts.og) bySel['meta[property="og:title"]'] = makeEl('meta', { content: opts.og });
  if (opts.twitter) bySel['meta[name="twitter:title"]'] = makeEl('meta', { content: opts.twitter });
  if (opts.metaName) bySel['meta[name="title"]'] = makeEl('meta', { content: opts.metaName });
  // ld 传对象 → JSON.stringify；传字符串 → 原样塞进去（用来模拟坏 JSON）
  (opts.ld || []).forEach(function (x) {
    ldScripts.push(makeEl('script', { type: 'application/ld+json' },
      typeof x === 'string' ? x : JSON.stringify(x)));
  });
  // 推荐流上"当前在播的那条"的容器 —— 抖音把视频 id 写在这里（实测）
  if (opts.awemeId) {
    // 推荐流的"当前这条"容器。给了 activeCaption 就让它能当作用域用 ——
    // 用来钉住"文案只在当前视频的容器里找"这件事。
    var root = makeEl('div', { 'data-e2e-vid': opts.awemeId });
    // 只有给了 activeCaption 才把它做成"能当作用域用"的容器 ——
    // 否则保持普通元素（captionScope 会因此退回 document，用全局的 marked）。
    if (opts.activeCaption) {
      root.querySelector = function (sel) {
        if (sel === '[data-e2e="video-desc"]') return makeEl('div', {}, opts.activeCaption);
        return null;
      };
      root.querySelectorAll = function (sel) {
        if (sel === '[data-cur="pointer"]') {
          return [makeEl('span', { 'data-cur': 'pointer' }, opts.activeCaption)];
        }
        return [];
      };
    }
    bySel['[data-e2e="feed-active-video"]'] = root;
  }
  // 传字符串 → 造成 <span data-cur="pointer">；传元素 → 原样用（测包装层那种）
  // 注意循环变量别叫 el —— 下面的方法里 el 是形参，会撞名。
  (opts.marked || []).forEach(function (m) {
    marked.push(typeof m === 'string' ? makeEl('span', { 'data-cur': 'pointer' }, m) : m);
  });

  return {
    title: opts.title || '',
    readyState: 'complete',
    querySelector: function (sel) { return bySel[sel] || null; },
    querySelectorAll: function (sel) {
      if (/^div, span, p, h1, h2$/.test(sel)) return all;
      if (sel === '[data-cur="pointer"]') return marked;
      if (sel === 'video, audio') return vids;
      if (sel === 'script[type="application/ld+json"]') return ldScripts;
      return [];
    },
    _docListeners: {},
    addEventListener: function (type, fn) {
      (this._docListeners[type] = this._docListeners[type] || []).push(fn);
    },
    _fire: function (type, evt) {
      (this._docListeners[type] || []).forEach(function (fn) { fn(evt); });
    },
    createElement: function (t) { return makeEl(t); },
    _setAll: function (v) { all = v; },
    // 就地改，因为 querySelectorAll 是把 marked 这个数组的引用直接返回的。
    // 字符串同样要转成元素 —— 跟上面构造时一个规矩。
    _setMarked: function (v) {
      marked.length = 0;
      v.forEach(function (x) {
        marked.push(typeof x === 'string' ? makeEl('span', { 'data-cur': 'pointer' }, x) : x);
      });
    },
    _setVideos: function (list) {
      vids.length = 0;
      list.forEach(function (v) {
        var el = makeEl('video', { src: v.src });
        el.readyState = v.readyState === undefined ? 4 : v.readyState;
        el.paused = v.paused === undefined ? false : v.paused;
        el.currentTime = v.currentTime || 0;
        el.currentSrc = v.currentSrc || v.src;
        vids.push(el);
      });
    },
    // 换片：把"当前在播"的容器换成另一个视频 id（推荐流上地址栏是不动的）
    _setAweme: function (id) {
      if (id) bySel['[data-e2e="feed-active-video"]'] = makeEl('div', { 'data-e2e-vid': id });
      else delete bySel['[data-e2e="feed-active-video"]'];
    }
  };
}

function loadBundle(domOpts, pageUrl) {
  var doc = makeDom(domOpts);
  var clock = Date.now();
  var timers = [];
  var pageInfos = [];      // content.js 主动报上来的页面上下文
  var pageSaveMsgs = [];   // 页面内任务成品保存的分块消息（pageSaveBegin/Chunk/End）
  var allMsgs = [];        // content.js 发给后台的所有消息（jobProgress / queueProgress …）
  var storageData = {};    // chrome.storage.local 的内存桩（遍历深度记录）
  var msgHandlers = [];    // content.js 注册的 popup 消息处理器
  var sandbox = {
    // 静音：__mcPageName() 会往控制台打表，测试自己的输出要保持干净
    console: { log: function () {}, warn: function () {}, error: function () {}, table: null },
    document: doc,
    location: {
      href: pageUrl,
      hostname: new URL(pageUrl).hostname,
      pathname: new URL(pageUrl).pathname   // nameKey() 要用
    },
    navigator: { userAgent: 'node' },
    setTimeout: setTimeout, clearTimeout: clearTimeout,
    // content.js 用 setInterval 轮询地址栏来发现"切了笔记"（隔离世界里够不到页面的
    // pushState）。这里收下回调不真跑，由测试用 _tick() 决定什么时候触发。
    setInterval: function (fn) { timers.push(fn); return timers.length; },
    clearInterval: function () {},
    Promise: Promise, Map: Map, Set: Set, JSON: JSON, Math: Math,
    // content.js 只用 Date.now()，所以给个能推的假时钟就够测"兜底名只缓存两秒"
    Date: { now: function () { return clock; } },
    URL: URL, TextDecoder: TextDecoder, Uint8Array: Uint8Array, ArrayBuffer: ArrayBuffer,
    btoa: function (str) { return Buffer.from(String(str), 'binary').toString('base64'); },
    atob: function (str) { return Buffer.from(String(str), 'base64').toString('binary'); },
    fetch: function () { return Promise.reject(new Error('no network in smoke test')); },
    chrome: {
      storage: {
        local: {
          get: function (k, cb) { cb({ mcCollectDepth: storageData.mcCollectDepth }); },
          set: function (obj, cb) { if (obj && obj.mcCollectDepth) storageData.mcCollectDepth = obj.mcCollectDepth; if (cb) cb(); }
        }
      },
      runtime: {
        lastError: null,
        sendMessage: function (m) {
          if (m) allMsgs.push(m);
          if (m && m.action === 'pageInfo') pageInfos.push(m);
          if (m && m.action && String(m.action).indexOf('pageSave') === 0) {
            pageSaveMsgs.push(m);
            if (m.action === 'pageSaveEnd') {
              var doneMsg = domOpts.pageSaveDone || { ok: true };
              setTimeout(function () {
                msgHandlers.forEach(function (fn) {
                  fn({
                    action: 'pageSaveDone', saveId: m.saveId,
                    ok: !!doneMsg.ok, cancelled: !!doneMsg.cancelled, error: doneMsg.error || ''
                  }, null, function () {});
                });
              }, 0);
            }
            return Promise.resolve({ ok: true });
          }
          return Promise.resolve();
        },
        onMessage: { addListener: function (fn) { msgHandlers.push(fn); } }
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  // MAIN world 桥：content.js 用 window.postMessage 发 MC_*，MAIN world 收下、
  // 再 post 回来。这里做个最小回声桩，让「页面自报资源」这条路能在 Node 里跑通。
  var winMsgListeners = [];
  // 注意：vm.createContext 之后，上下文里的 window 是个代理对象，**不全等于**
  // 外面这个 sandbox。而 content.js 的监听器会校验 `e.source !== window`，
  // 所以回消息时必须用上下文里那个 window，否则会被当成"别的窗口发的"丢掉。
  var innerWindow = null;
  sandbox.window.addEventListener = function (type, fn) {
    if (type === 'message') winMsgListeners.push(fn);
  };
  sandbox.window.postMessage = function (data) {
    if (!data || data.__MC_TYPE__ !== 'MC_SCAN_PAGE') return;
    if (!innerWindow) innerWindow = vm.runInContext('window', sandbox);
    var reply = {
      __MC_TYPE__: 'MC_PAGE_MEDIA',
      requestId: data.requestId,
      items: sandbox._pageMedia || [],
      title: sandbox._stateTitle || '',
      bvid: sandbox._stateBvid || '',
      cid: sandbox._stateCid || 0
    };
    winMsgListeners.forEach(function (fn) { fn({ source: innerWindow, data: reply }); });
  };
  // 测试里直接往 MAIN world 里"发"一条消息（模拟 hook 抓到东西后 post 回来）
  sandbox._mainPost = function (msg) {
    if (!innerWindow) innerWindow = vm.runInContext('window', sandbox);
    winMsgListeners.forEach(function (fn) { fn({ source: innerWindow, data: msg }); });
  };
  // 让 document.querySelector 也能在 window 上找到（content.js 只用 document.）
  vm.createContext(sandbox);

  // content.js 依赖前面几个 script 先跑完，顺序照 manifest 来。
  var scripts = [
    'vendor/zip.js', 'content/note-group.js', 'content/title.js', 'content/content.js'
  ];
  scripts.forEach(function (rel) {
    var code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.runInContext(code, sandbox, { filename: rel });
  });
  sandbox._advance = function (ms) { clock += ms; };
  // 跑一次 content.js 注册的轮询回调（地址栏比对）。
  sandbox._tick = function () { timers.forEach(function (fn) { fn(); }); };
  sandbox._pageInfos = pageInfos;
  sandbox._pageSaveMsgs = pageSaveMsgs;
  sandbox._allMsgs = allMsgs;
  // 触发一次 popup 的 scan，resolve 成 content.js 最终 sendResponse 的那个对象。
  sandbox._scan = function () {
    return new Promise(function (resolve) {
      msgHandlers.forEach(function (fn) { fn({ action: 'scan' }, null, resolve); });
    });
  };
  // 往内容脚本发任意 popup 消息（如 collectUserList / batchDownload），resolve 成 sendResponse 结果
  sandbox._send = function (msg) {
    return new Promise(function (resolve) {
      msgHandlers.forEach(function (fn) { fn(msg, null, resolve); });
    });
  };
  return sandbox;
}

// ---------- 1. 整串脚本加载期不抛 ----------
var s = loadBundle({ title: '抖音搜索' }, 'https://www.douyin.com/search/abc');
assert.strictEqual(typeof s.PageTitle, 'object', 'title.js 挂上了 PageTitle');
assert.strictEqual(typeof s.NoteGroup, 'object', 'note-group.js 挂上了 NoteGroup');

// ---------- 2. 搜索页：正文不该被捞，用清理过的标题 ----------
// 搜索页上没有"当前这一篇"，硬取正文会捞到随便一张卡片的文字。
var search = loadBundle({ title: '发现更多精彩视频 - 抖音搜索', caption: '别人的笔记正文 #无关' },
  'https://www.douyin.com/search/abc');
assert.ok(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/.test(search.__mcPageName()),
  '搜索页不取正文，找不到具体标题 → 时间戳默认名（2026-12-20_16-43-48）');

// ---------- 2b. 壳标题「视频详情」→ 时间戳默认名 ----------
// 实测（2026-12-20）：某 HLS 站点的 document.title 就是「视频详情」，
// 不在旧词表里 → 下载出来叫「视频详情_HLS完整视频.mp4」。
var shell = loadBundle({ title: '视频详情' }, 'https://example.com/play/123');
assert.ok(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/.test(shell.__mcPageName()),
  '壳标题（视频详情）应被当成"没有标题" → 时间戳');
var shell2 = loadBundle({ title: '视频详情 - 抖音' }, 'https://www.douyin.com/play/456');
assert.ok(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/.test(shell2.__mcPageName()),
  '「视频详情 - 抖音」剥掉站点名后是壳标题 → 时间戳');
var realTitle = loadBundle({ title: '海贼王 第35集 在线观看' }, 'https://example.com/play/789');
assert.strictEqual(realTitle.__mcPageName(), '海贼王 第35集 在线观看', '真标题照常使用');

// ---------- 3. 笔记弹层：标题停在搜索页，必须落到正文 ----------
var note = loadBundle({
  title: '发现更多精彩视频 - 抖音搜索',
  caption: '今天画了只猫 #绘画 #板绘'
}, 'https://www.douyin.com/?modal_id=7628139160406176229');
assert.strictEqual(note.__mcPageName(), '今天画了只猫 #绘画 #板绘',
  '弹层不改 document.title，所以名字必须来自正文');

// ---------- 4. 正文没渲染出来时，兜底名带笔记号，不重名 ----------
var late = loadBundle({ title: '抖音搜索' },
  'https://www.douyin.com/?modal_id=7628139160406176229');
assert.strictEqual(late.__mcPageName(), 'douyin_7628139160406176229',
  '正文还没渲染 → 兜底名带笔记号');

// ---------- 5. hashtag 兜底：data-e2e 一个都没命中时 ----------
var fallback = loadBundle({ title: '抖音搜索' },
  'https://www.douyin.com/?modal_id=7628139160406176229');
// 加载后才塞进 DOM，所以要 Debug 版强制重算（兜底名有 2 秒缓存）
var block = makeEl('div', {}, '#风景 #摄影 随手拍的一张');
block.children = [];
fallback.document._setAll([block, makeEl('div', {}, '短的'), makeEl('div', {}, '没有话题标签的长文本'.repeat(5))]);
assert.strictEqual(fallback.__mcPageNameDebug(), '#风景 #摄影 随手拍的一张',
  '含 # 的最长叶子块胜出，不带话题的更长文本不算');

// ---------- 6. 真实锚点：<span data-cur="pointer"> ----------
// 用户 2026-09-19 给的 outerHTML，正文是这条 span 的文字，而且**不带 #**
// —— 所以 hashtag 兜底接不住它，全靠这个锚点。
var REAL = '跟《牛来》一样，"回报率"逆天的国产片，有的好上天，有的烂成翔！';
var real = loadBundle({
  title: '发现更多精彩视频 - 抖音搜索',
  // data-cur 是通用属性，页面上不止一处，所以掺几个干扰项：
  marked: [
    '短',                                        // 太短，不算
    '确认',                                      // 也短
    REAL                                          // 正文
  ]
}, 'https://www.douyin.com/?modal_id=7628139160406176229');
assert.strictEqual(real.__mcPageName(), REAL, '不带 # 的正文靠 data-cur 锚点拿到');

// 带子元素的候选要跳过 —— 那多半是整块 UI 的包装层，不是一段正文
var wrapped = loadBundle({ title: '抖音搜索', marked: [] },
  'https://www.douyin.com/?modal_id=111');
var wrapper = makeEl('span', { 'data-cur': 'pointer' });
wrapper.textContent = '(装了一堆东西的包装层)'.repeat(10);
wrapper.children = [makeEl('i'), makeEl('b'), makeEl('u'), makeEl('s')];
wrapped.document._setMarked([wrapper, makeEl('span', { 'data-cur': 'pointer' }, '这才是正文')]);
assert.strictEqual(wrapped.__mcPageNameDebug(), '这才是正文', '有子元素的包装层跳过，取叶子');

// ---------- 7. 换笔记（SPA）不能吃上一篇的缓存 ----------
// 抖音换一篇笔记只改 URL 里的 modal_id，页面不重载、内容脚本不重跑。
// 缓存不按笔记号失效的话，会把上一篇的标题一直发下去。
var spa = loadBundle({ title: '抖音搜索', marked: ['第一篇的正文'] },
  'https://www.douyin.com/?modal_id=111');
assert.strictEqual(spa.__mcPageName(), '第一篇的正文');
spa.location.href = 'https://www.douyin.com/?modal_id=222';
spa.document._setMarked(['第二篇的正文']);
assert.strictEqual(spa.__mcPageName(), '第二篇的正文', '换笔记后名字要跟着换');

// ---------- 8. 正文被字体混淆时，绝不把乱码写进文件名 ----------
// 用户实测：同一篇笔记放一阵，正文就变成一串字符。看着是汉字，textContent
// 是私用区码位。乱码做文件名比没有还糟，所以必须丢掉退兜底。
var GARBLED_CAP = '\uE000\uE001\uE002\uE003\uE004\uE005';
var garbled = loadBundle({ title: '抖音搜索', marked: [GARBLED_CAP] },
  'https://www.douyin.com/?modal_id=7628139160406176229');
var gname = garbled.__mcPageName();
assert.strictEqual(gname, 'douyin_7628139160406176229', '混淆的正文丢掉，退兜底名');
assert.ok(!/\uE000/.test(gname), '文件名里不能有私用区码位');

// ---------- 9. 源码里不许有不可见的私用区字符 ----------
// 这个坑当天踩了两次：抓乱码时顺手把私用区字符直接贴进了源码。它们在编辑器里
// 不可见、diff 里看不出来，但会真的改变正则的行为。一律用 \uXXXX 转义写。
// （跟"检测乱码"是两件事：这里是源码卫生，上面第 8 条是运行期过滤。）
[
  'content/title.js', 'content/content.js', 'content/note-group.js',
  'test/title.test.js', 'test/content-load.test.js'
].forEach(function (rel) {
  var src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  var bad = src.match(/[\uE000-\uF8FF\uFFFD]/g);
  assert.ok(!bad, rel + ' 含 ' + (bad && bad.length) + ' 个不可见码位，改用 \\uXXXX 转义');
});

// ---------- 10. 兜底名只缓存两秒，之后会重试 ----------
// 这是"直接提取正文"真正落地的那一环：正文是后渲染的，第一次扫描很可能还没有，
// 拿到的是兜底名。兜底名不能长期缓存 —— 两秒后再问一次，正文就该被取到。
// 反过来，真标题一旦拿到就长期记住，不必反复重算。
var retry = loadBundle({ title: '抖音搜索' }, 'https://www.douyin.com/?modal_id=333');
assert.strictEqual(retry.__mcPageName(), 'douyin_333', '第一遍：正文还没渲染');

retry.document._setMarked(['后来才渲染出来的正文']);
assert.strictEqual(retry.__mcPageName(), 'douyin_333', '两秒内不重算，省得每条媒体消息都扫一遍 DOM');

retry._advance(3000);
assert.strictEqual(retry.__mcPageName(), '后来才渲染出来的正文', '过了缓存期，正文被取到');

retry.document._setMarked(['换了一段别的']);
assert.strictEqual(retry.__mcPageName(), '后来才渲染出来的正文', '真标题长期记住，不来回抖');

// ---------- 11. 认得出"正在播的那条" ----------
// 抖音推荐流会把后面几条一起预加载，实测一屏抓到 4 条。用 <video> 的 src 认出
// 屏幕上真正在放的那条 —— 前提是预加载的邻居**不在播**，否则这个信号就没用。
var AWEME_A = '7678922799968226598';
var AWEME_B = '7676534225621478563';
var PLAY_A = 'https://v3-web.douyinvod.com/aaa/1111/video/tos/cn/a.mp4';
var PLAY_B = 'https://v3-web.douyinvod.com/bbb/2222/video/tos/cn/b.mp4';
var PLAY_C = 'https://v3-web.douyinvod.com/ccc/3333/video/tos/cn/c.mp4';
var PLAY_D = 'https://v3-web.douyinvod.com/ddd/4444/video/tos/cn/d.mp4';

var feed = loadBundle({
  title: '抖音-记录美好生活',
  videos: [
    { src: PLAY_A, paused: false },                    // 在播
    { src: PLAY_B, paused: true, readyState: 4 },      // 预加载好了但没播
    { src: PLAY_C, paused: false, readyState: 0 },     // 还没开始加载
    { src: PLAY_D, paused: true, currentTime: 12 },    // 播过后被用户暂停 —— 仍算相关
    { src: 'blob:https://www.douyin.com/xyz', paused: false }  // MSE，认不出
  ]
}, 'https://www.douyin.com/?recommend=1');

// 比字符串不比数组：跨 vm 的数组原型不同，deepStrictEqual 会莫名其妙地失败
var playing = feed.__mcPlaying().slice().sort().join(' ');
assert.strictEqual(playing, [PLAY_A, PLAY_D].sort().join(' '),
  '只认在播的和播过后暂停的；预加载邻居和 blob: 都不算');

// ---------- 12. 推荐流换一条，名字要跟着换 ----------
// 推荐流是无限下滑，URL 一直是 douyin.com/ 不带变的 —— 缓存键里不带"在播哪条"
// 的话，滑到下一条名字还是上一条的。
var scrolling = loadBundle({
  title: '抖音-记录美好生活',
  marked: ['第一条的正文'],
  videos: [{ src: PLAY_A, paused: false }]
}, 'https://www.douyin.com/?recommend=1');
assert.strictEqual(scrolling.__mcPageName(), '第一条的正文');

scrolling.document._setMarked(['第二条的正文']);
scrolling.document._setVideos([{ src: PLAY_B, paused: false }]);
assert.strictEqual(scrolling.__mcPageName(), '第二条的正文', '滑到下一条，名字跟着换');

// ---------- 13. 候选要合起来打分，不能"先试 A 再试 B" ----------
// 实测栽过：data-cur 是通用属性，页面上什么都有。一条 13 字的 UI 文本
// （"…展开"）抢在 40 多字的真正文前面胜出，四条卡片于是全叫那个名字。
var REAL_NOTE = '第402集：32岁米厂程序员 月入3万遭优化裁员！该坚持高薪找新工作还是转行做销售？#职业规划 #个人提升';
var scored = loadBundle({
  title: '抖音精选',
  // 页面上唯一那条 data-cur 叶子块 —— 13 字的 UI 文本，带着「展开」这个尾巴。
  marked: ['打死不卖真的有可能吗展开'],
  videos: [{ src: PLAY_A, paused: false }]
}, 'https://www.douyin.com/jingxuan?modal_id=7668580007492570377');

// 真正的正文在页面里的样子：话题标签是 <a>，**所以它有子元素** —— 落不进
// data-cur 那批"叶子块"里，只能靠全页扫描捞出来。这正是它以前输掉的原因：
// 不是不够长，是压根没进候选。
var capEl = makeEl('div', {}, REAL_NOTE);
capEl.children = [makeEl('a', {}, '#职业规划'), makeEl('a', {}, '#个人提升'), makeEl('a', {}, '#职场')];
scored.document._setAll([capEl]);

var got = scored.__mcPageNameDebug();
assert.strictEqual(got, REAL_NOTE, '带话题标签的正文压过带子元素被漏掉的那条 —— 修的是漏，不是比长度');
assert.ok(got.indexOf('展开') === -1, '「展开」不该被当成正文的一部分');

// 都不带 # 时退回比长度：正文总比 UI 标签长
var noTag = loadBundle({
  title: '抖音精选',
  marked: ['短标签', '跟《牛来》一样，"回报率"逆天的国产片，有的好上天，有的烂成翔！'],
  videos: [{ src: PLAY_A, paused: false }]
}, 'https://www.douyin.com/jingxuan?modal_id=111');
assert.strictEqual(noTag.__mcPageName(),
  '跟《牛来》一样，"回报率"逆天的国产片，有的好上天，有的烂成翔！',
  '都不带 # 时，长的那个是正文');

// ---------- 14. 正文排在 og:title 之前 ----------
// 实测反了：抖音精选页的 og:title 是站点标语「抖音精选电脑版 - 抖音旗下优质视频平台」，
// 它不在通用词表里所以 isGeneric 拦不住，一直压着真正的正文。
var OG_TAGLINE = '抖音精选电脑版 - 抖音旗下优质视频平台';
var CAP_REAL = '第40集：云南大山留守儿童的真诚纪录片 #纪录片 #真实故事 #感人故事';
var ogCase = loadBundle({
  title: '抖音精选电脑版',
  og: OG_TAGLINE,
  marked: [CAP_REAL],
  videos: [{ src: PLAY_A, paused: false }]
}, 'https://www.douyin.com/jingxuan?modal_id=7660438885171875118');
assert.strictEqual(ogCase.__mcPageName(), CAP_REAL, '正文压过站点标语的 og:title');

// 取不到正文时（B站这种）og 照旧管用 —— 顺序换过来不能把这条路也换了
var ogOnly = loadBundle({ title: '哔哩哔哩', og: '【4K】某某某_哔哩哔哩_bilibili' },
  'https://www.bilibili.com/video/BV1xx411c7mD');
assert.strictEqual(ogOnly.__mcPageName(), '【4K】某某某', '没有正文可取时 og 照旧管用');

// ---------- 15. 页面上下文：切了笔记要报出"什么时候切的" ----------
// popup 靠它把上一个视频的媒体排除掉（切换那一刻之前被请求的就不属于当前页面）。
// 内容脚本在隔离世界里够不到页面的 pushState，只能轮询比对地址栏。
var ctx = loadBundle({ title: '抖音', marked: ['第一篇正文'], videos: [{ src: PLAY_A, paused: false }] },
  'https://www.douyin.com/?modal_id=111');
var before = ctx._pageInfos.length;
assert.strictEqual(before, 1, '加载时就报了一次上下文');
assert.strictEqual(ctx._pageInfos[0].noteId, '111', '带上了当前的笔记号');

// 地址栏没动 → 轮询什么都不做
ctx._tick();
assert.strictEqual(ctx._pageInfos.length, before, '地址栏没变就不重报');

// 切了笔记（抖音只推一个 modal_id，页面不重载）
ctx._advance(5000);
ctx.location.href = 'https://www.douyin.com/?modal_id=222';
ctx.location.pathname = '/';
ctx._tick();
assert.strictEqual(ctx._pageInfos.length, before + 1, '地址栏一变就重报一次');
var rep = ctx._pageInfos[ctx._pageInfos.length - 1];
assert.strictEqual(rep.action, 'pageInfo', '走的是 pageInfo');
assert.strictEqual(rep.noteId, '222', '带上新的笔记号');
assert.strictEqual(rep.since, ctx.Date.now(), '"切换时刻"就是当下 —— popup 拿它当分界线');

// scan 的响应里也要带上它 —— popup 是从这里读的
ctx._scan().then(function (resp) {
  assert.ok(resp.context, 'scan 的响应里有 context');
  assert.strictEqual(resp.context.noteId, '222', 'scan 报的是最新的笔记号');
  assert.strictEqual(resp.context.since, rep.since, '两边报的"切换时刻"必须一致');

// ---------- 16. 推荐流换片：地址栏一个字都不变 ----------
// douyin.com/?recommend=1 上一条条刷下去 URL 恒定，只能靠 DOM 里的当前视频 id。
//
// 实测（2026-09-19）：抖音把 id 写在 [data-e2e="feed-active-video"][data-e2e-vid] 上，
// 邻居是 data-e2e="feed-video"。我原来用 <video> 的 currentSrc 当令牌，**那是死的**：
// 抖音走 video.srcObject = MediaSource，页面上四个 <video> 的 currentSrc 全是空字符串。
var feed = loadBundle({
  title: '抖音',
  awemeId: AWEME_A,
  videos: [{ src: PLAY_A, paused: false }]
}, 'https://www.douyin.com/?recommend=1');

var before = feed._pageInfos.length;
feed._tick();
assert.strictEqual(feed._pageInfos.length, before, '还在这条上，什么都不该发');
feed._tick();
assert.strictEqual(feed._pageInfos.length, before, 'id 没变就不重复发');

// 刷到下一条：地址栏不动，只有容器上的视频 id 换了
feed.document._setAweme(AWEME_B);
feed._advance(500);
feed._tick();
assert.strictEqual(feed._pageInfos.length, before + 1, '当前视频 id 换了 → 报一次');
var rep2 = feed._pageInfos[feed._pageInfos.length - 1];
assert.strictEqual(rep2.awemeId, AWEME_B, 'pageInfo 带上新的视频 id');

// ---------- 17. 常规站点：og / JSON-LD / twitter / meta name 逐路兜底 ----------
// 这一批不是抖音那种 SPA，标题就写在页面声明的元数据里。以前只读 og:title 和
// document.title 两路 —— og 一旦缺失（或只有站点名），就只能拿一条带站点后缀的标题。
// 补的三路都是**标准**，不是站点特征：不用逐站实测，站点改版也不容易动它们。
var plain = loadBundle({ title: '某部电影解说 - 西瓜视频', og: '某部电影解说 - 西瓜视频' },
  'https://www.ixigua.com/7123456789');
assert.strictEqual(plain.__mcPageName(), '某部电影解说', 'og 里的站点尾巴要剥掉');

var ldOnly = loadBundle({
  title: '某某网',
  ld: [{ '@type': 'VideoObject', name: '只用 JSON-LD 声明的标题' }]
}, 'https://news.example.com/v/1');
assert.strictEqual(ldOnly.__mcPageName(), '只用 JSON-LD 声明的标题', 'og 缺失时落到 JSON-LD');

var ldGraph = loadBundle({
  title: '某某网',
  ld: [{ '@context': 'https://schema.org', '@graph': [{ '@type': 'NewsArticle', headline: 'graph 里的新闻标题' }] }]
}, 'https://news.example.com/v/6');
assert.strictEqual(ldGraph.__mcPageName(), 'graph 里的新闻标题', '@graph 容器也要能钻进去');

var brokenLd = loadBundle({
  title: '某某网',
  ld: ['{ 这不是 JSON', { '@type': 'VideoObject', name: '第二段才是好的' }]
}, 'https://news.example.com/v/2');
assert.strictEqual(brokenLd.__mcPageName(), '第二段才是好的', '坏 JSON 跳过，继续找下一段');

var tw = loadBundle({ title: '某某网', twitter: '只有 twitter 卡片的标题' },
  'https://example.org/v/3');
assert.strictEqual(tw.__mcPageName(), '只有 twitter 卡片的标题', 'twitter:title 兜底');

var metaOnly = loadBundle({ title: '某某网', metaName: '只有 meta name 的标题' },
  'https://example.org/v/4');
assert.strictEqual(metaOnly.__mcPageName(), '只有 meta name 的标题', 'meta[name=title] 兜底');

var nothing = loadBundle({ title: '某个视频 - 好看视频' }, 'https://haokan.baidu.com/v/5');
assert.strictEqual(nothing.__mcPageName(), '某个视频', '全都没有时用 document.title 剥后缀');

// ---------- 18. 标题晚到：document.title 变了要重报，但不能推进 since ----------
// 内容脚本是 document_start 注入的，那时 <title> 还没解析出来，第一遍只能报兜底名。
// B站/抖音都是先给骨架标题、渲染完再换成真的 —— 不重报的话，后台拿到的永远是
// 兜底名，早抓到的分片就冻在 "bilibili"/"douyin_xxx" 上（见 test/title-live.test.js）。
var titlePoll = loadBundle({ title: '抖音' }, 'https://www.douyin.com/?modal_id=777');
var n0 = titlePoll._pageInfos.length;
var since0 = titlePoll._pageInfos[0].since;
assert.strictEqual(titlePoll.__mcPageName(), 'douyin_777', 'document_start 时只有兜底名');

titlePoll.document.title = '真标题 - 抖音';
titlePoll._tick();
assert.strictEqual(titlePoll._pageInfos.length, n0 + 1, '标题变了要重报一次 pageInfo');
assert.strictEqual(titlePoll._pageInfos[n0].pageTitle, '真标题', '报上去的是剥干净的标题');
assert.strictEqual(titlePoll._pageInfos[n0].since, since0,
  '标题变化不能推进 since —— 它是 popup 划分"这条媒体属于哪个视频"的时间边界');

// 标题没变就不许重报（500ms 一次的轮询，不能变成每 500ms 一条消息）
var n1 = titlePoll._pageInfos.length;
titlePoll._tick();
assert.strictEqual(titlePoll._pageInfos.length, n1, '标题没变就不重报');

// B站 视频页：页面自报 title/bvid/cid，加上 performance 里记着的 m4s。
// 真实页面的探针输出见本文件第 19 组断言。
bili = loadBundle({ title: '哔哩哔哩 (゜-゜)つロ 干杯~-bilibili' },
  'https://www.bilibili.com/video/BV1m5kyzfExn/');
bili._stateBvid = 'BV1m5kyzfExn';
bili._stateTitle = '震惊瘫坐，核弹爆炸，minimax m4测试，影片《合焦》';
bili._stateCid = 44135679072;
bili._pageMedia = [{
  url: 'https://cn-hljheb-ct-01-01.bilivideo.com/upgcxcode/72/90/44135679072/44135679072-1-30077.m4s?e=x'
}];

// ---------- 20. 抖音：文案取自 feed 的 desc，跟 DOM 锚点的 aweme id 配对 ----------
// 推荐流地址栏恒定，光靠 document.title 分不出是哪一条。desc 和 aweme_id 在 feed
// 响应里是同一个对象的两个字段，配上锚点给的"当前在放哪条"，标题不可能是上一条的。
var dyTitle = loadBundle({ title: '抖音-记录美好生活' },
  'https://www.douyin.com/?recommend=1');
dyTitle.document._setAweme('7715319971236072704');
dyTitle._mainPost({
  __MC_TYPE__: 'MC_AWEME', awemeId: '7715319971236072704',
  token: 'oQA1Ri3fDgAvuSx6AgFAD89HqBfdrAAIEwgnAE',
  desc: '震惊瘫坐，核弹爆炸 #影视 #解说'
});
assert.strictEqual(dyTitle.__mcPageName(), '震惊瘫坐，核弹爆炸 #影视 #解说',
  '当前这条的文案来自 feed 的 desc');

// 滑到下一条：锚点变了，名字必须跟着换，不能还用上一条的文案
dyTitle.document._setAweme('771468709272322724');
dyTitle._mainPost({
  __MC_TYPE__: 'MC_AWEME', awemeId: '771468709272322724', token: 'oBB',
  desc: '第二条的文案'
});
assert.strictEqual(dyTitle.__mcPageName(), '第二条的文案', '换条之后文案跟着换');

// 抖音：feed 里的 play_addr 也要能被「重新扫描」用上
dy2 = loadBundle({ title: '抖音-记录美好生活' }, 'https://www.douyin.com/?recommend=1');
dy2.document._setAweme('7703222736834923818');
dy2._mainPost({
  __MC_TYPE__: 'MC_AWEME', awemeId: '7703222736834923818', token: 'oFEEDTOKEN0123456789abc',
  desc: '这条的文案 #话题',
  urls: ['https://v11-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/oFEEDTOKEN0123456789abc/media-video-hvc1/?a=1']
});

// ---------- 22. 推荐流：文案只在"当前这条"的容器里找 ----------
// 虚拟列表会把好几条视频的 DOM 同时挂着，document.querySelector 拿到的是第一个
// —— 也就是最早渲染那条。所以滑到第几条，名称都不更新。
var scoped = loadBundle({
  title: '抖音-记录美好生活',
  awemeId: '7703222736834923818',
  activeCaption: '当前这条的文案'
}, 'https://www.douyin.com/?recommend=1');
scoped.document._setMarked(['上一条的文案']);   // 全局还挂着旧的
assert.strictEqual(scoped.__mcPageName(), '当前这条的文案',
  '文案要从当前视频的容器里取，不能拿 DOM 里第一个匹配');

// ---------- 23. feed 的 desc 优先于 DOM 正文（顺带省掉一次 DOM 扫描） ----------
// desc 是内存查表，正文要扫几百个元素。两者内容等价时先查表 —— 查到就不用扫。
var pref = loadBundle({
  title: '抖音-记录美好生活', awemeId: '7703222736834923818',
  marked: ['DOM 里捞出来的文案']
}, 'https://www.douyin.com/?recommend=1');
assert.strictEqual(pref.__mcPageName(), 'DOM 里捞出来的文案', 'desc 还没到，先用正文');
pref._mainPost({
  __MC_TYPE__: 'MC_AWEME', awemeId: '7703222736834923818', token: 'oPREF', desc: 'feed 给的文案'
});
assert.strictEqual(pref.__mcPageName(), 'feed 给的文案',
  'desc 后到时名字要立刻更新，不能等下次换片');

// ---------- 23b. v2.15.4：抖音精选页（/jingxuan 网格）当前视频识别 ----------
// 精选页没有 [data-e2e="feed-active-video"] 锚点，地址栏也不带 id：
//   - 鼠标停在卡片上（卡片预览自动播放；hover 粘性）→ 认这张卡片的 /video/<id>
//   - 卡片里正在播的预览 <video> 所在卡片
//   - 弹层地址 ?modal_id=<id> / 详情页 /video/<id>
var JX_ID = '7700000000000007001';
var jx = loadBundle({ title: '抖音精选电脑版 - 抖音旗下优质视频平台' },
  'https://www.douyin.com/jingxuan');
assert.strictEqual(jx._pageInfos[0].awemeId, '', '精选页首屏还没 hover：当前视频为空');
// 造一张卡片：外层 div，里面一个指向 /video/<id> 的链接
var jxLink = makeEl('a', { href: '/video/' + JX_ID });
var jxCard = makeEl('div');
jxCard.querySelectorAll = function (sel) {
  if (sel === 'a[href*="/video/"]') return [jxLink];
  return [];
};
jxLink.parentElement = jxCard;
var jxInner = makeEl('div');
jxInner.parentElement = jxCard;
jx.document._fire('mouseover', { target: jxInner });
jx._tick();
var jxLast = jx._pageInfos[jx._pageInfos.length - 1];
assert.strictEqual(jxLast.awemeId, JX_ID, 'hover 卡片 → 当前视频是这张卡片的 /video/<id>');
// 扫一次：context 里也带当前卡片 id
// （在后面的 promise 链里断言）
var jxScanP = jx._scan();

// 弹层地址带 modal_id → 直接取它
var jxModal = loadBundle({ title: '抖音精选' },
  'https://www.douyin.com/jingxuan?modal_id=' + JX_ID);
assert.strictEqual(jxModal._pageInfos[0].awemeId, JX_ID, '精选页弹层地址 modal_id → 当前视频');

// 详情页 /video/<id> → 路径里的 id
var jxVideo = loadBundle({ title: '抖音' }, 'https://www.douyin.com/video/' + JX_ID);
assert.strictEqual(jxVideo._pageInfos[0].awemeId, JX_ID, '/video/<id> 路径 → 当前视频');

// ---------- 24. v2.15.1：详情接口解析 + 字节校验 ----------
// 按 aweme_id 现取 detail：标题与可用地址同源（解决"标题对、内容是后面几条"），
// 地址来自详情接口而不是 feed 列表（feed 的 play_addr 直接 GET 会 403）。
var dyDetail = {
  aweme_detail: {
    aweme_id: '7700000000000009001',
    desc: 'desc 文案 #标签',
    preview_title: '详情标题  #测试',
    video: {
      play_addr: { url_list: ['https://v1-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/oPLAY/?a=1'] },
      play_addr_h264: { url_list: ['https://v1-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/oH264/?a=1'] },
      play_addr_265: { url_list: ['https://v1-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/o265/?a=1'] },
      bit_rate: [
        { gear_name: 'normal_540_0', play_addr: { url_list: ['https://v1-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/oBR0/?a=1'] } },
        { gear_name: 'normal_720_0', play_addr: { url_list: ['https://v1-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/oBR1/?a=1'] } }
      ]
    },
    music: { play_url: { url_list: ['https://sf3-cdn-tos.douyinstatic.com/obj/ies-music/abc.mp3'] } }
  }
};
var di = s.__mcDyDetailInfo(dyDetail);
assert.strictEqual(di.title, '详情标题 #测试', '标题取 preview_title（没有才用 desc）');
assert.ok(di.urls.length === 5, '五个候选地址都要收进来');
assert.ok(/oH264/.test(di.urls[0]), 'h264 排第一（兼容性最好）');
assert.ok(/oPLAY/.test(di.urls[1]), 'play_addr（auto）第二');
assert.ok(/o265/.test(di.urls[2]), '265 第三');
assert.ok(/oBR0/.test(di.urls[3]) && /oBR1/.test(di.urls[4]), 'bit_rate 各档排在后面');
var diJump = s.__mcDyDetailInfo({
  aweme_detail: {
    aweme_id: '1', desc: 'x',
    video: { play_addr: { url_list: ['https://www.douyin.com/aweme/v1/play/?video_id=abc',
      'https://v1-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/oOK/?a=1'] } }
  }
});
assert.strictEqual(diJump.urls.length, 1, '跳转接口地址要被过滤掉');
assert.strictEqual(s.__mcDyDetailInfo({ status_msg: 'blocked' }), null, '没有 aweme_detail 时返回 null');

function exactBuf(str) {
  var b = Buffer.from(str, 'utf8');
  var out = new Uint8Array(b.length);
  for (var i = 0; i < b.length; i++) out[i] = b[i];
  return out.buffer;
}
var MP4H = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]).buffer;
assert.strictEqual(s.__mcDyLooksMedia(MP4H, 'video/mp4'), true, 'ftyp 头 + video/mp4 → 媒体');
assert.strictEqual(s.__mcDyLooksMedia(exactBuf('<!DOCTYPE html><html>403</html>'), 'text/html'), false, 'HTML 拒绝');
assert.strictEqual(s.__mcDyLooksMedia(exactBuf('Forbidden: expired'), 'video/mp4'), false, '纯文本拒绝（即使 content-type 写 video）');
assert.strictEqual(s.__mcDyLooksMedia(MP4H, 'text/plain'), false, 'text/* 一律拒绝');

return jxScanP.then(function (jxScan) {
  assert.strictEqual(jxScan.context.awemeId, JX_ID, '精选页 scan 的 context 带当前卡片 id');
  return feed._scan();
});
}).then(function (feedScan) {
  assert.strictEqual(feedScan.context.awemeId, AWEME_B, 'scan 的上下文里也有当前视频 id');
  return bili._scan();
}).then(function (biliScan) {
  // ---------- 19. B站：页面自报的标题与资源 ----------
  // 2026-12-04 在真实页面（BV1m5kyzfExn）的 DevTools 里确认：
  //   window.__INITIAL_STATE__.videoData = { title, bvid, cid }
  // 它比 document.title 干净（没有 "_哔哩哔哩_bilibili"），而且跟 bvid 绑定。
  assert.ok(biliScan.media.some(function (m) { return /\.m4s/.test(m.url); }),
    '「重新扫描」要把页面加载过的 m4s 带回来（DOM 里没有地址，B站 走 MSE）');
  assert.strictEqual(bili.__mcPageName(), '震惊瘫坐，核弹爆炸，minimax m4测试，影片《合焦》',
    '用页面自报的标题，而不是带站点后缀的 document.title');

  // bvid 对不上时（SPA 换视频后 __INITIAL_STATE__ 还是上一个视频的）必须丢弃
  var stale = loadBundle({ title: '哔哩哔哩 (゜-゜)つロ 干杯~-bilibili' },
    'https://www.bilibili.com/video/BV1NEWVIDEO/');
  stale._stateBvid = 'BV1m5kyzfExn';
  stale._stateTitle = '上一个视频的标题';
  return stale._scan().then(function () {
    assert.ok(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/.test(stale.__mcPageName()),
      '状态里的 bvid 和地址栏对不上 → 当过期处理；标题只剩站点名 → 时间戳默认名');
  });
}).then(function () {
  // ---------- 21. 抖音：feed 的 play_addr 能重建资源 ----------
  // 抖音清空之后没有新请求（已缓冲），performance 又看不见媒体（Worker 里拉），
  // 只剩 feed 响应里的 play_addr。它和 desc / aweme_id 出自同一个对象，
  // 所以归属和标题都不会错。
  return dy2._scan();
}).then(function (r) {
  var hit = (r.media || []).filter(function (m) {
    return m.groupId === 'dy:7703222736834923818';
  })[0];
  assert.ok(hit, '当前视频的 play_addr 要出现在扫描结果里');
  assert.strictEqual(hit.pageTitle, '这条的文案 #话题', '标题就是同一个对象的 desc');
  assert.strictEqual(hit.awemeAtCapture, '7703222736834923818',
    '归属直接用它自带的 aweme_id，不靠时间推断');
}).then(function () {
  // ---------- 27. v2.15.6：页面内任务成品经扩展分块保存 ----------
  // B站页面内合并的成品不再在页面里 <a download>（大 blob 弹另存为会把 Chrome 卡死），
  // 而是分块 base64 交给后台 → offscreen 写 OPFS → 后台 chrome.downloads 保存。
  var sv = loadBundle({ title: 'B站' }, 'https://www.bilibili.com/video/BV1test');
  var big = new Uint8Array(2 * 1024 * 1024 + 123);
  for (var bi = 0; bi < big.length; bi++) big[bi] = bi % 251;
  return sv.__mcSaveViaExtension('B站视频.mp4', big.buffer, 'video/mp4', 'k1').then(function (r) {
    assert.strictEqual(r.ok, true, '扩展保存成功要 resolve ok');
    var msgs = sv._pageSaveMsgs;
    assert.strictEqual(msgs[0].action, 'pageSaveBegin', '先发 pageSaveBegin');
    assert.strictEqual(msgs[0].filename, 'B站视频.mp4', 'begin 带文件名');
    assert.strictEqual(msgs[0].key, 'k1', 'begin 带卡片 key（后台据此更新卡片状态）');
    assert.strictEqual(msgs[0].size, big.length, 'begin 带总字节数');
    var chunks = msgs.filter(function (m) { return m.action === 'pageSaveChunk'; });
    assert.strictEqual(chunks.length, 3, '2MB+123 字节按 1MB 分 3 块发送');
    var joined = Buffer.concat(chunks.map(function (c) { return Buffer.from(c.data, 'base64'); }));
    assert.strictEqual(joined.length, big.length, '分块拼起来字节数一致');
    assert.ok(joined[0] === 0 && joined[1] === 1 && joined[big.length - 1] === (big.length - 1) % 251,
      '分块内容与原始 buffer 完全一致');
    assert.strictEqual(msgs[msgs.length - 1].action, 'pageSaveEnd', '最后发 pageSaveEnd');
  });
}).then(function () {
  // 用户取消另存为：后台回 pageSaveDone cancelled → resolve 成 cancelled（任务完成，卡片待另存）
  var sv2 = loadBundle({ title: 'B站', pageSaveDone: { ok: false, cancelled: true } },
    'https://www.bilibili.com/video/BV1test2');
  return sv2.__mcSaveViaExtension('x.mp4', new Uint8Array(16).buffer, 'video/mp4', 'k2').then(function (r) {
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.cancelled, true, '取消另存为要 resolve 成 cancelled');
  });
}).then(function () {
  // ---------- 28. v2.15.7：页面内任务进度也发 queueProgress（弹窗队列 + 浮层展示） ----------
  var rp = loadBundle({ title: 'B站' }, 'https://www.bilibili.com/video/BV1rp');
  rp.__mcReport('job-1', 25, '下载分片 (48/719)', { loaded: 6000, total: 12000 });
  var qm = rp._allMsgs.filter(function (m) { return m && m.action === 'queueProgress'; }).pop();
  assert.ok(qm, '进度要发 queueProgress 给后台队列');
  assert.strictEqual(qm.taskId, 'job-1', '队列任务 id 就是 jobId');
  assert.strictEqual(qm.percent, 25, '带百分比');
  assert.strictEqual(qm.label, '下载分片 (48/719)', 'label 原样带过去（分片进度）');
  assert.strictEqual(qm.loaded, 6000, '带已下载字节数（队列显示已下载大小）');
  assert.strictEqual(qm.total, 12000, '带总大小');
  assert.ok(typeof qm.speed === 'number', '带速度字段');
  var jm = rp._allMsgs.filter(function (m) { return m && m.action === 'jobProgress'; }).pop();
  assert.ok(jm && jm.jobId === 'job-1' && jm.percent === 25, '原有 jobProgress 仍要发（弹窗卡片按钮进度）');
  // 取消标记后，下一次进度回调要抛取消错误（中止任务）
  rp.__mcCancelJob('job-1');
  var threw = false;
  try { rp.__mcReport('job-1', 50, '继续'); } catch (e) { threw = !!(e && e.cancelled); }
  assert.strictEqual(threw, true, '取消后 report 要抛 cancelled 错误（中止抓取/合并）');
}).then(function () {
  // ---------- 29. v2.16.0：抖音批量下载（喜欢列表 / 博主作品） ----------
  // 列表收集：喜欢页 DOM 滚动抓取（阿抖同款选择器），重复链接与非视频链接去掉。
  var dm = loadBundle({ title: '抖音' }, 'https://www.douyin.com/user/self?showTab=like');
  var dmLinks = [
    makeEl('a', { href: '/video/7700000000000008001', title: '视频一' }),
    makeEl('a', { href: 'https://www.douyin.com/note/7700000000000008002', title: '图文二' }),
    makeEl('a', { href: '/video/7700000000000008001?x=1', title: '重复的那条' }),
    makeEl('a', { href: '/user/abc', title: '不是视频' })
  ];
  dm.document.querySelectorAll = function (sel) {
    if (String(sel).indexOf('scroll-list') !== -1) return dmLinks;
    return [];
  };
  dm.document.querySelector = function () { return null; };
  var collectP = dm._send({ action: 'collectUserList', kind: 'like' });
  return dm._send({ action: 'batchDownload', batchId: 'b0', kind: 'like', items: [] }).then(function (emptyRes) {
    assert.strictEqual(emptyRes.ok, false, '空列表不能启动批量下载');
    return dm._send({ action: 'stopBatch' });
  }).then(function (stopRes) {
    assert.strictEqual(stopRes.ok, false, '没有批量任务时停止应返回失败');
    return collectP;
  }).then(function (r) {
    assert.strictEqual(r.ok, true, 'collectUserList 应返回 ok');
    assert.strictEqual(r.total, 2, '只收 /video/ 与 /note/，重复与非视频链接去掉');
    assert.strictEqual(r.items[0].id, '7700000000000008001');
    assert.strictEqual(r.items[0].title, '视频一', '标题取链接 title');
    assert.strictEqual(r.items[1].type, 'note', '图文标 note');
  });
}).then(function () {
  // ---------- 30. v2.16.3：图文笔记识别 + 批量默认跳过 ----------
  // 图文笔记的 detail.video 里是 BGM/音频，不是内容画面 —— 以前批量下载会误下 BGM。
  var dn = loadBundle({ title: '抖音' }, 'https://www.douyin.com/user/self?showTab=like');
  var noteDetail = {
    aweme_detail: {
      aweme_id: '7700000000000010001',
      desc: '图文笔记标题',
      preview_title: '图文笔记标题',
      video: { play_addr: { url_list: ['https://v1-web-prime.douyinvod.com/video/tos/cn/bgm/?a=1'] } },
      images: [
        { url_list: ['https://p3-pc-sign.douyinpic.com/tos-cn-i-1.jpeg?x=1'] },
        { url_list: ['https://p3-pc-sign.douyinpic.com/tos-cn-i-2.jpeg?x=1'] }
      ]
    }
  };
  var ni = dn.__mcDyDetailInfo(noteDetail);
  assert.strictEqual(ni.isNote, true, 'detail.images 非空 → 图文笔记');
  assert.strictEqual(ni.images.length, 2, '提取两张图片地址');
  assert.ok(/douyinpic\.com/.test(ni.images[0]), '图片地址取 url_list 第一个');
  var vidDetail = { aweme_detail: {
    aweme_id: '2', desc: 'v',
    video: { play_addr: { url_list: ['https://v1-web-prime.douyinvod.com/video/tos/cn/x/?a=1'] } }, images: []
  } };
  assert.strictEqual(dn.__mcDyDetailInfo(vidDetail).isNote, false, '没有 images → 普通视频');
  // 批量默认跳过图文：全是图文时不启动下载
  return dn._send({ action: 'batchDownload', batchId: 'b-note', kind: 'like',
    items: [{ id: '7700000000000010001', title: '图文一', type: 'note' }] }).then(function (r) {
    assert.strictEqual(r.ok, false, '全是图文且未勾选包含图文 → 不启动批量下载');
    assert.ok(/图文/.test(r.error || ''), '提示是图文已跳过：' + r.error);
    assert.strictEqual(r.skippedNotes, 1, '报告跳过的图文数量');
  });
}).then(function () {
  // ---------- 31. v2.16.4：遍历「到此为止」+ 记录深度 + 继续遍历 ----------
  // 喜欢页 DOM 一行 6 个：记录已遍历的卡片数（行数 = ceil(N/6)）；停止后下次从记录继续。
  var ds = loadBundle({ title: '抖音' }, 'https://www.douyin.com/user/self?showTab=like');
  var dLinks = [
    makeEl('a', { href: '/video/7700000000000020001', title: '视频一' }),
    makeEl('a', { href: '/video/7700000000000020002', title: '视频二' }),
    makeEl('a', { href: '/note/7700000000000020003', title: '图文三' })
  ];
  ds.document.querySelectorAll = function (sel) {
    if (String(sel).indexOf('scroll-list') !== -1) return dLinks;
    return [];
  };
  ds.document.querySelector = function () { return null; };
  // 第一轮：开始遍历后立刻「到此为止」→ 用当前已遍历到的卡片，记录深度 3（第 1 行）
  var firstP = ds._send({ action: 'collectUserList', kind: 'like' });
  var stopP = ds._send({ action: 'stopCollect' });
  return stopP.then(function () { return firstP; }).then(function (r1) {
    assert.strictEqual(r1.ok, true, '停止遍历也要返回已收集的结果');
    assert.strictEqual(r1.stopped, true, '标记为用户主动停止');
    assert.strictEqual(r1.items.length, 3, '本次遍历到 3 个（2 视频 + 1 图文）');
    assert.strictEqual(r1.depth, 3, '记录遍历深度 = 3 个');
    assert.strictEqual(r1.rows, 1, '网页版一行 6 个 → 第 1 行');
    // 第二轮：页面加载了更多（新增 1 个）→ 从记录深度 3 继续，只返回新增的那条
    dLinks.push(makeEl('a', { href: '/video/7700000000000020004', title: '视频四' }));
    var secondP = ds._send({ action: 'collectUserList', kind: 'like' });
    return ds._send({ action: 'stopCollect' }).then(function () { return secondP; });
  }).then(function (r2) {
    assert.strictEqual(r2.items.length, 1, '从记录深度继续：只返回新增的 1 个，不重复前面的');
    assert.strictEqual(r2.items[0].id, '7700000000000020004', '新增的是第 4 个视频');
    assert.strictEqual(r2.depth, 4, '深度更新为 4 个');
    // 「从头遍历」：忽略记录，从第 1 个重新遍历
    var thirdP = ds._send({ action: 'collectUserList', kind: 'like', fromStart: true });
    return ds._send({ action: 'stopCollect' }).then(function () { return thirdP; });
  }).then(function (r3) {
    assert.strictEqual(r3.items.length, 4, '从头遍历返回全部 4 个');
    dLinks.push(makeEl('a', { href: '/video/7700000000000020005', title: '视频五' }));
    dLinks.push(makeEl('a', { href: '/video/7700000000000020006', title: '视频六' }));
    dLinks.push(makeEl('a', { href: '/video/7700000000000020007', title: '视频七' }));
    var fourthP = ds._send({ action: 'collectUserList', kind: 'like', fromStart: true });
    return ds._send({ action: 'stopCollect' }).then(function () { return fourthP; });
  }).then(function (r4) {
    assert.strictEqual(r4.depth, 7, '7 个视频');
    assert.strictEqual(r4.rows, 2, '一行 6 个 → 7 个是第 2 行');
  });
}).then(function () {
  console.log('所有断言通过 ✔');
  console.log('  整串内容脚本加载期不抛（抛了后面全不执行，只剩一个孤帧）');
  console.log('  推荐流换片靠 DOM 上的当前视频 id（currentSrc 在抖音上是空的，不能用）');
  console.log('  搜索页 → 不取正文；笔记弹层 → 取正文；正文没渲染 → 带笔记号的兜底名');
  console.log('  data-cur="pointer" 锚点：不带 # 的正文也拿得到，包装层和短文本跳过');
  console.log('  换笔记（SPA 只改 modal_id）后名字跟着换，不吃上一篇的缓存');
  console.log('  正文被字体混淆 → 丢掉，退兜底名，绝不写乱码');
  console.log('  源码里没有不可见的私用区字符（一律写成 \\uXXXX）');
  console.log('  兜底名只缓存两秒 → 正文后渲染出来也能补上；真标题则长期记住');
  console.log('  推荐流：认出正在播的那条（预加载邻居/ blob: 不算），换一条名字跟着换');
  console.log('  正文候选合起来打分：话题标签是 <a> 的正文不再被漏掉，「展开」被摘掉');
  console.log('  正文排在 og:title 之前（抖音的 og 是站点标语）；没正文时 og 照旧管用');
  console.log('  常规站点：og → JSON-LD → twitter → meta name 逐路兜底，坏 JSON 不炸');
  console.log('  切了笔记会报出"什么时候切的"，popup 靠它把上一个视频排除掉');
  console.log('  推荐流（地址栏恒定）靠 DOM 上的当前视频 id 发现换片');
  console.log('  页面内任务成品分块交给扩展保存（不再页面 <a download> 大 blob）');
  console.log('  页面内任务进度同时发 jobProgress 与 queueProgress（队列展示/取消）');
  console.log('  抖音批量下载：DOM 列表收集去重（/video/ 与 /note/），空列表/无任务校验');
  console.log('  图文笔记识别（images 非空），批量默认跳过图文、报告跳过数量');
  console.log('  遍历「到此为止」记录深度（一行 6 个算行数），下次从记录继续，可从头遍历');
  process.exit(0);
}).catch(function (e) {
  console.error(e);
  process.exit(1);
});
