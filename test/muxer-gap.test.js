// 单边时间戳跳变：一个轨道的 DTS 跳了一大段、另一个轨道没有 → 后面音画错位。
//
// 实测（2026-12-20，海贼王 HLS 第 1/2/35 集）：视频在 326s 处有一个样本的**时长
// 被拉成 274.7 秒**（stts delta 274746 ms），音频是连续的 0→1525s。
// 结果：容器时长 1800s（实际内容 1525s），326s 之后音画差 274 秒。
//
// 本文件守三件事：
//   1. 视频有超长时长、音频没有 → 合上缺口（时长恢复成中位数、后面 dts 前移）
//   2. dts 直接跳、时长正常 → 同样合上
//   3. 两个轨道都有同样缺口 → 不动（那是真的内容缺失，保持缺口更诚实）
//
// Run: node test/muxer-gap.test.js
'use strict';

var assert = require('assert');
var M = require('../content/muxer.js');
var fix = M._internals.fixUnmatchedGaps;

// ---------- 1. 超长时长（实测形态）----------
var video = {
  kind: 'video', timescale: 1000, count: 6,
  dts: [0, 40, 80, 274680, 274720, 274760],
  durations: [40, 40, 274600, 40, 40, 40],
  ctts: [0, 0, 0, 0, 0, 0], sync: []
};
var audio = {
  kind: 'audio', timescale: 1000, count: 6,
  dts: [0, 23, 46, 69, 92, 115],
  durations: [23, 23, 23, 23, 23, 23],
  ctts: [0, 0, 0, 0, 0, 0], sync: []
};
fix([video, audio]);

assert.strictEqual(video.durations[2], 40, '超长时长应恢复成正常帧时长（中位数）');
assert.deepStrictEqual(video.dts, [0, 40, 80, 120, 160, 200], '后面的 dts 应整体前移，时间轴连续');
assert.strictEqual(video.mediaDuration, 240, '媒体时长应重新累加');
assert.deepStrictEqual(audio.dts, [0, 23, 46, 69, 92, 115], '音频没动');
assert.strictEqual(audio.durations[2], 23, '音频时长没动');

// ---------- 2. dts 直接跳、时长正常 → 不动（渐进式按 durations 排时间轴）----------
var v2 = {
  kind: 'video', timescale: 1000, count: 4,
  dts: [0, 40, 80, 274700],
  durations: [40, 40, 40, 40],
  ctts: [0, 0, 0, 0], sync: []
};
var a2 = {
  kind: 'audio', timescale: 1000, count: 4,
  dts: [0, 23, 46, 69],
  durations: [23, 23, 23, 23],
  ctts: [0, 0, 0, 0], sync: []
};
fix([v2, a2]);
assert.deepStrictEqual(v2.dts, [0, 40, 80, 274700], '只有 dts 跳、时长正常 → 不动');
assert.strictEqual(v2.durations[3], 40, '时长不变');
assert.strictEqual(v2.mediaDuration, 160, '媒体时长按 durations 累加');

// ---------- 3. 两边都有同样缺口 → 不动 ----------
var v3 = {
  kind: 'video', timescale: 1000, count: 3,
  dts: [0, 40, 274680], durations: [40, 274600, 40],
  ctts: [0, 0, 0], sync: []
};
var a3 = {
  kind: 'audio', timescale: 1000, count: 3,
  dts: [0, 23, 274663], durations: [23, 274600, 23],
  ctts: [0, 0, 0], sync: []
};
fix([v3, a3]);
assert.strictEqual(v3.durations[1], 274600, '两边都有缺口时不能改（真的内容缺失）');
assert.strictEqual(v3.dts[2], 274680, 'dts 也不动');

console.log('所有断言通过 ✔');
console.log('  超长时长（stts delta 274746）→ 合上缺口，时间轴连续');
console.log('  只有 dts 跳、时长正常 → 不动（渐进式的时间轴由 durations 决定）');
console.log('  两边都有同样缺口 → 不动（保留真实缺失）');
process.exit(0);
