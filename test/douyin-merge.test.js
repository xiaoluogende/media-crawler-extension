// 抖音「单文件只有画面」的合并链路（offscreen mergeTracks）。
//
// 实测（2.16.5）：feed 的 play_addr 单文件下载下来只有画面没有声音 —— 播放器实际
// 放的是分离轨（media-video-hvc1 + media-audio-und-mp）。现在的做法：单文件 +
// 页面上抓到的音频轨一起下，先看单文件自己有没有音轨：
//   - 有音轨 → 原样保存，不再叠一条（避免双音轨）
//   - 没有   → MediaMuxer 把音频轨合进去（不重新编码）
// 这里守：
//   1. 视频无音轨 + 音频轨 → 合并结果有 video + audio 两条轨
//   2. 视频本身有音轨 → 原样保存，不下载音频轨
//   3. 音频地址回网页/文本 → 报错，不写盘
//   4. 音频文件里没有音频轨 → 报错
//   5. 音画时长差太多 → 拒绝合并
//
// Run: node test/douyin-merge.test.js
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');

global.self = global;
global.window = global;
global.MP4Box = require('../vendor/mp4box.min.js');
global.MCTS = require('../vendor/mcts.js');
global.Mp4Check = require('../content/mp4-check.js');
global.MediaMuxer = require('../content/muxer.js');
var Hls = require('../content/hls.js');
var O = require('../offscreen/offscreen.js');

// ---------- 0. 下载通道的前提：DNR Referer 规则 + 权限 ----------
// 抖音 CDN 直链走 offscreen 扩展上下文 fetch：DNR 规则对 fetch() 生效（对
// chrome.downloads 的下载请求不生效），所以 Referer 必须由静态规则注入。
var manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
assert.ok(manifest.permissions.indexOf('declarativeNetRequest') !== -1, 'manifest 要有 declarativeNetRequest 权限');
assert.ok(manifest.permissions.indexOf('declarativeNetRequestWithHostAccess') !== -1, '要能按主机权限改头');
var rr = (manifest.declarative_net_request && manifest.declarative_net_request.rule_resources) || [];
assert.ok(rr.length > 0, '要声明静态 DNR 规则资源');
var rulePath = path.join(__dirname, '..', rr[0].path);
var rules = JSON.parse(fs.readFileSync(rulePath, 'utf8'));
var refRule = rules.filter(function (r) {
  return r && r.action && r.action.type === 'modifyHeaders' &&
    (r.action.requestHeaders || []).some(function (h) {
      return /^referer$/i.test(h.header) && h.operation === 'set' && /douyin\.com/.test(h.value);
    });
})[0];
assert.ok(refRule, '要有一条把 Referer 设成抖音域名的 modifyHeaders 规则');
var cond = refRule.condition || {};
assert.ok(/douyinvod/.test(String(cond.urlFilter || '')) ||
  (cond.requestDomains || []).some(function (d) { return /douyinvod/.test(d); }),
  '规则要匹配抖音 CDN');
assert.strictEqual(cond.resourceTypes, undefined, '不写 resourceTypes：写了会匹配不到扩展发起的请求');
// 页面内 fetch（content.js）要能读到 CDN 响应：响应头补 CORS（带凭证）
var respH = (refRule.action.responseHeaders || []);
var acao = respH.filter(function (h) { return /^access-control-allow-origin$/i.test(h.header); })[0];
var acac = respH.filter(function (h) { return /^access-control-allow-credentials$/i.test(h.header); })[0];
assert.ok(acao && /douyin\.com/.test(acao.value), '要补 Access-Control-Allow-Origin: https://www.douyin.com');
assert.ok(acac && /true/i.test(acac.value), '带凭证的请求必须同时补 Access-Control-Allow-Credentials: true');

