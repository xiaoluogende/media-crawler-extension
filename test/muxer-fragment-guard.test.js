// 分片兜底的规模上限守卫（content/muxer.js 的 fragmentedTooBig / FRAGMENTABLE_WHY）。
//
// 背景：buildFragmented 是「一个样本一个 moof」，所以 moof 数 == 样本数。正常 fMP4
// 大约每 1~2 秒一个 moof，这条路比它密 100 倍。
//
// 实测 2026-12-26（用户报「一打开就卡死」的那个文件）：
//   F:\[奥术魔刃]…LIVE_HLS完整视频 (1).mp4，318.5MB，1 小时，720p H.264 + AAC
//   → 276,752 个 moof，每个固定 100 字节，无 sidx，moov 只有 1113 字节
//   → 按 3599.966s×30fps + 3599.736s×48000/1024 推算样本数 276,737 ≈ 276,752，确认吻合
//   → 磁盘 5195MB/s 无压力，ffprobe 解析全片 21.4s 单核满载 → 瓶颈是 CPU 索引解析
//
// 修复前的两个洞：
//   1. canWriteProgressiveWhy() 非空时 build() 直接走 buildFragmented，**完全没有规模
//      检查**（而渐进式抛异常那条路有 200MB 守卫）→ 大文件静默产出几十万个 moof。
//   2. no-mp4box / no-srcentry 时分片兜底**本身就跑不了**（addTrack 要读
//      desc.srcEntry.boxes），却一头撞进去，报的是没法看的 TypeError。
//      只有 no-datastream 是真正可用的兜底场景。
//
// 本测试守住：
//   1. 规模统计准确（样本数 + 字节数，容忍 data 缺失 / null 样本）。
//   2. 样本数是独立维度 —— 30KB 但 3 万样本同样必须拒绝（只看体积会漏）。
//   3. no-datastream 路径超限要报错；不可用的兜底要给出可读错误而不是 TypeError。
//   4. 小规模仍允许走兜底；正常渐进式路径不受影响。
//
// Run: node test/muxer-fragment-guard.test.js
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');

global.self = global;
global.window = global;

// ---- 造样本 ------------------------------------------------------------

// 造一条 desc：count 个样本，每个样本 byteLen 字节。
function makeDesc(count, byteLen) {
  var samples = [];
  for (var i = 0; i < count; i++) {
    samples.push({
      data: new Uint8Array(byteLen), duration: 1000,
      dts: i * 1000, cts: i * 1000, is_sync: i === 0
    });
  }
  return { kind: 'video', samples: samples };
}

var realMp4box = require('../vendor/mp4box.min.js');
global.MP4Box = realMp4box;
var M = require('../content/muxer.js');
var I = M._internals;

// ---- 1. 规模统计本身要准 ----------------------------------------------

var d = makeDesc(100, 1024);
var s = I.fragmentedScale([d, makeDesc(50, 512)]);
assert.strictEqual(s.samples, 150, '样本数应等于各轨之和');
assert.strictEqual(s.bytes, 100 * 1024 + 50 * 512, '字节数应等于各样本 data.byteLength 之和');

assert.strictEqual(I.fragmentedScale([]).samples, 0, '空输入样本数为 0');
assert.strictEqual(I.fragmentedScale([]).bytes, 0, '空输入字节数为 0');

// 样本缺 data / samples 里有 null 时不能炸（真实解析里可能有这种样本）
var odd = I.fragmentedScale([{ samples: [{ duration: 1 }, { data: null }, null] }, null]);
assert.strictEqual(odd.samples, 3, '样本数按数组长度算（往多了估更安全）');
assert.strictEqual(odd.bytes, 0, '缺 data 的样本不计入字节数');

// ---- 2. 样本数是独立维度 ----------------------------------------------

