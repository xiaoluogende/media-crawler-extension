// Guard for the progressive MP4 writer (content/muxer.js).
//
// 背景：MP4Box 0.5.2 的 addSample() 每次调用都无条件 createSingleSampleMoof()，
// 也就是「一个样本一个 moof+mdat」。实测 68 分钟的 HLS 下载产出 278,472 个分片、
// 多花 27 MB 盒子开销，绝大多数播放器（电视、手机、Windows 自带播放器）打不开
// 或者拖动就卡死 —— 用户只能先用 ffmpeg 重封装一遍才能看。
//
// 现在 muxer.js 自己写容器（ftyp + moov + mdat，stts/ctts/stss/stsc/stsz/stco），
// 本测试守四件事：
//   1. 容器形状：顶层只有 ftyp + moov + mdat，一个 moof 都不许有。
//   2. 样本无损：从产物里解出来的每个样本，必须和送进去的样本逐字节相同、顺序相同。
//   3. 表格自洽：stsz 总和 == mdat 净荷；每个 stco 块偏移都落在 mdat 内。
//   4. 单轨也能出：remux(仅视频) / remux(仅音频) 同样走渐进式。
//
// Run: node test/muxer-progressive.test.js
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

var MP4Box = global.MP4Box;
var MediaMuxer = global.MediaMuxer;

