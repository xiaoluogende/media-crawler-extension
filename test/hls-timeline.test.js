// Regression test for the "HLS 下载结果时间轴报废" bug.
//
// 症状（用户实测）：HLS 下出来的 mp4 在 PotPlayer 里播到 15 分钟左右卡住、只剩怪声，
// 进度条拖过断点会被弹回来；容器时长显示成几天。
//
// 成因是一条链，三段都得在才能炸：
//   1. 源流在某个分片处时间戳回跳（换源/插播/拼接）。
//   2. vendor/mcts.js 的 MP4Remuxer 用 `sampleDuration = nextDts - dts` 算时长，
//      回跳时 nextDts < dts → **负时长**。dtsCorrection 只修样本的“位置”，不修“时长”。
//   3. MP4Box 把这个负数写进 trun 的 uint32 字段 → 2^32-|d|；接着 muxer.js 的
//      fixFragmentTimestamps 是纯累加的，一个坏时长会**污染它之后每一个 tfdt**。
//      于是视频轨时间轴从 935 秒直接跳到 42 亿毫秒，音频轨却是好的 —— 音画错位、
//      播放器无法定位，崩在后面。
//
// 修法是在 mcts 里给那两处减法加下限（见 vendor/mcts.js 的 LOCAL PATCH 注释）。
// 本测试用两个真实 TS 分片（第二个的时间戳从自己的起点重新开始，即人为制造回跳）
// 跑完整的 transmuxTs → MediaMuxer.merge 链路，断言产物时间轴健康。
// 去掉那个补丁，本测试会失败（视频轨出现 2^32-|回跳| 的样本时长）。
//
// 同一条链路上还守着第二个 bug：mcts 的 AudioSpecificConfig 在 Chrome/桌面分支里
// 对**所有立体声** AAC 无条件标注 audioObjectType=5（HE-AAC/SBR），而流其实是 AAC-LC。
// 解码器于是启用 SBR 工具，实测把 8kHz 以上削掉 8~9 dB —— 成品听着发闷、"嗡嗡"。
// fixture 因此必须是立体声（单声道在原代码里走例外分支，触发不了）。
//
// fixture 是可再生的小文件，由 ffmpeg 生成，命令见 test/fixtures/hls/README.md
//
// 2026-12 追加：产物容器从「一个样本一个 moof 的分片 MP4」换成渐进式 MP4。
// 上面的负时长链路依然要守 —— 现在负时长会写进 stts 的 sample_delta，同样是
// uint32 回绕，症状一样。所以 timelineOf() 两种容器都读：有 moof 走 traf/trun，
// 没有就走 trak/stbl/stts，断言一行不改。容器形状本身由本文件末尾的
// topLevelBoxes() 断言 + test/muxer-progressive.test.js 一起守。
//
// Run: node test/hls-timeline.test.js
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');

// hls.js / muxer.js 在浏览器里靠全局拿依赖，Node 下照做。
global.self = global;
global.window = global;
global.MCTS = require('../vendor/mcts.js');
global.MP4Box = require('../vendor/mp4box.min.js');
global.MediaMuxer = require('../content/muxer.js');
var Hls = require('../content/hls.js');

var WRAP_LIMIT = 2147483648; // 2^31：任何 >= 它的样本时长都是 uint32 回绕产生的

