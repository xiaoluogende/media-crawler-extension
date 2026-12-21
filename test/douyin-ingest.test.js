// 抖音 feed 解析 → 上报 id↔token 映射（content_main.js 的 ingestList）。
//
// 背景（v1.1 修的确定 Bug）：ingestList() 里直接读 `text.length`，而 text 既不是
// 参数也不在作用域里 —— 每次都抛 ReferenceError，位于真正上报 MC_AWEME 之前。
// 于是 id↔token 映射一条都发不出去：归属算法再准也没用，入口就断了。
// 而且 Response.json() hook 里异常被 .catch 吞掉，页面看起来毫无异常。
//
// 这里把 content_main.js 真加载进 vm（带最小 window/document/Response 桩），
// 走一遍 Response.prototype.json 的 hook 与 SSR 读取，断言：
//   1. feed 解析后确实 post 出 MC_AWEME（id / token / desc / urls）
//   2. 跳转接口地址被准入过滤，只上报 CDN 直链
//   3. SSR（#RENDER_DATA）路径同样能上报
//
// Run: node test/douyin-ingest.test.js
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var ROOT = path.join(__dirname, '..');

var CDN = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/';
var TOK1 = 'oINGESTTOKEN0000000000001';
var TOK2 = 'oINGESTTOKEN0000000000002';
var DASHTOK1 = 'oDASHTRACKTOKEN00000000001';
var AWEME1 = '7700000000000001001';
var AWEME2 = '7700000000000001002';

var FEED = {
  aweme_list: [
    {
      aweme_id: AWEME1,
      desc: '第一条 feed 文案 #测试',
      video: {
        play_addr: {
          url_list: [
            'https://www.douyin.com/aweme/v1/play/?video_id=v0200fg10000abc',
            CDN + TOK1 + '/?a=6383'
          ],
          data_size: 1234567
        },
        bit_rate: [{
          play_addr: { url_list: [CDN + DASHTOK1 + '/media-video-hvc1/?a=6383'] }
        }]
      }
    },
    {
      aweme_id: AWEME2,
      desc: '第二条 feed 文案',
      video: {
        play_addr: { url_list: [CDN + TOK2 + '/media-video-hvc1/?a=6383'] }
      }
    }
  ]
};

function makeEnv(ssrText) {
  var posted = [];
  function FakeResponse(url) { this.url = url; }
  FakeResponse.prototype.json = function () { return Promise.resolve(FEED); };

  var doc = {
    readyState: 'complete',
    title: '抖音',
    getElementById: function (id) {
      if (id === 'RENDER_DATA' && ssrText) return { textContent: ssrText };
      return null;
    },
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    createElement: function () { return { style: {}, setAttribute: function () {}, appendChild: function () {} }; },
    addEventListener: function () {},
    body: { appendChild: function () {}, removeChild: function () {} },
    documentElement: { appendChild: function () {} }
  };

  var sandbox = {
    console: { log: function () {}, warn: function () {}, error: function () {} },
    document: doc,
    location: { href: 'https://www.douyin.com/?recommend=1', hostname: 'www.douyin.com', pathname: '/' },
    localStorage: { getItem: function () { return null; }, setItem: function () {} },
    performance: { getEntriesByType: function () { return []; }, now: function () { return 0; } },
    navigator: { userAgent: 'node' },
    setTimeout: function () { return 0; },
    clearTimeout: function () {},
    Promise: Promise, JSON: JSON, Math: Math, Date: Date, URL: URL,
    Uint8Array: Uint8Array, ArrayBuffer: ArrayBuffer, TextDecoder: TextDecoder,
    Response: FakeResponse,
    XMLHttpRequest: function () {},
    fetch: function () { return Promise.resolve(); },
    addEventListener: function () {},
    removeEventListener: function () {},
    postMessage: function (data) { posted.push(data); },
    atob: function (s) { return Buffer.from(s, 'base64').toString('binary'); },
    btoa: function (s) { return Buffer.from(s, 'binary').toString('base64'); }
  };
  sandbox.XMLHttpRequest.prototype.open = function () {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  ['content/aweme.js', 'content/content_main.js'].forEach(function (rel) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sandbox, { filename: rel });
  });
  return { sandbox: sandbox, posted: posted };
}

function awemes(posted) {
  return posted.filter(function (m) { return m && m.__MC_TYPE__ === 'MC_AWEME'; });
}

function settle(n) {
  var p = Promise.resolve();
  for (var i = 0; i < (n || 8); i++) p = p.then(function () { return new Promise(function (r) { setImmediate(r); }); });
  return p;
}

var env = makeEnv(null);
var resp = new env.sandbox.Response('https://www.douyin.com/aweme/v1/web/tab/feed/?device_platform=webapp&aid=6383');

resp.json().then(function () {
  return settle();
}).then(function () {
  var list = awemes(env.posted);
  assert.strictEqual(list.length, 2, 'feed 解析后要上报两条 MC_AWEME（ingestList 不能再抛 ReferenceError）');
  var a1 = list.filter(function (m) { return m.awemeId === AWEME1; })[0];
  var a2 = list.filter(function (m) { return m.awemeId === AWEME2; })[0];
  assert.ok(a1 && a2, '两条 aweme 都要带上 id');
  assert.strictEqual(a1.token, TOK1, 'id 对应的 token 正确（从 CDN 直链里抽）');
  assert.strictEqual(a2.token, TOK2, '第二条 token 正确');
  assert.strictEqual(a1.desc, '第一条 feed 文案 #测试', 'desc 一起带出去（标题要绑身份）');
  assert.strictEqual(a1.urls.length, 1, '跳转接口要被准入过滤，只留 CDN 直链');
  assert.ok(a1.urls[0].indexOf('/video/tos/') !== -1, '留下的是 CDN 直链');
  assert.strictEqual(a1.size, 1234567, 'play_addr.data_size 一起带出去');
  assert.ok(a1.tokens && a1.tokens.indexOf(TOK1) !== -1, 'play_addr 的 token 在 tokens 里');
  assert.ok(a1.tokens.indexOf(DASHTOK1) !== -1,
    'bit_rate 里 DASH 轨的 token 也要抽出来（播放器实际拉的是 media-video-hvc1，靠它精确归属）');
  assert.strictEqual(a1.urls.length, 1, 'urls 仍然只报 play_addr（DASH 轨由页面请求自然捕获）');
}).then(function () {
  // SSR 路径：#RENDER_DATA 里 URL 编码的 JSON，加载时读一次就该上报
  var ssr = encodeURIComponent(JSON.stringify({
    app: { videoDetail: FEED.aweme_list[1] }
  }));
  var env2 = makeEnv(ssr);
  return settle().then(function () {
    var list2 = awemes(env2.posted);
    assert.strictEqual(list2.length, 1, 'SSR（#RENDER_DATA）路径也要能上报映射');
    assert.strictEqual(list2[0].awemeId, AWEME2, 'SSR 里的 aweme id 正确');
    assert.strictEqual(list2[0].token, TOK2, 'SSR 里的 token 正确');
    assert.strictEqual(list2[0].desc, '第二条 feed 文案', 'SSR 里的 desc 正确');
  });
}).then(function () {
  console.log('所有断言通过 ✔');
  console.log('  ingestList 不再因未定义的 text 抛错 —— feed/SSR 都能上报 MC_AWEME');
  console.log('  上报带齐 awemeId / token / desc / urls / size（标题与归属同源）');
  console.log('  跳转接口地址被准入过滤，只留 CDN 直链');
  process.exit(0);
}).catch(function (e) {
  console.error(e);
  process.exit(1);
});