assert.ok(I.MAX_FRAGMENTED_BYTES > 0, '字节上限必须存在');
assert.ok(I.MAX_FRAGMENTED_SAMPLES > 0, '样本数上限必须存在');

// 小规模：允许走兜底（返回 null = 不拦）
assert.strictEqual(I.fragmentedTooBig([makeDesc(100, 1024)]), null,
  '小文件必须仍允许走分片兜底，不能一刀切堵死');

// 超字节上限：拦
var bigBytes = I.fragmentedTooBig([makeDesc(10, I.MAX_FRAGMENTED_BYTES / 10 + 1)]);
assert.ok(bigBytes && /视频过大/.test(bigBytes),
  '超过字节上限必须报错，实际：' + bigBytes);

// 超样本数上限：拦（哪怕总字节数只有 30KB —— 这正是只看体积会漏掉的场景）
var manySamples = I.fragmentedTooBig([makeDesc(I.MAX_FRAGMENTED_SAMPLES + 1, 1)]);
assert.ok(manySamples && /样本数过多/.test(manySamples),
  '体积很小但样本数超限也必须拦下，实际：' + manySamples);

// 复现真事故的规模：1 小时 30fps 视频 + 48kHz AAC ≈ 27.6 万样本
var realWhy = I.fragmentedTooBig([makeDesc(107999, 1200), makeDesc(168738, 700)]);
assert.ok(realWhy, '实测事故规模（约 27.6 万样本）必须被拦下');
assert.ok(/视频过大|样本数过多/.test(realWhy),
  '拦下的原因应是体积或样本数超限，实际：' + realWhy);

// ---- 3. 不可用的兜底要给出可读错误 ------------------------------------
// no-srcentry / no-mp4box 时分片兜底本身跑不了（addTrack 要读 srcEntry.boxes），
// 修复前报的是「Cannot read properties of undefined (reading 'boxes')」。
var noSrc = makeDesc(50, 1024);
delete noSrc.srcEntry;
assert.throws(function () { I.build([noSrc]); },
  /无法封装：no-srcentry/, 'no-srcentry 应给出可读错误，而不是 TypeError');
assert.ok(/^unbuildable\(no-srcentry\)$/.test(I.getBuildMode()),
  'buildMode 应记为 unbuildable(no-srcentry)，实际：' + I.getBuildMode());

// ---- 4. no-datastream 路径（唯一真正可用的兜底）要过规模上限 ---------
// 另起一个模块实例：MP4Box 只有 createFile，且全局没有 DataStream。
delete require.cache[require.resolve('../content/muxer.js')];
var savedMP4Box = global.MP4Box;
global.MP4Box = { createFile: realMp4box.createFile };
assert.strictEqual(typeof global.DataStream, 'undefined', '前提：Node 下 DataStream 不是全局变量');
var M2 = require('../content/muxer.js');
var I2 = M2._internals;

// 前提确认：这个形态下确实走不了渐进式
assert.strictEqual(I2.canWriteProgressive([{ srcEntry: {} }]), false,
  '前提：无 DataStream 时 canWriteProgressive 应为 false');

// 4a. 超样本数上限 → 必须报错（修复前静默产出几十万个 moof）
var manyNoDs = makeDesc(I2.MAX_FRAGMENTED_SAMPLES + 1, 1);
manyNoDs.srcEntry = { boxes: [] };
manyNoDs.opt = { type: 'avc1', timescale: 1000, media_duration: 30000, hdlr: 'vide', name: 'v' };
assert.throws(function () { I2.build([manyNoDs]); },
  /样本数过多/, 'no-datastream 超样本数上限必须抛错');
assert.ok(/fragmented-blocked\(no-datastream\)/.test(I2.getBuildMode()),
  'buildMode 应记为 fragmented-blocked，实际：' + I2.getBuildMode());