function readSeg(name) {
  var b = fs.readFileSync(path.join(__dirname, 'fixtures', 'hls', name));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

// 只下钻到 moof > traf，取出每个 track 的 tfdt 序列和样本时长序列。
// 2026-12 起输出改为渐进式 MP4（ftyp + moov + mdat，没有任何 moof），
// 于是同一份断言要能同时读两种容器：分片走 moof/traf/trun，渐进式走
// moov/trak/stbl/stts。两种模式下 durs 都是「样本时长序列」，tfdts 都是
// 「按时间轴累加出来的位置序列」，后面的断言不用分叉。
function timelineOf(buf) {
  var dv = new DataView(buf);
  var u8 = new Uint8Array(buf);

  function each(start, end, cb) {
    var off = start;
    while (off + 8 <= end) {
      var size = dv.getUint32(off);
      var type = String.fromCharCode(u8[off + 4], u8[off + 5], u8[off + 6], u8[off + 7]);
      var hlen = 8;
      if (size === 1) { size = Number(dv.getBigUint64(off + 8)); hlen = 16; }
      else if (size === 0) { size = end - off; }
      if (size < hlen || off + size > end) return;
      cb(type, off, size, hlen);
      off += size;
    }
  }

  var tracks = {};
  each(0, buf.byteLength, function (type, off, size, hlen) {
    if (type !== 'moof') return;
    each(off + hlen, off + size, function (t2, o2, s2, h2) {
      if (t2 !== 'traf') return;
      var trackId = 0, tfdt = null, durs = [];
      each(o2 + h2, o2 + s2, function (t3, o3, s3, h3) {
        var body = o3 + h3;
        if (t3 === 'tfhd') {
          trackId = dv.getUint32(body + 4);
        } else if (t3 === 'tfdt') {
          tfdt = dv.getUint8(body) === 1 ? Number(dv.getBigUint64(body + 4)) : dv.getUint32(body + 4);
        } else if (t3 === 'trun') {
          var flags = dv.getUint32(body) & 0xFFFFFF;
          var n = dv.getUint32(body + 4);
          var p = body + 8;
          if (flags & 0x1) p += 4;
          if (flags & 0x4) p += 4;
          var stride = ((flags & 0x100) ? 4 : 0) + ((flags & 0x200) ? 4 : 0) +
                       ((flags & 0x400) ? 4 : 0) + ((flags & 0x800) ? 4 : 0);
          for (var k = 0; k < n && p + stride <= o3 + s3; k++) {
            if (flags & 0x100) durs.push(dv.getUint32(p));
            p += stride;
          }
        }
      });
      if (!trackId) return;
      var T = tracks[trackId] || (tracks[trackId] = { durs: [], tfdts: [] });
      if (tfdt !== null) T.tfdts.push(tfdt);
      for (var i = 0; i < durs.length; i++) T.durs.push(durs[i]);
    });
  });

  if (Object.keys(tracks).length > 0) return tracks;

  // Progressive path: moov > trak > mdia > (mdhd, minf > stbl > stts)
  each(0, buf.byteLength, function (type, off, size, hlen) {
    if (type !== 'moov') return;
    each(off + hlen, off + size, function (t2, o2, s2, h2) {
      if (t2 !== 'trak') return;
      var trackId = 0, timescale = 0, durs = [];
      each(o2 + h2, o2 + s2, function (t3, o3, s3, h3) {
        var body = o3 + h3;
        if (t3 === 'tkhd') {
          var tver = dv.getUint8(body);
          trackId = tver === 1 ? dv.getUint32(body + 4 + 16) : dv.getUint32(body + 4 + 8);
        } else if (t3 === 'mdia') {
          each(body, o3 + s3, function (t4, o4, s4, h4) {
            var b4 = o4 + h4;
            if (t4 === 'mdhd') {
              var mver = dv.getUint8(b4);
              timescale = mver === 1 ? dv.getUint32(b4 + 4 + 16) : dv.getUint32(b4 + 4 + 8);
            } else if (t4 === 'minf') {
              each(b4, o4 + s4, function (t5, o5, s5, h5) {
                if (t5 !== 'stbl') return;
                each(o5 + h5, o5 + s5, function (t6, o6, s6, h6) {
                  if (t6 !== 'stts') return;
                  var b6 = o6 + h6;
                  var n6 = dv.getUint32(b6 + 4);
                  var q = b6 + 8;
                  for (var e = 0; e < n6; e++) {
                    var cnt = dv.getUint32(q);
                    var delta = dv.getUint32(q + 4);
                    q += 8;
                    for (var c = 0; c < cnt; c++) durs.push(delta);
                  }
                });
              });
            }
          });
        }
      });
      if (!trackId || !durs.length) return;
      var T = tracks[trackId] || (tracks[trackId] = { durs: [], tfdts: [] });
      var acc = 0;
      var scale = timescale || 1000;
      for (var i = 0; i < durs.length; i++) {
        T.durs.push(durs[i]);
        T.tfdts.push(Math.round(acc / scale * 1000));
        acc += durs[i];
      }
      T.tfdts.push(Math.round(acc / scale * 1000));
    });
  });

  return tracks;
}

// 顶层盒子顺序。渐进式 MP4 必须正好是 ftyp + moov + mdat：
// 出现 moof 就说明退回了「一个样本一个分片」，正是本文件要防的回归。
function topLevelBoxes(buf) {
  var dv = new DataView(buf);
  var u8 = new Uint8Array(buf);
  var out = [];
  var off = 0;
  while (off + 8 <= buf.byteLength) {
    var size = dv.getUint32(off);
    var type = String.fromCharCode(u8[off + 4], u8[off + 5], u8[off + 6], u8[off + 7]);
    if (size === 1) size = Number(dv.getBigUint64(off + 8));
    else if (size === 0) size = buf.byteLength - off;
    if (size < 8 || off + size > buf.byteLength) break;
    out.push({ type: type, size: size, offset: off });
    off += size;
  }
  return out;
}

function movieSeconds(buf) {
  var dv = new DataView(buf);
  var u8 = new Uint8Array(buf);
  var off = 0, secs = null;
  while (off + 8 <= buf.byteLength) {
    var size = dv.getUint32(off);
    var type = String.fromCharCode(u8[off + 4], u8[off + 5], u8[off + 6], u8[off + 7]);
    var hlen = 8;
    if (size === 1) { size = Number(dv.getBigUint64(off + 8)); hlen = 16; }
    if (size < hlen || off + size > buf.byteLength) break;
    if (type === 'moov') {
      var p = off + hlen;
      while (p + 8 <= off + size) {
        var s2 = dv.getUint32(p);
        var t2 = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
        if (s2 < 8) break;
        if (t2 === 'mvhd') {
          var ver = dv.getUint8(p + 8);
          var ts = ver === 1 ? dv.getUint32(p + 8 + 20) : dv.getUint32(p + 8 + 12);
          var dur = ver === 1 ? Number(dv.getBigUint64(p + 8 + 24)) : dv.getUint32(p + 8 + 16);
          secs = dur / ts;
        }
        p += s2;
      }
    }
    off += size;
  }
  return secs;
}

// 音频轨的 AudioSpecificConfig（esds 里的 DecoderSpecificInfo）里的 audioObjectType。
// 必须是 2（AAC-LC）。mcts 的 Chrome/桌面分支曾对**所有**立体声 AAC 无条件写成
// 5（HE-AAC/SBR），且核心与扩展采样率填同一个值 —— 一个不存在的 1:1 SBR。
// 解码器于是启用 SBR 工具，实测把 8kHz 以上削掉 8~9 dB，成品发闷浑浊。
// 单声道不受影响（原代码对 channel_config === 1 有例外），所以 fixture 必须是立体声。
function audioObjectTypeOf(buf) {
  var u8 = new Uint8Array(buf);
  for (var i = 0; i + 6 <= u8.length; i++) {
    if (u8[i] === 0x05 && (u8[i + 1] === 2 || u8[i + 1] === 4)) {
      var aot = u8[i + 2] >> 3;
      if (aot === 2 || aot === 5) return aot;
    }
  }
  return null;
}

var segs = [readSeg('seg-a.ts'), readSeg('seg-b.ts')];

// mcts 首次解析会往 console 打 PAT/PMT 日志，测试输出没必要看这些。
var realLog = console.log, realWarn = console.warn;
console.log = function () {}; console.warn = function () {};
var t;
try {
  t = Hls._internals.transmuxTs(segs);
} finally {
  console.log = realLog; console.warn = realWarn;
}

assert.ok(t.video && t.video.frags && t.video.frags.length > 0, '转封装应产出视频轨');
assert.ok(t.audio && t.audio.frags && t.audio.frags.length > 0, '转封装应产出音频轨');

global.MediaMuxer.merge(t.video, t.audio).then(function (r) {
  var buf = r.buffer;

  // 容器形状：渐进式 MP4 只能是 ftyp + moov + mdat。
  // 旧实现是「一个样本一个 moof」，68 分钟的视频会吐 27 万个分片，
  // 播放器打不开、必须用 ffmpeg 修补 —— 这条断言就是防它回来。
  var boxes = topLevelBoxes(buf);
  assert.deepStrictEqual(
    boxes.map(function (b) { return b.type; }),
    ['ftyp', 'moov', 'mdat'],
    '输出必须是渐进式 MP4（ftyp + moov + mdat），实际顶层盒子：' +
    boxes.map(function (b) { return b.type; }).join(' + ')
  );
  assert.ok(boxes[1].offset === boxes[0].size, 'moov 必须紧跟 ftyp（faststart）');
  assert.ok(boxes[2].size > 1000, 'mdat 应包含全部样本数据');

  var tl = timelineOf(buf);
  var ids = Object.keys(tl);

  assert.strictEqual(ids.length, 2, '合并结果应含视频+音频两条轨');

  ids.forEach(function (id) {
    var T = tl[id];
    assert.ok(T.durs.length > 0, 'track ' + id + ' 应含样本');

    T.durs.forEach(function (d) {
      assert.ok(d > 0, 'track ' + id + ' 出现非正 sample duration: ' + d);
      assert.ok(d < WRAP_LIMIT,
        'track ' + id + ' 出现 2^32 回绕的 sample duration: ' + d +
        '（负时长被写进 uint32，源时间戳回跳未处理）');
    });

    for (var i = 1; i < T.tfdts.length; i++) {
      assert.ok(T.tfdts[i] >= T.tfdts[i - 1],
        'track ' + id + ' 时间轴倒退: moof#' + i + ' ' + T.tfdts[i - 1] + ' -> ' + T.tfdts[i]);
    }
  });

  // 两个约 1 秒的分片，且第二个的时间戳比第一个的结尾**更早**（回跳）。
  // 修复后时间轴应当被顺滑地接上，总长在 2 秒上下；修复前这里会是 4294968 秒。
  var videoLast = tl['1'] ? tl['1'].tfdts[tl['1'].tfdts.length - 1] : null;
  assert.ok(videoLast > 1500 && videoLast < 3000,
    '视频轨总长应约 2 秒，实际 ' + videoLast + ' ms（时间轴被回绕值污染）');

  var secs = movieSeconds(buf);
  assert.ok(secs !== null && secs > 1 && secs < 10,
    '容器时长应约 2 秒，实际 ' + secs + ' 秒');

  var aot = audioObjectTypeOf(buf);
  assert.strictEqual(aot, 2,
    '音频 AudioSpecificConfig 的 audioObjectType 必须是 2 (AAC-LC)，实际 ' + aot +
    '（5 = HE-AAC/SBR：解码器会启用 SBR 工具把高频削掉，成品发闷浑浊）');

  console.log('所有断言通过 ✔');
  console.log('  视频轨 样本数 =', tl['1'].durs.length,
    ' 总长 =', videoLast, 'ms');
  console.log('  音频轨 样本数 =', tl['2'].durs.length,
    ' 总长 =', tl['2'].tfdts[tl['2'].tfdts.length - 1], 'ms');
  console.log('  容器时长 =', secs.toFixed(3), '秒');
  console.log('  音频 audioObjectType =', aot, '(2 = AAC-LC ✓)');
  process.exit(0);
}).catch(function (e) {
  console.error(e && e.stack || e);
  process.exit(1);
});