function readSeg(name) {
  var b = fs.readFileSync(path.join(__dirname, 'fixtures', 'hls', name));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

// ---- 容器解析 ----------------------------------------------------------

function walk(buf, start, end, cb) {
  var dv = new DataView(buf);
  var u8 = new Uint8Array(buf);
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

function topLevel(buf) {
  var out = [];
  walk(buf, 0, buf.byteLength, function (type, off, size, hlen) {
    out.push({ type: type, offset: off, size: size, body: off + hlen });
  });
  return out;
}

function find(buf, start, end, want) {
  var hit = null;
  walk(buf, start, end, function (type, off, size, hlen) {
    if (type === want && !hit) hit = { offset: off, size: size, body: off + hlen };
  });
  return hit;
}

// 从 moov 里读出每条轨的样本表摘要。
function readTrackTables(buf) {
  var dv = new DataView(buf);
  var u8 = new Uint8Array(buf);
  var moov = find(buf, 0, buf.byteLength, 'moov');
  assert.ok(moov, '缺少 moov');

  var tracks = [];
  walk(buf, moov.body, moov.offset + moov.size, function (type, off, size, hlen) {
    if (type !== 'trak') return;
    var info = { id: 0, timescale: 0, sizes: [], chunkOffsets: [], syncCount: null, stsdType: '' };
    walk(buf, off + hlen, off + size, function (t2, o2, s2, h2) {
      var b2 = o2 + h2;
      if (t2 === 'tkhd') {
        info.id = dv.getUint8(b2) === 1 ? dv.getUint32(b2 + 4 + 16) : dv.getUint32(b2 + 4 + 8);
      } else if (t2 === 'mdia') {
        walk(buf, b2, o2 + s2, function (t3, o3, s3, h3) {
          var b3 = o3 + h3;
          if (t3 === 'mdhd') {
            info.timescale = dv.getUint8(b3) === 1 ? dv.getUint32(b3 + 4 + 16) : dv.getUint32(b3 + 4 + 8);
          } else if (t3 === 'minf') {
            walk(buf, b3, o3 + s3, function (t4, o4, s4, h4) {
              if (t4 !== 'stbl') return;
              walk(buf, o4 + h4, o4 + s4, function (t5, o5, s5, h5) {
                var b5 = o5 + h5;
                if (t5 === 'stsz') {
                  var fixed = dv.getUint32(b5 + 4);
                  var n = dv.getUint32(b5 + 8);
                  if (fixed === 0) {
                    for (var i = 0; i < n; i++) info.sizes.push(dv.getUint32(b5 + 12 + i * 4));
                  } else {
                    for (var j = 0; j < n; j++) info.sizes.push(fixed);
                  }
                } else if (t5 === 'stco' || t5 === 'co64') {
                  var cn = dv.getUint32(b5 + 4);
                  for (var k = 0; k < cn; k++) {
                    info.chunkOffsets.push(t5 === 'co64'
                      ? Number(dv.getBigUint64(b5 + 8 + k * 8))
                      : dv.getUint32(b5 + 8 + k * 4));
                  }
                  info.co64 = (t5 === 'co64');
                } else if (t5 === 'stss') {
                  info.syncCount = dv.getUint32(b5 + 4);
                } else if (t5 === 'stsd') {
                  info.stsdType = String.fromCharCode(u8[b5 + 12], u8[b5 + 13], u8[b5 + 14], u8[b5 + 15]);
                }
              });
            });
          }
        });
      }
    });
    tracks.push(info);
  });
  return tracks;
}

// 测试辅助：{init, frags} 拼回一整块（只为拿 MP4Box 独立复核一遍，生产代码不拼接）
function flat(x) {
  if (!x || !x.frags) return x;
  var parts = [x.init].concat(x.frags);
  var total = 0, i;
  for (i = 0; i < parts.length; i++) total += parts[i].byteLength;
  var out = new Uint8Array(total), off = 0;
  for (i = 0; i < parts.length; i++) { out.set(new Uint8Array(parts[i]), off); off += parts[i].byteLength; }
  return out.buffer;
}

// 用 MP4Box 把产物里的样本原样解出来（顺序、字节都要对得上）。
function extractSamples(ab) {
  ab = flat(ab);
  return new Promise(function (resolve, reject) {
    var file = MP4Box.createFile();
    var info = null;
    var by = {};
    var settled = false;
    file.onReady = function (i) {
      info = i;
      i.tracks.forEach(function (t) {
        file.setExtractionOptions(t.id, {}, { nbSamples: Math.max(1, t.nb_samples) });
        by[t.id] = [];
      });
      file.start();
    };
    file.onSamples = function (id, user, samples) {
      by[id] = by[id].concat(samples);
      var done = info.tracks.every(function (t) { return by[t.id].length >= t.nb_samples; });
      if (done && !settled) { settled = true; resolve({ info: info, by: by }); }
    };
    file.onError = function (e) { if (!settled) { settled = true; reject(new Error(String(e))); } };
    ab.fileStart = 0;
    file.appendBuffer(ab);
    file.flush();
    setTimeout(function () {
      if (!settled && info) { settled = true; resolve({ info: info, by: by }); }
    }, 8000);
  });
}

function sameBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  for (var i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ---- 主流程 ------------------------------------------------------------

var segs = [readSeg('seg-a.ts'), readSeg('seg-b.ts')];

var realLog = console.log, realWarn = console.warn;
console.log = function () {}; console.warn = function () {};
var t;
try {
  t = Hls._internals.transmuxTs(segs);
} finally {
  console.log = realLog; console.warn = realWarn;
}

assert.ok(t.video && t.audio, '转封装应产出音视频两轨');

function assertProgressiveLayout(buf, label) {
  var boxes = topLevel(buf);
  assert.deepStrictEqual(
    boxes.map(function (b) { return b.type; }),
    ['ftyp', 'moov', 'mdat'],
    label + ' 必须是渐进式 MP4（ftyp + moov + mdat），实际：' +
    boxes.map(function (b) { return b.type; }).join(' + ')
  );
  var mdat = boxes[2];
  assert.strictEqual(boxes[1].offset, boxes[0].size, label + '：moov 必须紧跟 ftyp');
  return { boxes: boxes, mdat: mdat };
}

function assertTablesConsistent(buf, layout, label) {
  var tables = readTrackTables(buf);
  assert.ok(tables.length > 0, label + '：moov 里应有轨道');
  var payload = layout.mdat.size - 8;
  var total = 0;
  tables.forEach(function (tr) {
    var sum = 0;
    tr.sizes.forEach(function (s) { sum += s; });
    total += sum;
    assert.ok(tr.sizes.length > 0, label + '：track ' + tr.id + ' 没有样本');
    assert.ok(tr.chunkOffsets.length > 0, label + '：track ' + tr.id + ' 没有块偏移');
    tr.chunkOffsets.forEach(function (o) {
      assert.ok(o >= layout.mdat.body && o < layout.mdat.offset + layout.mdat.size,
        label + '：track ' + tr.id + ' 的块偏移 ' + o + ' 落在 mdat 之外');
    });
    // 块偏移必须单调递增（分块是按写入顺序登记的）
    for (var i = 1; i < tr.chunkOffsets.length; i++) {
      assert.ok(tr.chunkOffsets[i] > tr.chunkOffsets[i - 1],
        label + '：track ' + tr.id + ' 的块偏移不是递增的');
    }
  });
  assert.strictEqual(total, payload,
    label + '：stsz 总和 ' + total + ' 应等于 mdat 净荷 ' + payload);
  return tables;
}

MediaMuxer.merge(t.video, t.audio).then(function (merged) {
  var buf = merged.buffer;
  var layout = assertProgressiveLayout(buf, '合并输出');
  var tables = assertTablesConsistent(buf, layout, '合并输出');

  assert.strictEqual(tables.length, 2, '合并输出应有视频 + 音频两条轨');
  assert.strictEqual(tables[0].stsdType, 'avc1', '视频轨 sample entry 应为 avc1');
  assert.strictEqual(tables[1].stsdType, 'mp4a', '音频轨 sample entry 应为 mp4a');
  assert.ok(tables[0].syncCount > 0, '视频轨应带 stss 关键帧表');
  assert.ok(tables[1].syncCount === null, '音频轨不需要 stss（全部可随机访问）');

  // 逐字节比对：产物里的样本 == 送进去的样本（顺序、内容都不能变）
  return Promise.all([
    extractSamples(buf),
    extractSamples(t.video),
    extractSamples(t.audio)
  ]).then(function (all) {
    var outP = all[0], srcV = all[1], srcA = all[2];
    var outV = outP.by[1] || [];
    var outA = outP.by[2] || [];
    var inV = srcV.by[srcV.info.tracks[0].id] || [];
    var inA = srcA.by[srcA.info.tracks[0].id] || [];

    assert.strictEqual(outV.length, inV.length,
      '视频样本数必须一致：产物 ' + outV.length + ' vs 源 ' + inV.length);
    assert.strictEqual(outA.length, inA.length,
      '音频样本数必须一致：产物 ' + outA.length + ' vs 源 ' + inA.length);

    inV.forEach(function (s, i) {
      assert.ok(sameBytes(outV[i].data, s.data), '视频样本 #' + i + ' 字节不一致');
      assert.strictEqual(outV[i].duration, s.duration, '视频样本 #' + i + ' 时长不一致');
    });
    inA.forEach(function (s, i) {
      assert.ok(sameBytes(outA[i].data, s.data), '音频样本 #' + i + ' 字节不一致');
      assert.strictEqual(outA[i].duration, s.duration, '音频样本 #' + i + ' 时长不一致');
    });

    console.log('合并输出 ✔');
    console.log('  顶层盒子 = ' + layout.boxes.map(function (b) { return b.type + '(' + b.size + ')'; }).join(' + '));
    console.log('  视频样本 = ' + outV.length + '，音频样本 = ' + outA.length + '（逐字节一致）');
    console.log('  视频块数 = ' + tables[0].chunkOffsets.length + '，音频块数 = ' + tables[1].chunkOffsets.length);

    // 单轨路径同样要是渐进式
    return MediaMuxer.remux(t.video);
  }).then(function (videoOnly) {
    assert.strictEqual(videoOnly.ext, 'mp4');
    var layout = assertProgressiveLayout(videoOnly.buffer, '仅视频输出');
    var tables = assertTablesConsistent(videoOnly.buffer, layout, '仅视频输出');
    assert.strictEqual(tables.length, 1, '仅视频输出应只有一条轨');
    console.log('仅视频输出 ✔  ' + videoOnly.buffer.byteLength + ' 字节');

    return MediaMuxer.remux(t.audio);
  }).then(function (audioOnly) {
    assert.strictEqual(audioOnly.ext, 'm4a', '纯音频应输出 m4a');
    var layout = assertProgressiveLayout(audioOnly.buffer, '仅音频输出');
    var tables = assertTablesConsistent(audioOnly.buffer, layout, '仅音频输出');
    assert.strictEqual(tables.length, 1, '仅音频输出应只有一条轨');
    assert.strictEqual(tables[0].stsdType, 'mp4a');
    console.log('仅音频输出 ✔  ' + audioOnly.buffer.byteLength + ' 字节');

    console.log('所有断言通过 ✔');
    process.exit(0);
  });
}).catch(function (e) {
  console.error(e && e.stack || e);
  process.exit(1);
});
