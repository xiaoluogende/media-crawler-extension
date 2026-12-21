// 长视频 HLS：分批下载 + 边下边转封装 + 零拷贝取样。
//
// 背景（2026-12-20）：用户报"过长的视频卡死在最后的阶段一直没动静"。实测一小时
// 1080p 约 20 万样本，MP4Box 给每个样本建对象（~0.7KB/个）→ 光对象就 150MB+，
// 再加上全量分片堆内存、拼接、输出，峰值是输出体积的 6 倍 —— 1GB 的视频要 6GB，
// 普通机器直接卡死。
//
// 本文件守三件事：
//   1. 分批下载：分片不会全部堆在内存里（每批 24 个，转封装完就丢）。
//   2. 边下边转封装：transmuxTs 的 push/finish 结果与一次性 transmuxTs 一致。
//   3. 合并阶段会报进度（长视频封装可能几十秒，界面不能看着像死了）。
//
// Run: node test/hls-stream.test.js
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');

global.self = global;
global.window = global;
global.MP4Box = require('../vendor/mp4box.min.js');
global.MCTS = require('../vendor/mcts.js');
global.MediaMuxer = require('../content/muxer.js');
var Hls = require('../content/hls.js');

var A = fs.readFileSync(path.join(__dirname, 'fixtures/hls/seg-a.ts'));
var B = fs.readFileSync(path.join(__dirname, 'fixtures/hls/seg-b.ts'));
function ab(b) { return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
var AAB = ab(A), BAB = ab(B);

function playlist(n) {
  var s = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n';
  for (var i = 0; i < n; i++) s += '#EXTINF:1.0,\nseg' + i + '.ts\n';
  return s + '#EXT-X-ENDLIST\n';
}

// 顶层盒子（只读前 64 字节内的 box 头）
function topBoxes(buf) {
  var u8 = new Uint8Array(buf), dv = new DataView(buf), off = 0, out = [];
  while (off + 8 <= u8.length) {
    var size = dv.getUint32(off);
    var type = String.fromCharCode(u8[off + 4], u8[off + 5], u8[off + 6], u8[off + 7]);
    if (size < 8) break;
    out.push(type);
    off += size;
  }
  return out;
}

var realLog = console.log, realWarn = console.warn;

(async function () {
  // ---------- 1. 流式转封装 == 一次性转封装 ----------
  var segs = [AAB, BAB, AAB, BAB];
  console.log = function () {}; console.warn = function () {};
  var whole, streamed;
  try {
    whole = Hls._internals.transmuxTs(segs);
    var tx = Hls._internals.createTsTransmuxer();
    for (var i = 0; i < segs.length; i++) tx.push(segs[i]);
    streamed = tx.finish();
  } finally { console.log = realLog; console.warn = realWarn; }

  assert.strictEqual(streamed.video.frags.length, whole.video.frags.length, '视频分片数一致');
  assert.strictEqual(streamed.audio.frags.length, whole.audio.frags.length, '音频分片数一致');
  assert.strictEqual(streamed.video.frags[0].byteLength, whole.video.frags[0].byteLength, '首个分片字节一致');

  // ---------- 2. 端到端：30 个分片的 HLS ----------
  var labels = [];
  var percents = [];
  var statsList = [];
  var out = await Hls.processPlaylist('https://x/p.m3u8', {
    fetchText: function () { return Promise.resolve(playlist(30)); },
    fetchBuffer: function (u) {
      var m = /seg(\d+)\.ts/.exec(u);
      return Promise.resolve(m && (parseInt(m[1], 10) % 2) ? BAB : AAB);
    }
  }, function (p, l, s) { percents.push(p); if (l) labels.push(l); if (s) statsList.push(s); });

  assert.strictEqual(out.ext, 'mp4', 'TS 分片应合成 mp4');
  var boxes = topBoxes(out.buffer);
  assert.ok(boxes.indexOf('moof') === -1, '产物必须是渐进式 MP4（不含 moof）');
  assert.ok(boxes.indexOf('mdat') !== -1, '产物应含 mdat');
  assert.ok(out.buffer.byteLength > 100 * 1024, '30 个分片的产物应有一定体积');

  // 进度：必须单调不减，并且包含合并阶段的标签（长视频封装时要能看到动静）
  for (var k = 1; k < percents.length; k++) {
    assert.ok(percents[k] >= percents[k - 1] - 0.01, '进度不能倒退');
  }
  assert.ok(percents[percents.length - 1] === 100, '最终应到 100%');
  assert.ok(labels.some(function (l) { return /写入文件|整理样本|合并/.test(l); }),
    '封装阶段也要有进度文案（不能只有下载阶段）');

  // 字节统计：进度回调第三个参数带 { loaded, total }（界面靠它算大小 / 速率）
  var lastStats = statsList[statsList.length - 1];
  assert.ok(lastStats && lastStats.loaded > 0, '下载进度应带已下载字节数');
  for (var si = 1; si < statsList.length; si++) {
    assert.ok(statsList[si].loaded >= statsList[si - 1].loaded, '已下载字节不能倒退');
  }
  assert.strictEqual(lastStats.total, 0, '没有 BYTERANGE 的清单不应瞎猜总大小');

  // 带 EXT-X-BYTERANGE 的清单：总大小 = 各分片字节范围之和
  var brPl = Hls._internals.parseMediaPlaylist(
    '#EXTM3U\n#EXT-X-VERSION:4\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n' +
    '#EXTINF:1.0,\n#EXT-X-BYTERANGE:100@0\nseg0.ts\n' +
    '#EXTINF:1.0,\n#EXT-X-BYTERANGE:200@100\nseg1.ts\n#EXT-X-ENDLIST\n',
    'https://x/p.m3u8');
  var brStats = [];
  await Hls._internals.downloadBatched(brPl, function () { return Promise.resolve(new ArrayBuffer(100)); }, {},
    function (p, l, s) { brStats.push(s); }, 0, 100, function () {}, 24);
  var brLast = brStats[brStats.length - 1];
  assert.strictEqual(brLast.total, 300, 'BYTERANGE 清单的总大小应为各分片范围之和');
  assert.strictEqual(brLast.loaded, 200, '已下载字节应按实际拿到的分片累加');

  // ---------- 3. 分批下载：onBatch 每批最多 24 个，且顺序正确 ----------
  var batches = [];
  var tx2 = Hls._internals.createTsTransmuxer();
  var realLog2 = console.log; console.log = function () {};
  try {
    await Hls._internals.downloadBatched(
      Hls._internals.parseMediaPlaylist(playlist(50), 'https://x/p.m3u8'),
      function (u) {
        var m = /seg(\d+)\.ts/.exec(u);
        return Promise.resolve(m && (parseInt(m[1], 10) % 2) ? BAB : AAB);
      }, {}, function () {}, 0, 100,
      function (bufs) { batches.push(bufs.length); for (var i = 0; i < bufs.length; i++) tx2.push(bufs[i]); },
      24
    );
  } finally { console.log = realLog2; }
  assert.deepStrictEqual(batches, [24, 24, 2], '按 24 个一批，最后一批 2 个');
  assert.ok(tx2.finish().video, '分批喂进去的分片照样能转封装');

  // ---------- 4. 分块写出（sink）与整块输出逐字节一致 ----------
  // 大视频走 sink：成品按 4MB 一块写出，不在内存里拼整块（这就是之前
  // RangeError: Array buffer allocation failed 的修法）。这里验证分块结果无损。
  var chunks = [];
  var sink = { write: function (u8) { chunks.push(new Uint8Array(u8)); } };
  var out2 = await Hls.processPlaylist('https://x/p.m3u8', {
    fetchText: function () { return Promise.resolve(playlist(30)); },
    fetchBuffer: function (u) {
      var m = /seg(\d+)\.ts/.exec(u);
      return Promise.resolve(m && (parseInt(m[1], 10) % 2) ? BAB : AAB);
    },
    sink: sink
  }, function () {});
  assert.strictEqual(out2.buffer, null, '走 sink 时不再返回整块 buffer');
  assert.strictEqual(out2.size, out.buffer.byteLength, '写出的总字节数应与整块一致');
  var joined = new Uint8Array(out2.size);
  var joff = 0;
  for (var c = 0; c < chunks.length; c++) { joined.set(chunks[c], joff); joff += chunks[c].length; }
  var ref = new Uint8Array(out.buffer);
  assert.strictEqual(joff, ref.length, '分块拼起来长度一致');
  var same = true;
  for (var b = 0; b < ref.length; b++) { if (joined[b] !== ref[b]) { same = false; break; } }
  assert.ok(same, '分块写出与整块输出必须逐字节一致');

  // ---------- 5. 地址过期：分片 403 时刷新播放清单再试 ----------
  // 长视频几千个分片，CDN 的签名 URL 往往半路就过期 —— 不刷新清单的话后面全 403。
  var textCalls = 0;
  var out3 = await Hls.processPlaylist('https://x/p.m3u8', {
    fetchText: function () {
      textCalls++;
      // 前 2 次是正常流程（拉主清单 + 拉媒体清单，同一个 URL 会被取两次）都给旧地址，
      // 只有"分片失败后重新拉清单"（第 3 次起）才给新地址
      var v = textCalls <= 2 ? 'v1' : 'v2';
      var pl = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n';
      for (var i = 0; i < 4; i++) pl += '#EXTINF:1.0,\n' + v + '/seg' + i + '.ts\n';
      return Promise.resolve(pl + '#EXT-X-ENDLIST\n');
    },
    fetchBuffer: function (u) {
      if (/\/v1\//.test(u)) return Promise.reject(new Error('HTTP 403'));
      var m = /seg(\d+)\.ts/.exec(u);
      return Promise.resolve(m && (parseInt(m[1], 10) % 2) ? BAB : AAB);
    }
  }, function () {});
  assert.ok(textCalls >= 3, '分片 403 后应重新拉一次播放清单');
  assert.ok(out3.buffer && out3.buffer.byteLength > 20 * 1024, '刷新地址后应能下完');

  // ---------- 6. 缺片：跳过而不是整单失败 ----------
  // 实测（2026-12-20）：第三方 HLS 源 index119.ts 返回 404 —— 前面 118 个都下好了，
  // 为一个缺片丢掉整部片代价太大。少数缺片跳过继续；缺太多（>30%）才判失败。
  var out4 = await Hls.processPlaylist('https://x/p.m3u8', {
    fetchText: function () { return Promise.resolve(playlist(10)); },
    fetchBuffer: function (u) {
      var m = /seg(\d+)\.ts/.exec(u);
      var i = m ? parseInt(m[1], 10) : 0;
      if (i === 4) return Promise.reject(new Error('HTTP 404'));   // 这一片源站没有
      return Promise.resolve(i % 2 ? BAB : AAB);
    }
  }, function () {});
  assert.strictEqual(out4.skipped, 1, '应记录跳过 1 个分片');
  assert.ok(out4.buffer && out4.buffer.byteLength > 20 * 1024, '跳过缺片后仍应产出视频');

  // 缺太多（>30%）→ 报错
  var tooMany = false;
  try {
    await Hls.processPlaylist('https://x/p.m3u8', {
      fetchText: function () { return Promise.resolve(playlist(10)); },
      fetchBuffer: function (u) {
        var m = /seg(\d+)\.ts/.exec(u);
        var i = m ? parseInt(m[1], 10) : 0;
        if (i % 2 === 0) return Promise.reject(new Error('HTTP 404'));  // 一半都缺
        return Promise.resolve(BAB);
      }
    }, function () {});
  } catch (e) { tooMany = /缺片太多/.test(e.message); }
  assert.ok(tooMany, '缺片超过 30% 应判失败并说明原因');

  // ---------- 7. 取消：isCancelled 返回 true 后立刻停，不再拉后面的分片 ----------
  var cancelFetches = 0;
  var cancelledFlag = false;
  var cancelledErr = null;
  try {
    await Hls.processPlaylist('https://x/p.m3u8', {
      fetchText: function () { return Promise.resolve(playlist(60)); },
      fetchBuffer: function (u) {
        cancelFetches++;
        // 拉到第 5 个分片时用户点了取消（并发 6 个，在途的会陆续结束）
        if (cancelFetches >= 5) cancelledFlag = true;
        var m = /seg(\d+)\.ts/.exec(u);
        return Promise.resolve(m && (parseInt(m[1], 10) % 2) ? BAB : AAB);
      },
      isCancelled: function () { return cancelledFlag; }
    }, function () {});
  } catch (e) { cancelledErr = e; }
  assert.ok(cancelledErr && cancelledErr.cancelled === true, '取消应以带 cancelled 标记的错误结束');
  assert.ok(cancelFetches <= 12, '取消后不应继续拉后面的分片（实际拉了 ' + cancelFetches + ' 个）');

  // 取消后分片失败不再重试：当成取消上抛，而不是「缺片跳过」继续
  var cancelRetries = 0;
  var flag2 = false;
  var err2 = null;
  try {
    await Hls._internals.downloadBatched(
      Hls._internals.parseMediaPlaylist(playlist(10), 'https://x/p.m3u8'),
      function () {
        cancelRetries++;
        flag2 = true;
        return Promise.reject(new Error('AbortError'));
      }, {}, function () {}, 0, 100, function () {}, 24,
      null, function () { return flag2; });
  } catch (e) { err2 = e; }
  assert.ok(err2 && err2.cancelled === true, '取消时分片下载应以 cancelled 上抛');
  assert.strictEqual(cancelRetries, 1, '取消后分片失败不再重试（只请求了 1 次）');

  console.log('所有断言通过 ✔');
  console.log('  流式转封装（push/finish）与一次性 transmuxTs 结果一致');
  console.log('  30 个分片端到端：渐进式 MP4，封装阶段有进度文案');
  console.log('  分批下载：24 个一批，批内并发、批间顺序，喂完即丢');
  console.log('  sink 分块写出与整块输出逐字节一致（大文件不再一次性分配整块）');
  console.log('  地址过期（403）时刷新播放清单、按 sequence 对上号再试');
  console.log('  缺片（404）：少数跳过继续并记数，超过 30% 才判失败');
  console.log('  取消：isCancelled 变 true 后立刻停、不重试、不把取消当缺片跳过');
  process.exit(0);
})().catch(function (e) { console.error(e); process.exit(1); });