// 4b. 超字节上限 → 必须报错
var bigNoDs = makeDesc(10, I2.MAX_FRAGMENTED_BYTES / 10 + 1);
bigNoDs.srcEntry = { boxes: [] };
bigNoDs.opt = { type: 'avc1', timescale: 1000, media_duration: 30000, hdlr: 'vide', name: 'v' };
assert.throws(function () { I2.build([bigNoDs]); },
  /视频过大/, 'no-datastream 超字节上限必须抛错');

// 4c. 小规模 → 仍允许走兜底（不能误伤）
var smallNoDs = makeDesc(50, 1024);
smallNoDs.srcEntry = { boxes: [] };
smallNoDs.opt = { type: 'avc1', timescale: 1000, media_duration: 50000, hdlr: 'vide', name: 'v' };
var smallOut = I2.build([smallNoDs]);
assert.ok(smallOut && smallOut.byteLength > 0, '小规模 no-datastream 应仍能产出内容');
assert.ok(/^fragmented\(no-datastream\)$/.test(I2.getBuildMode()),
  '小规模应记为 fragmented(no-datastream)，实际：' + I2.getBuildMode());

// ---- 5. 正常渐进式路径不受影响 ----------------------------------------
global.MP4Box = savedMP4Box;
delete require.cache[require.resolve('../content/muxer.js')];
var M3 = require('../content/muxer.js');
var I3 = M3._internals;

global.MCTS = require('../vendor/mcts.js');
var Hls = require('../content/hls.js');

function readSeg(name) {
  var b = fs.readFileSync(path.join(__dirname, 'fixtures', 'hls', name));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

var realLog = console.log, realWarn = console.warn;
console.log = function () {}; console.warn = function () {};
var t;
try {
  t = Hls._internals.transmuxTs([readSeg('seg-a.ts'), readSeg('seg-b.ts')]);
} finally {
  console.log = realLog; console.warn = realWarn;
}
assert.ok(t && t.video && t.audio, '前提：转封装应产出音视频两轨');

// 用真实样本走一遍 build，确认仍是 progressive（守卫不能误伤正常路径）
M3.merge(t.video, t.audio).then(function (merged) {
  assert.strictEqual(I3.getBuildMode(), 'progressive',
    '有 srcEntry + DataStream 时必须走渐进式，守卫不能误伤，实际：' + I3.getBuildMode());
  assert.ok(merged.buffer.byteLength > 0, '渐进式应产出内容');

  // 顶层必须是 ftyp + moov + mdat，一个 moof 都不许有（项目红线）
  var u8 = new Uint8Array(merged.buffer), dv = new DataView(merged.buffer);
  var types = [], off = 0;
  while (off + 8 <= u8.length) {
    var sz = dv.getUint32(off);
    types.push(String.fromCharCode(u8[off + 4], u8[off + 5], u8[off + 6], u8[off + 7]));
    if (sz < 8) break;
    off += sz;
  }
  assert.deepStrictEqual(types, ['ftyp', 'moov', 'mdat'],
    '渐进式输出必须是 ftyp + moov + mdat，实际：' + types.join(' + '));

  console.log('所有断言通过 ✔');
  console.log('  规模统计准确（样本数 + 字节数，容忍 data 缺失 / null 样本）');
  console.log('  样本数是独立维度：' + I.MAX_FRAGMENTED_SAMPLES + ' 个样本上限，' +
    (I.MAX_FRAGMENTED_BYTES / 1048576) + 'MB 字节上限');
  console.log('  no-datastream 超限现在报错（修复前静默产出几十万个 moof）');
  console.log('  no-srcentry / no-mp4box 给出可读错误（修复前是 TypeError: reading \'boxes\'）');
  console.log('  实测事故规模（27.6 万样本 / 318MB）被拦下；小规模兜底仍可用');
  console.log('  正常渐进式路径不受影响：buildMode = progressive，输出 ' + types.join(' + '));
  process.exit(0);
}).catch(function (e) {
  console.error(e && e.stack || e);
  process.exit(1);
});
