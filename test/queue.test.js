// 下载队列（后台 service worker）的行为。
//
// 背景：用户要求「打开视频 → 点下载 → 关掉页面 → 插件还在后台下」。
// 所以队列状态在后台维护，任务交给 offscreen 文档去跑（内容脚本一关页面就没了）。
//
// 本文件守四件事：
//   1. 入队后立刻返回，任务进入 queued；引擎（offscreen）被拉起，第一个任务开始跑。
//   2. 任务按顺序执行：第一个没 done 之前，第二个一直是 queued。
//   3. 进度/完成/失败会更新队列并广播给弹窗（弹窗据此画进度条）。
//   4. 清理：已完成的可移除，正在跑的不许移除。
//
// Run: node test/queue.test.js
'use strict';

var assert = require('assert');
var H = require('./_harness.js');

var h = H.boot();

function tick() { return new Promise(function (r) { setImmediate(r); }); }

function findSent(pred) {
  return h.sent().filter(pred);
}
function queueUpdate() {
  var list = findSent(function (m) { return m.action === 'queueUpdate'; });
  return list[list.length - 1];
}
function queueList() {
  var r = h.send({ action: 'queueList' });
  return (r && r.queue) || [];
}

(async function () {
// ---------- 1. 入队 → 引擎拉起 → 第一个任务开始跑 ----------
var r1 = h.send({ action: 'queueEnqueue', task: {
  id: 't1', title: '长视频A', kind: 'hls', url: 'https://cdn.example.com/a/index.m3u8',
  base: '长视频A', filename: '', tabId: 7
} });
assert.ok(r1 && r1.ok, '入队应返回 ok');
await tick(); await tick();

var runMsgs = findSent(function (m) { return m.target === 'offscreen' && m.action === 'run'; });
assert.strictEqual(runMsgs.length, 1, '应把第一个任务交给 offscreen 引擎');
assert.strictEqual(runMsgs[0].task.id, 't1', '交给引擎的是刚入队的任务');
assert.ok(h.offscreen(), '应拉起 offscreen 文档');
assert.deepStrictEqual(h.offscreen().reasons, ['BLOBS'], 'offscreen 用 BLOBS 理由（要用 blob URL 下载）');

var q1 = queueList();
assert.strictEqual(q1.length, 1);
assert.strictEqual(q1[0].status, 'running', '第一个任务应立刻进入 running');
assert.strictEqual(q1[0].loaded, 0, '刚开始时已下载字节为 0');
assert.strictEqual(q1[0].speed, 0, '刚开始时速率为 0');

// ---------- 2. 第二个任务排队，不抢跑 ----------
h.send({ action: 'queueEnqueue', task: {
  id: 't2', title: '长视频B', kind: 'raw', url: 'https://cdn.example.com/b.mp4',
  base: '长视频B', filename: '长视频B.mp4', tabId: 7
} });
await tick();
var q2 = queueList();
assert.strictEqual(q2.length, 2);
assert.strictEqual(q2[1].status, 'queued', '第二个任务应排队，不能和第一个并行');
assert.strictEqual(findSent(function (m) { return m.target === 'offscreen' && m.action === 'run'; }).length, 1,
  '第一个没跑完之前不该派发第二个');

// ---------- 3. 进度更新并广播（带大小 / 速率） ----------
h.send({
  action: 'queueProgress', taskId: 't1', percent: 42, label: '下载分片（420/1000）',
  loaded: 10485760, total: 52428800, speed: 2097152
});
var u = queueUpdate();
assert.ok(u && u.queue, '进度变化应广播 queueUpdate');
assert.strictEqual(u.queue[0].percent, 42);
assert.strictEqual(u.queue[0].label, '下载分片（420/1000）');
assert.strictEqual(u.queue[0].loaded, 10485760, '已下载字节应写进队列任务');
assert.strictEqual(u.queue[0].total, 52428800, '总大小应写进队列任务');
assert.strictEqual(u.queue[0].speed, 2097152, '速率应写进队列任务');
// 发起任务的标签页也要收到（页面内浮层显示进度 + 大小 + 速率）
var dl = h.tabSent().filter(function (x) { return x.msg && x.msg.action === 'dlProgress'; });
assert.ok(dl.length > 0, '应把进度推给发起任务的标签页（页内浮层）');
assert.strictEqual(dl[dl.length - 1].tabId, 7, '推给的是发起任务的那个标签页');
assert.strictEqual(dl[dl.length - 1].msg.loaded, 10485760, 'dlProgress 也要带已下载字节');
assert.strictEqual(dl[dl.length - 1].msg.total, 52428800, 'dlProgress 也要带总大小');
assert.strictEqual(dl[dl.length - 1].msg.speed, 2097152, 'dlProgress 也要带速率');

// ---------- 4. 完成 → 下一个自动开始 ----------
h.send({ action: 'queueDone', taskId: 't1', ok: true, filename: '长视频A.mp4', skipped: 0, fileSize: 52428800 });
await tick(); await tick();
var q3 = queueList();
assert.strictEqual(q3[0].status, 'done', '第一个应标记完成');
assert.strictEqual(q3[0].percent, 100);
assert.strictEqual(q3[0].fileSize, 52428800, '完成时应记下成品大小');
assert.strictEqual(q3[0].loaded, 52428800, '完成后已下载字节对齐成品大小');
assert.strictEqual(q3[0].total, 52428800, '完成后总大小对齐成品大小');
assert.strictEqual(q3[0].speed, 0, '完成后速率归零');
assert.strictEqual(q3[1].status, 'running', '第一个完成后第二个应自动开始');
var runMsgs2 = findSent(function (m) { return m.target === 'offscreen' && m.action === 'run'; });
assert.strictEqual(runMsgs2.length, 2, '应派发第二个任务');
assert.strictEqual(runMsgs2[1].task.id, 't2');

// 正在跑的不能被移除
h.send({ action: 'queueRemove', id: 't2' });
assert.strictEqual(queueList().filter(function (t) { return t.id === 't2'; }).length, 1,
  '正在跑的任务不许移除');

// ---------- 5. 失败也推进队列 ----------
h.send({ action: 'queueEnqueue', task: {
  id: 't3', title: '长视频C', kind: 'hls', url: 'https://cdn.example.com/c.m3u8', base: 'C', tabId: 7
} });
h.send({ action: 'queueDone', taskId: 't2', ok: false, error: '分片下载失败：HTTP 403' });
await tick(); await tick();
var q4 = queueList();
assert.strictEqual(q4[1].status, 'failed');
assert.ok(/403/.test(q4[1].error || ''), '失败原因要保留给 UI 展示');
assert.strictEqual(q4[2].status, 'running', '前一个失败后下一个仍应继续');

h.send({ action: 'queueDone', taskId: 't3', ok: true, filename: 'C.mp4' });
await tick(); await tick();

// ---------- 6. 取消排队中的任务 ----------
h.send({ action: 'queueEnqueue', task: {
  id: 't4', title: '长视频D', kind: 'hls', url: 'https://cdn.example.com/d.m3u8', base: 'D', tabId: 7
} });
await tick();
h.send({ action: 'queueEnqueue', task: {
  id: 't5', title: '排队任务E', kind: 'raw', url: 'https://cdn.example.com/e.mp4', base: 'E', tabId: 7
} });
await tick();
assert.strictEqual(queueList().filter(function (t) { return t.id === 't4'; })[0].status, 'running');
assert.strictEqual(queueList().filter(function (t) { return t.id === 't5'; })[0].status, 'queued');

var cancelsBefore = findSent(function (m) { return m.target === 'offscreen' && m.action === 'cancel'; }).length;
h.send({ action: 'queueCancel', id: 't5' });
var qc1 = queueList();
var t5 = qc1.filter(function (t) { return t.id === 't5'; })[0];
assert.strictEqual(t5.status, 'cancelled', '排队中的任务取消后应为 cancelled');
assert.strictEqual(t5.label, '已取消');
assert.strictEqual(findSent(function (m) { return m.target === 'offscreen' && m.action === 'cancel'; }).length, cancelsBefore,
  '排队中的任务还没进引擎，取消不需要通知 offscreen');
assert.strictEqual(qc1.filter(function (t) { return t.id === 't4'; })[0].status, 'running', '取消排队任务不影响正在跑的');

// ---------- 7. 取消正在跑的任务：通知引擎 → queueDone(cancelled) 收尾 ----------
h.send({ action: 'queueCancel', id: 't4' });
var cancelMsgs = findSent(function (m) { return m.target === 'offscreen' && m.action === 'cancel'; });
assert.strictEqual(cancelMsgs.length, cancelsBefore + 1, '应通知 offscreen 取消正在跑的任务');
assert.strictEqual(cancelMsgs[cancelMsgs.length - 1].taskId, 't4');
var t4 = queueList().filter(function (t) { return t.id === 't4'; })[0];
assert.strictEqual(t4.cancelling, true, '取消中应标记 cancelling');
assert.strictEqual(t4.label, '正在取消…');
h.send({ action: 'queueRemove', id: 't4' });
assert.strictEqual(queueList().filter(function (t) { return t.id === 't4'; }).length, 1, '正在取消的任务不许移除');

// 取消中的进度更新不能把「正在取消…」覆盖掉
h.send({ action: 'queueProgress', taskId: 't4', percent: 55, label: '下载分片（550/1000）', loaded: 100, total: 0, speed: 10 });
assert.strictEqual(queueList().filter(function (t) { return t.id === 't4'; })[0].label, '正在取消…',
  '取消中的进度不能覆盖取消文案');

h.send({ action: 'queueDone', taskId: 't4', ok: false, cancelled: true, error: '已取消' });
var t4b = queueList().filter(function (t) { return t.id === 't4'; })[0];
assert.strictEqual(t4b.status, 'cancelled', '取消完成应为 cancelled（不是 failed）');
assert.strictEqual(t4b.label, '已取消');
assert.strictEqual(t4b.speed, 0, '取消后速率归零');
assert.strictEqual(t4b.cancelling, false);
assert.strictEqual(t4b.error, '', '取消不算错误，不留错误文案');

// ---------- 8. 取消后入队下一个任务：迟到的旧回执不能把新任务带乱 ----------
h.send({ action: 'queueEnqueue', task: {
  id: 't6', title: '长视频F', kind: 'hls', url: 'https://cdn.example.com/f.m3u8', base: 'F', tabId: 7
} });
await tick();
assert.strictEqual(queueList().filter(function (t) { return t.id === 't6'; })[0].status, 'running');
var runsBefore = findSent(function (m) { return m.target === 'offscreen' && m.action === 'run'; }).length;
h.send({ action: 'queueDone', taskId: 't4', ok: false, cancelled: true });   // 迟到的旧回执
await tick();
assert.strictEqual(queueList().filter(function (t) { return t.id === 't6'; })[0].status, 'running',
  '迟到的旧回执不能影响新任务');
assert.strictEqual(findSent(function (m) { return m.target === 'offscreen' && m.action === 'run'; }).length, runsBefore,
  '迟到的旧回执不能重复派发任务');

h.send({ action: 'queueCancel', id: 't6' });
h.send({ action: 'queueDone', taskId: 't6', ok: false, cancelled: true });
await tick();
assert.strictEqual(queueList().filter(function (t) { return t.id === 't6'; })[0].status, 'cancelled');

// ---------- 9. 清理已完成：已取消的也在清理范围内 ----------
h.send({ action: 'queueClearDone' });
assert.strictEqual(queueList().length, 0, '清理后 done / failed / cancelled 都应被清掉');

// ---------- 10. v2.15.7：页面内任务（B站/抖音）也进队列展示 ----------
// 执行在内容脚本里，后台只维护条目：弹窗「下载队列」区和页面浮层 HUD 复用同一套展示。
var rp = h.send({ action: 'queueEnqueue', task: {
  id: 'p1', page: true, title: 'B站视频', kind: 'merge', url: 'https://upos.example/x',
  base: 'B站视频', cardKey: 'v:a|a:b', expectedSize: 1000, tabId: 9
} });
assert.ok(rp && rp.ok, '页面内任务入队应返回 ok');
await tick();
var qp = queueList().filter(function (t) { return t.id === 'p1'; })[0];
assert.ok(qp, '队列里应有页面内任务');
assert.strictEqual(qp.status, 'running', '页面内任务入队即 running（执行在内容脚本）');
assert.strictEqual(qp.page, true, '标记 page');
assert.ok(!findSent(function (m) { return m.target === 'offscreen' && m.action === 'run' && m.task && m.task.id === 'p1'; }).length,
  '页面内任务不能交给 offscreen 引擎');

// 进度：内容脚本发 queueProgress → 队列更新并推给页面浮层（HUD 头部）
h.send({ action: 'queueProgress', taskId: 'p1', percent: 42, label: '下载分片 (48/719)',
  loaded: 6000000, total: 12000000, speed: 2300000 });
await tick();
var qp2 = queueList().filter(function (t) { return t.id === 'p1'; })[0];
assert.strictEqual(qp2.percent, 42, '百分比更新');
assert.strictEqual(qp2.label, '下载分片 (48/719)', 'label 原样展示（分片进度）');
assert.strictEqual(qp2.loaded, 6000000, '带已下载字节');
assert.strictEqual(qp2.total, 12000000, '带总大小');
assert.strictEqual(qp2.speed, 2300000, '带速率');
var dlP = h.tabSent().filter(function (x) { return x.tabId === 9 && x.msg && x.msg.action === 'dlProgress'; });
assert.ok(dlP.length >= 1 && dlP[dlP.length - 1].msg.percent === 42, '进度要推给发起页面（HUD 头部）');

// 取消：通知内容脚本 cancelJob，并标「正在取消…」
h.send({ action: 'queueCancel', id: 'p1' });
var qp3 = queueList().filter(function (t) { return t.id === 'p1'; })[0];
assert.strictEqual(qp3.cancelling, true, '取消后标正在取消');
var cj = h.tabSent().filter(function (x) { return x.tabId === 9 && x.msg && x.msg.action === 'cancelJob'; });
assert.ok(cj.length >= 1 && cj[cj.length - 1].msg.jobId === 'p1', '应通知内容脚本取消该任务');
h.send({ action: 'queueDone', taskId: 'p1', ok: false, cancelled: true });
await tick();
var qp4 = queueList().filter(function (t) { return t.id === 'p1'; })[0];
assert.strictEqual(qp4.status, 'cancelled', '页面内任务取消 → cancelled');
assert.strictEqual(qp4.cancelling, false, '取消标记清掉');

// 完成：队列显示完成 + 成品大小；卡片状态由 pageSaveDone 管，这里不覆盖
var KEYP = 'v:https://x/p-video.m4s|a:https://x/p-audio.m4s';
h.send({ action: 'queueEnqueue', task: {
  id: 'p2', page: true, title: 'B站视频2', kind: 'merge', base: 'B站视频2', cardKey: KEYP, tabId: 9
} });
await tick();
h.send({ action: 'queueProgress', taskId: 'p2', percent: 90, label: '正在合并音视频…', loaded: 1000, total: 1000, speed: 0 });
h.send({ action: 'queueDone', taskId: 'p2', ok: true, filename: 'B站视频2.mp4', fileSize: 2000000 });
await tick();
var qp5 = queueList().filter(function (t) { return t.id === 'p2'; })[0];
assert.strictEqual(qp5.status, 'done', '页面内任务完成 → done');
assert.strictEqual(qp5.percent, 100, '完成后 100%');
assert.strictEqual(qp5.fileSize, 2000000, '记录成品大小');
assert.strictEqual(h.mediaResponse(9).cardStates[KEYP], undefined,
  '页面内任务的卡片状态由 pageSaveDone 管，队列完成不覆盖（避免把待另存改成已下载）');
h.send({ action: 'queueClearDone' });
assert.strictEqual(queueList().length, 0, '清理已完成：页面内任务也清掉');

console.log('所有断言通过 ✔');
console.log('  入队即拉起 offscreen 引擎（BLOBS 理由），第一个任务立刻 running');
console.log('  第二个任务排队，不抢跑；第一个完成/失败后自动派发下一个');
console.log('  进度会广播给弹窗，并推给发起任务的标签页（页内浮层）');
console.log('  进度带已下载字节 / 总大小 / 速率，完成后对齐成品大小');
console.log('  取消：排队的直接标已取消；在跑的通知引擎并在回执后收尾（cancelled，不是 failed）');
console.log('  取消后迟到的旧回执不会带乱下一个任务；清理已完成包含已取消');
console.log('  正在跑的任务不许移除；清理已完成只清 done/failed/cancelled');
console.log('  页面内任务（B站/抖音）也进队列：进度/大小/速率/取消/完成走同一套，且不占 offscreen 执行位');
process.exit(0);
})().catch(function (e) { console.error(e); process.exit(1); });
