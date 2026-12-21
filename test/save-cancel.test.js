// 保存位置被取消（「另存为」对话框点取消）时的行为。
//
// 背景：用户在 Chrome 里开了「下载前询问每个文件的保存位置」。扩展把文件交给
// chrome.downloads 后，用户在弹出的保存对话框里点了取消。期望：
//   1. 下载好的成品**不能删**（否则大视频白下几十分钟）—— 任务转「待保存」(unsaved)
//   2. 点「保存」只重走保存（offscreen action:'save'），不重新下载
//   3. 再次取消 → 回到「待保存」；保存成功 → done，文件大小对齐
//   4. 待保存任务被「移除 / 清理已完成」时才通知 offscreen 删掉 OPFS 临时文件
//
// Run: node test/save-cancel.test.js
'use strict';

var assert = require('assert');
var H = require('./_harness.js');
var O = require('../offscreen/offscreen.js');

// ---------- 0. 取消保存对话框的识别 ----------
assert.strictEqual(O.isUserCancelError('User cancelled'), true, '"User cancelled" 应识别为取消');
assert.strictEqual(O.isUserCancelError('Download canceled'), true, '"Download canceled" 应识别为取消');
assert.strictEqual(O.isUserCancelError('USER_CANCELED'), true, 'interrupted.error = USER_CANCELED 应识别为取消');
assert.strictEqual(O.isUserCancelError('HTTP 403'), false, '普通错误不能当成取消');
assert.strictEqual(O.isUserCancelError(''), false);
assert.strictEqual(O.isUserCancelError(undefined), false);

// ---------- 0b. 保存子文件夹（只能是默认下载目录下的相对路径）----------
assert.strictEqual(O.normalizeSubdir('buffer'), 'buffer');
assert.strictEqual(O.normalizeSubdir('videos/buffer'), 'videos/buffer');
assert.strictEqual(O.normalizeSubdir('videos\\buffer\\'), 'videos/buffer');
assert.strictEqual(O.normalizeSubdir('F:\\buffer'), '', '盘符绝对路径必须被忽略（chrome.downloads 不接受）');
assert.strictEqual(O.normalizeSubdir('/abs/path'), '', '/ 开头的绝对路径必须被忽略');
assert.strictEqual(O.normalizeSubdir('a/../b'), 'a/b', '.. 被丢掉，不能往上跳');
assert.strictEqual(O.applySubdir('movie.mp4', 'buffer'), 'buffer/movie.mp4');
assert.strictEqual(O.applySubdir('movie.mp4', ''), 'movie.mp4');
assert.strictEqual(O.applySubdir('dir/movie.mp4', 'buffer'), 'buffer/movie.mp4');
assert.strictEqual(O.applySubdir('movie.mp4', 'F:\\buffer'), 'movie.mp4', '绝对路径忽略，不拼进去');

var h = H.boot();

function tick() { return new Promise(function (r) { setImmediate(r); }); }
function sent(pred) { return h.sent().filter(pred); }
function offscreen(action) {
  return sent(function (m) { return m.target === 'offscreen' && m.action === action; });
}
function q(id) {
  var list = h.send({ action: 'queueList' }).queue || [];
  for (var i = 0; i < list.length; i++) { if (list[i].id === id) return list[i]; }
  return undefined;
}

