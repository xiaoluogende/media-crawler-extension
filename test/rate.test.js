// 下载速率计（offscreen 引擎里的 createRateMeter）与 HUD 数值口径。
//
// 背景：页面内下载面板要显示「已下载 / 总大小 · 速率 · 剩余时间」。
// 速率如果直接用「这次字节 - 上次字节」会随回调间隔乱跳，所以用滑动窗口。
//
// 本文件守四件事：
//   1. 首次只有 0 字节 → 速率 0，不会出现 NaN / Infinity
//   2. 1 秒涨 1MB → 报 1MB/s；再 1 秒涨 2MB → 按窗口平均报 1.5MB/s
//   3. 字节数只增不减（缺片重试 / 回调乱序不会让速率变负）
//   4. 超过 1.5 秒没有新字节（进入封装阶段）→ 速率回落到 0
//
// Run: node test/rate.test.js
'use strict';

var assert = require('assert');
var O = require('../offscreen/offscreen.js');

var now = 10000;
var meter = O.createRateMeter(function () { return now; });

// ---------- 1. 起步 ----------
assert.strictEqual(meter.update(0), 0, '只有 0 字节时速率应为 0');
assert.strictEqual(meter.value(), 0);

// ---------- 2. 滑动窗口平均 ----------
now += 1000;
assert.strictEqual(meter.update(1048576), 1048576, '1 秒下 1MB 应报 1MB/s');
now += 1000;
assert.strictEqual(meter.update(3145728), 1572864, '2 秒共 3MB → 窗口平均 1.5MB/s');

// ---------- 3. 只增不减 ----------
now += 500;
var back = meter.update(2097152);
assert.ok(isFinite(back) && back > 0, '字节数倒退时按上一次的值算，速率不能变负');
assert.ok(meter.value() >= 0, '速率不能为负');

// ---------- 4. 没有新字节 → 衰减到 0 ----------
now += 2000;
assert.strictEqual(meter.value(), 0, '超过 1.5 秒没有新字节（封装 / 保存阶段）速率应为 0');
now += 100;
assert.strictEqual(meter.update(3145728), 0, '恢复上报但字节没变，速率仍是 0');
now += 1000;
assert.strictEqual(meter.update(4194304), 1048576, '字节重新增长后速率恢复');

// ---------- 5. extOf 仍然可用 ----------
assert.strictEqual(O.extOf('https://cdn.example.com/a/b.mp4?token=1', 'bin'), 'mp4');
assert.strictEqual(O.extOf('https://cdn.example.com/stream', 'mp4'), 'mp4');

console.log('所有断言通过 ✔');
console.log('  速率计：滑动窗口平均、只增不减、无新字节 1.5 秒后归零');
console.log('  字节 0 / 倒退 / 停顿都不会出现 NaN、负数或假速度');
process.exit(0);