function readSeg(name) {
  var b = fs.readFileSync(path.join(__dirname, 'fixtures', 'hls', name));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

// 用 TS 夹具转封装出「纯视频」「纯音频」两条真实 MP4 流
var segs = [readSeg('seg-a.ts'), readSeg('seg-b.ts')];
var realLog = console.log, realWarn = console.warn;
console.log = function () {}; console.warn = function () {};
var tracks;
try {
  tracks = Hls._internals.transmuxTs(segs);
} finally {
  console.log = realLog; console.warn = realWarn;
}
assert.ok(tracks.video && tracks.audio, '夹具应能转封装出音视频两条轨');

// transmuxTs 给的是 { init, frags } 分片写法；网络上下载到的是一整个文件 → 拼起来
function concatParts(p) {
  var parts = [p.init].concat(p.frags);
  var total = 0;
  parts.forEach(function (x) { total += x.byteLength; });
  var out = new Uint8Array(total), off = 0;
  parts.forEach(function (x) { out.set(new Uint8Array(x), off); off += x.byteLength; });
  return out.buffer;
}
var videoOnly = concatParts(tracks.video);
var audioOnly = concatParts(tracks.audio);

function makeSink() {
  var parts = [], total = 0;
  return {
    write: function (u8) { parts.push(u8); total += u8.length; },
    close: function () { return Promise.resolve(total); },
    bytes: function () { return total; },
    toUint8: function () {
      var out = new Uint8Array(total), off = 0;
      for (var i = 0; i < parts.length; i++) { out.set(parts[i], off); off += parts[i].length; }
      return out;
    }
  };
}

function u8Of(ab) { return new Uint8Array(ab); }

// 把一段 ArrayBuffer 当成 HTTP 响应喂给 fetch
function respOf(ab, contentType) {
  var u8 = u8Of(ab);
  return {
    ok: true,
    status: 200,
    headers: {
      get: function (k) {
        var key = String(k).toLowerCase();
        if (key === 'content-type') return contentType || 'video/mp4';
        if (key === 'content-length') return String(u8.length);
        return null;
      }
    },
    body: {
      getReader: function () {
        var sent = false;
        return {
          read: function () {
            if (sent) return Promise.resolve({ done: true });
            sent = true;
            return Promise.resolve({ done: false, value: u8 });
          },
          cancel: function () { return Promise.resolve(); }
        };
      },
      cancel: function () { return Promise.resolve(); }
    }
  };
}

function respText(text) {
  var u8 = u8Of(Buffer.from(text, 'utf8').buffer.slice(0));
  return {
    ok: true,
    status: 200,
    headers: { get: function (k) { return String(k).toLowerCase() === 'content-type' ? 'text/html' : null; } },
    body: {
      getReader: function () {
        var sent = false;
        return {
          read: function () {
            if (sent) return Promise.resolve({ done: true });
            sent = true;
            return Promise.resolve({ done: false, value: u8 });
          },
          cancel: function () { return Promise.resolve(); }
        };
      },
      cancel: function () { return Promise.resolve(); }
    }
  };
}

var fetched = [];
function withFetch(handler, fn) {
  var orig = global.fetch;
  fetched = [];
  global.fetch = function (url, init) {
    fetched.push({ url: url, credentials: init && init.credentials });
    return Promise.resolve(handler(url));
  };
  return fn().then(function (r) { global.fetch = orig; return r; },
    function (e) { global.fetch = orig; throw e; });
}

var V_URL = 'https://v1-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/vidonly/';
var A_URL = 'https://v1-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/audioonly/media-audio-und-mp/';

// ---------- 1. 视频无音轨 + 音频轨 → 合并 ----------
var sink1 = makeSink();
var mergedBuf = null;
withFetch(function (url) {
  if (url === V_URL) return respOf(videoOnly, 'video/mp4');
  if (url === A_URL) return respOf(audioOnly, 'audio/mp4');
  return respText('<!DOCTYPE html><html>403</html>');
}, function () {
  return O.mergeTracks({ url: V_URL, audioUrl: A_URL }, sink1, function () {}, null, function () {});
}).then(function (out) {
  assert.strictEqual(out.merged, true, '单文件没有音轨时应走合并');
  assert.ok(sink1.bytes() > 0, '合并结果应写进 sink');
  mergedBuf = sink1.toUint8().buffer;
  var rep = global.Mp4Check.validate(mergedBuf);
  var kinds = rep.tracks.map(function (t) { return t.kind; }).sort();
  assert.deepStrictEqual(kinds, ['audio', 'video'], '合并结果必须同时有视频轨和音频轨');
  assert.strictEqual(fetched.length, 2, '应该下载了视频流和音频流各一次');
  assert.strictEqual(fetched[0].credentials, 'include', '扩展上下文 fetch 要带凭证');
}).then(function () {
  // ---------- 2. 单文件自带音轨 → 原样保存，不再下载音频轨 ----------
  var sink2 = makeSink();
  return withFetch(function (url) {
    if (url === V_URL) return respOf(mergedBuf, 'video/mp4');
    throw new Error('不该请求 ' + url);
  }, function () {
    return O.mergeTracks({ url: V_URL, audioUrl: A_URL }, sink2, function () {}, null, function () {});
  }).then(function (out2) {
    assert.strictEqual(out2.merged, false, '单文件已有音轨时不该再合并');
    assert.strictEqual(sink2.bytes(), mergedBuf.byteLength, '应原样保存单文件');
    assert.strictEqual(fetched.length, 1, '单文件有音轨时不该再下载音频轨');
  });
}).then(function () {
  // ---------- 3. 音频地址回的是网页 → 报错 ----------
  var sink3 = makeSink();
  return withFetch(function (url) {
    if (url === V_URL) return respOf(videoOnly, 'video/mp4');
    return respText('<!DOCTYPE html><html>403 Forbidden</html>');
  }, function () {
    return O.mergeTracks({ url: V_URL, audioUrl: A_URL }, sink3, function () {}, null, function () {});
  }).then(function () {
    throw new Error('音频地址回网页应该报错');
  }, function (e) {
    assert.ok(/网页\/文本/.test(e.message), '报错要说明音频地址返回的是网页/文本：' + e.message);
    assert.strictEqual(sink3.bytes(), 0, '失败时不能写任何字节');
  });
}).then(function () {
  // ---------- 4. 音频地址给的其实是纯视频文件 → 没有音频轨，报错 ----------
  var sink4 = makeSink();
  return withFetch(function (url) {
    if (url === V_URL) return respOf(videoOnly, 'video/mp4');
    return respOf(videoOnly, 'video/mp4');
  }, function () {
    return O.mergeTracks({ url: V_URL, audioUrl: A_URL }, sink4, function () {}, null, function () {});
  }).then(function () {
    throw new Error('音频文件里没有音频轨应该报错');
  }, function (e) {
    assert.ok(/没有音频轨道/.test(e.message), '报错要说清没有音频轨：' + e.message);
    assert.strictEqual(sink4.bytes(), 0, '失败时不能写任何字节');
  });
}).then(function () {
  // ---------- 5. 音画时长核对 ----------
  assert.strictEqual(O.mergeDurationProblem(10000, 10400), '', '时长接近应允许合并');
  assert.strictEqual(O.mergeDurationProblem(10000, 9800), '', '差 200ms 允许');
  assert.ok(/时长不一致/.test(O.mergeDurationProblem(10000, 20000)), '差太多要拒绝');
  assert.ok(/时长不一致/.test(O.mergeDurationProblem(60000, 20000)), '长视频配短音频要拒绝');
  assert.strictEqual(O.mergeDurationProblem(0, 0), '', '读不到时长时不拦（交给封装器校验）');
}).then(function () {
  console.log('所有断言通过 ✔');
  console.log('  抖音单文件只有画面时：自动带上分离音频轨合并成完整 MP4');
  console.log('  单文件已有音轨时原样保存（不重复混音、不额外下载）');
  console.log('  音频地址回网页/没有音轨/时长对不上都不会被硬合');
  process.exit(0);
}).catch(function (e) {
  console.error(e);
  process.exit(1);
});