(async function () {
// ---------- 1. 下载完成、保存位置被取消 → unsaved，内容保留 ----------
h.send({ action: 'queueEnqueue', task: {
  id: 's1', title: '长视频S1', kind: 'hls', url: 'https://cdn.example.com/s1.m3u8', base: 'S1', tabId: 7
} });
await tick(); await tick();
assert.strictEqual(q('s1').status, 'running');

h.send({
  action: 'queueDone', taskId: 's1', ok: false, saveCancelled: true,
  fileSize: 12345678, filename: 'S1.mp4', buildMode: 'progressive'
});
var t = q('s1');
assert.strictEqual(t.status, 'unsaved', '取消保存位置应标成 unsaved（不是 failed / cancelled）');
assert.strictEqual(t.label, '已取消保存');
assert.strictEqual(t.percent, 100, '下载本身已完成，进度应是 100%');
assert.strictEqual(t.fileSize, 12345678, '成品大小要记下来');
assert.strictEqual(t.loaded, 12345678);
assert.strictEqual(t.total, 12345678);
assert.strictEqual(t.error, '', '取消保存不是错误，不留错误文案');
assert.strictEqual(t.buildMode, 'progressive');
assert.strictEqual(offscreen('discard').length, 0, '内容还在，不能发 discard 删临时文件');

// ---------- 2. 重新保存：只走保存，不重新下载 ----------
var runsBefore = offscreen('run').length;
var r = h.send({ action: 'queueResave', id: 's1' });
assert.ok(r && r.ok, '待保存任务可以重新保存');
await tick(); await tick();
var saves = offscreen('save');
assert.strictEqual(saves.length, 1, '应发 offscreen action:save');
assert.strictEqual(saves[0].task.id, 's1');
assert.strictEqual(offscreen('run').length, runsBefore, '重新保存不能重新下载');
assert.strictEqual(q('s1').status, 'running', '重新保存期间任务是 running（占住队列）');
assert.strictEqual(q('s1').percent, 100);
assert.strictEqual(q('s1').label, '等待选择保存位置…');

// ---------- 3. 再次取消保存 → 回到 unsaved ----------
h.send({ action: 'queueDone', taskId: 's1', ok: false, saveCancelled: true, fileSize: 12345678 });
assert.strictEqual(q('s1').status, 'unsaved', '再次取消仍回到待保存');
assert.strictEqual(q('s1').resave, false, 'resave 标记要清掉');
assert.strictEqual(offscreen('discard').length, 0, '仍然不能删内容');

// ---------- 4. 重新保存成功 → done ----------
h.send({ action: 'queueResave', id: 's1' });
await tick(); await tick();
h.send({
  action: 'queueDone', taskId: 's1', ok: true, filename: 'S1.mp4',
  fileSize: 12345678, via: 'downloads', buildMode: 'progressive'
});
var done = q('s1');
assert.strictEqual(done.status, 'done');
assert.strictEqual(done.fileSize, 12345678);
assert.strictEqual(done.via, 'downloads');
assert.strictEqual(done.resave, false);

// ---------- 5. 移除待保存任务 → 通知 offscreen 删 OPFS 成品 ----------
h.send({ action: 'queueEnqueue', task: {
  id: 's2', title: '长视频S2', kind: 'hls', url: 'https://cdn.example.com/s2.m3u8', base: 'S2', tabId: 7
} });
await tick(); await tick();
h.send({ action: 'queueDone', taskId: 's2', ok: false, saveCancelled: true, fileSize: 555 });
assert.strictEqual(q('s2').status, 'unsaved');
var discardBefore = offscreen('discard').length;
h.send({ action: 'queueRemove', id: 's2' });
var discards = offscreen('discard');
assert.strictEqual(discards.length, discardBefore + 1, '移除待保存任务应通知 offscreen 删临时文件');
assert.strictEqual(discards[discards.length - 1].taskId, 's2');
assert.strictEqual(q('s2'), undefined, '任务应从队列移除');

// ---------- 6. 清理已完成也会清掉待保存任务并删临时文件 ----------
h.send({ action: 'queueEnqueue', task: {
  id: 's3', title: 'S3', kind: 'raw', url: 'https://cdn.example.com/s3.mp4', base: 'S3', tabId: 7
} });
await tick(); await tick();
h.send({ action: 'queueDone', taskId: 's3', ok: false, saveCancelled: true, fileSize: 777 });
var dBefore = offscreen('discard').length;
h.send({ action: 'queueClearDone' });
assert.strictEqual(offscreen('discard').length, dBefore + 1, '清理待保存任务也要删临时文件');
assert.strictEqual(h.send({ action: 'queueList' }).queue.length, 0);

// ---------- 7. 非待保存状态不能重新保存 ----------
var bad = h.send({ action: 'queueResave', id: 's1' });
assert.strictEqual(bad.ok, false, '已完成的任务不能再「重新保存」');

console.log('所有断言通过 ✔');
console.log('  保存位置点取消 → 任务转「待保存」，下载内容保留（不发 discard）');
console.log('  重新保存只走 offscreen save，不重新下载；再次取消仍保留内容');
console.log('  移除 / 清理待保存任务时才删 OPFS 临时文件');
process.exit(0);
})().catch(function (e) { console.error(e); process.exit(1); });
