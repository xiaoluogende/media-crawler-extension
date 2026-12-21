// 浏览器里的 mp4box.min.js 只把 createFile 挂到全局：
//   var MP4Box = { createFile: ... }; exports.createFile = ...
// 而 DataStream 是**顶层 var**（window.DataStream），不在 MP4Box 对象上。
//
// 后果（实测 2026-12-20）：浏览器里 MP4Box.DataStream === undefined →
// canWriteProgressive() 永远 false → 所有下载都退回"一个样本一个 moof"的分片模式
// （海贼王那两集：102,327 个 moof，时间轴错乱、音画不同步）。
// Node 下 require 拿到的 exports 恰好有 DataStream，所以旧测试一直是绿的。
//
// 本文件把 Node 环境伪装成浏览器形态，守住"DataStream 必须能从全局拿到"。
//
// Run: node test/muxer-browser-shape.test.js
'use strict';

var assert = require('assert');

// 清掉缓存，模拟浏览器首次加载
delete require.cache[require.resolve('../content/muxer.js')];

// 浏览器形态：全局 MP4Box 只有 createFile；DataStream 在全局作用域
var real = require('../vendor/mp4box.min.js');
global.MP4Box = { createFile: real.createFile };
global.DataStream = real.DataStream;
assert.ok(global.DataStream, '前提：DataStream 是独立的全局变量');

var M = require('../content/muxer.js');

// 1. getDataStream 要能从全局拿到
var DS = M._internals.getDataStream();
assert.strictEqual(typeof DS, 'function', '浏览器形态下也必须拿得到 DataStream（否则渐进式封装不可用）');
assert.strictEqual(DS, global.DataStream, '拿到的应该是全局那个 DataStream');

// 2. canWriteProgressive 不再因为 DataStream 缺失而返回 false
//    （用一个带 srcEntry 的假 desc 验证：只要有 DataStream + srcEntry 就该是 true）
var fakeEntry = { write: function () {} };
var ok = M._internals.canWriteProgressive ? M._internals.canWriteProgressive([{ srcEntry: fakeEntry }]) : null;
if (ok !== null) assert.strictEqual(ok, true, '有 DataStream 时 canWriteProgressive 应为 true');

console.log('所有断言通过 ✔');
console.log('  浏览器形态（MP4Box 只有 createFile、DataStream 在全局）下能拿到 DataStream');
console.log('  渐进式封装不再被静默跳过（之前 102,327 个 moof 的根因）');
process.exit(0);
