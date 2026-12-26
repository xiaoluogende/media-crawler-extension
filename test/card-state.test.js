// 节目卡片状态：已下载 → 金边；保存位置被取消 → 金边 + 「另存」（不用重新下载）。
//
// 两条来源：
//   1. 队列任务（通用 HLS / 单文件）：task.cardKey 对应节目卡片；done → 已下载，
//      saveCancelled → 待另存；重新保存成功 → 已下载；移除待另存任务 → 状态清掉
//   2. 页面内任务（B站 / 抖音）：内容脚本用 <a download> 保存，后台靠
//      chrome.downloads 的 onCreated / onChanged 观察结果；1.5 秒内没创建下载
//      视为另存为窗口被取消
//
// Run: node test/card-state.test.js
'use strict';

var assert = require('assert');
// offscreen.js 必须在 boot() 之前 require：它会在有 chrome.runtime 时注册 onMessage 监听，
// 而测试桩的 addListener 只保留最后一个监听器（那是 background.js 的）。
var O = require('../offscreen/offscreen.js');
var H = require('./_harness.js');

var h = H.boot();

function tick() { return new Promise(function (r) { setImmediate(r); }); }
function sent(pred) { return h.sent().filter(pred); }
function offscreen(action) {
  return sent(function (m) { return m.target === 'offscreen' && m.action === action; });
}
function cardState(tabId, key) {
  var resp = h.mediaResponse(tabId);
  return (resp && resp.cardStates && resp.cardStates[key]) || null;
}
function tabMsg(tabId, action) {
  return h.tabSent().filter(function (x) { return x.tabId === tabId && x.msg && x.msg.action === action; });
}

(async function () {
// ---------- 1. 队列任务完成 → 卡片金边（done） ----------
var KEY1 = 'url:https://cdn.example.com/v1/index.m3u8';
h.send({ action: 'queueEnqueue', task: {
  id: 'c1', title: '视频C1', kind: 'hls', url: 'https://cdn.example.com/v1/index.m3u8',
  base: 'C1', cardKey: KEY1, tabId: 7
} });
await tick(); await tick();
assert.strictEqual(cardState(7, KEY1), null, '下载中不应标成已下载');
h.send({ action: 'queueDone', taskId: 'c1', ok: true, filename: 'C1.mp4', fileSize: 1000 });
var st1 = cardState(7, KEY1);
assert.ok(st1 && st1.status === 'done', '队列任务完成后卡片应标成已下载');
assert.strictEqual(st1.source, 'queue');
assert.strictEqual(st1.taskId, 'c1');

// ---------- 2. 队列任务：保存位置被取消 → 待另存 ----------
var KEY2 = 'v:https://x/v2.m4s|a:https://x/a2.m4s';
h.send({ action: 'queueEnqueue', task: {
  id: 'c2', title: '视频C2', kind: 'hls', url: 'https://cdn.example.com/v2/index.m3u8',
  base: 'C2', cardKey: KEY2, tabId: 7
} });
await tick(); await tick();
h.send({ action: 'queueDone', taskId: 'c2', ok: false, saveCancelled: true, fileSize: 2000, filename: 'C2.mp4' });
var st2 = cardState(7, KEY2);
assert.ok(st2 && st2.status === 'unsaved', '取消保存后卡片应是「待另存」');
assert.strictEqual(st2.source, 'queue');
assert.strictEqual(st2.taskId, 'c2');

// 重新保存成功 → 变回已下载
h.send({ action: 'queueResave', id: 'c2' });
await tick(); await tick();
h.send({ action: 'queueDone', taskId: 'c2', ok: true, filename: 'C2.mp4', fileSize: 2000 });
assert.strictEqual(cardState(7, KEY2).status, 'done', '另存成功后卡片应变成已下载');

// ---------- 3. 移除「待另存」的队列任务 → 卡片状态清掉 ----------
h.send({ action: 'queueEnqueue', task: {
  id: 'c3', title: '视频C3', kind: 'hls', url: 'https://cdn.example.com/v3/index.m3u8',
  base: 'C3', cardKey: 'url:https://cdn.example.com/v3/index.m3u8', tabId: 7
} });
await tick(); await tick();
h.send({ action: 'queueDone', taskId: 'c3', ok: false, saveCancelled: true, fileSize: 3000 });
assert.ok(cardState(7, 'url:https://cdn.example.com/v3/index.m3u8'), '待另存状态应在');
h.send({ action: 'queueRemove', id: 'c3' });
assert.strictEqual(cardState(7, 'url:https://cdn.example.com/v3/index.m3u8'), null,
  '移除待另存任务后卡片上的另存选项应消失');

// ---------- 4. 页面内任务（B站/抖音）：下载完成 → 已下载 ----------
var KEY4 = 'v:https://x/bv-video.m4s|a:https://x/bv-audio.m4s';
h.send({ action: 'saveWatch', key: KEY4, filename: 'B站视频.mp4' }, 8);
h.downloadsCreated({ id: 101, url: 'blob:https://www.bilibili.com/abc', filename: 'C:\\Users\\x\\Downloads\\B站视频.mp4', state: 'in_progress' });
assert.strictEqual(cardState(8, KEY4), null, '下载还没完成时先不标');
h.downloadsChanged({ id: 101, state: { current: 'complete' } });
var st4 = cardState(8, KEY4);
assert.ok(st4 && st4.status === 'done', '页面内任务下载完成 → 卡片已下载');
assert.strictEqual(st4.source, 'page');
var results4 = tabMsg(8, 'saveWatchResult');
assert.ok(results4.length >= 1 && results4[results4.length - 1].msg.ok === true,
  '完成时应通知内容脚本释放 buffer');

// ---------- 5. 页面内任务：另存为窗口被取消（interrupted USER_CANCELED）→ 待另存 ----------
var KEY5 = 'v:https://x/bv2-video.m4s|a:https://x/bv2-audio.m4s';
h.send({ action: 'saveWatch', key: KEY5, filename: 'B站视频2.mp4' }, 8);
h.downloadsCreated({ id: 102, url: 'blob:https://www.bilibili.com/def', filename: 'C:\\Users\\x\\Downloads\\B站视频2.mp4', state: 'in_progress' });
h.downloadsChanged({ id: 102, state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } });
var st5 = cardState(8, KEY5);
assert.ok(st5 && st5.status === 'unsaved', '用户取消另存为 → 卡片待另存');
var results5 = tabMsg(8, 'saveWatchResult');
var last5 = results5[results5.length - 1].msg;
assert.strictEqual(last5.ok, false);
assert.strictEqual(last5.cancelled, true);

// ---------- 6. 扩展自己的保存（offscreen）不能被误配给页面任务 ----------
var KEY6 = 'v:https://x/bv3-video.m4s|a:https://x/bv3-audio.m4s';
h.send({ action: 'saveWatch', key: KEY6, filename: '页面任务.mp4' }, 8);
h.send({ action: 'internalSaveBegin', filename: '队列任务.mp4' });
h.downloadsCreated({ id: 201, url: 'blob:chrome-extension://abc/1', filename: 'C:\\Users\\x\\Downloads\\队列任务.mp4', state: 'in_progress' });
h.downloadsChanged({ id: 201, state: { current: 'complete' } });
assert.strictEqual(cardState(8, KEY6), null, '扩展自己的保存不能把页面任务标成已下载');
h.send({ action: 'internalSaveEnd', filename: '队列任务.mp4' });
// 真正的页面任务下载随后到达 → 正常绑定
h.downloadsCreated({ id: 202, url: 'blob:https://www.bilibili.com/ghi', filename: 'C:\\Users\\x\\Downloads\\页面任务.mp4', state: 'in_progress' });
h.downloadsChanged({ id: 202, state: { current: 'complete' } });
assert.strictEqual(cardState(8, KEY6).status, 'done', '页面任务自己的下载完成后仍应标已下载');

// ---------- 7. 另存为窗口取消、Chrome 连下载条目都没创建 → 1.5 秒后按待另存处理 ----------
var KEY7 = 'v:https://x/bv4-video.m4s|a:https://x/bv4-audio.m4s';
h.send({ action: 'saveWatch', key: KEY7, filename: 'B站视频3.mp4' }, 8);
assert.strictEqual(cardState(8, KEY7), null, '刚开始还在等下载创建');
await new Promise(function (r) { setTimeout(r, 1700); });
var st7 = cardState(8, KEY7);
assert.ok(st7 && st7.status === 'unsaved', '1.5 秒内没有创建下载 → 视为取消保存，卡片待另存');
var results7 = tabMsg(8, 'saveWatchResult');
assert.strictEqual(results7[results7.length - 1].msg.cancelled, true);

// 超时之后下载其实完成了（用户在窗口里犹豫了一会儿才点保存）→ 升级成已下载
h.downloadsCreated({ id: 301, url: 'blob:https://www.bilibili.com/jkl', filename: 'C:\\Users\\x\\Downloads\\B站视频3.mp4', state: 'in_progress' });
h.downloadsChanged({ id: 301, state: { current: 'complete' } });
assert.strictEqual(cardState(8, KEY7).status, 'done', '迟到的完成应把待另存升级成已下载');

// ---------- 8. v2.15.6：页面内任务成品走扩展保存（分块 → offscreen → 后台下载） ----------
// B站页面内合并的成品以前在页面里 <a download>，大文件（100MB+）弹另存为会把 Chrome
// 卡死。现在内容脚本分块发给后台 → offscreen 写 OPFS → 后台 chrome.downloads 保存。
var KEY8 = 'v:https://x/bv-video.m4s|a:https://x/bv-audio.m4s';
var r8 = await h.sendAsync({ action: 'pageSaveBegin', saveId: 'ps-1', filename: 'B站视频.mp4', key: KEY8, size: 1234 }, 9);
await tick();
assert.ok(r8 && r8.ok, 'pageSaveBegin 应确认 ok');
var beginMsg = offscreen('saveBegin').pop();
assert.ok(beginMsg && beginMsg.saveId === 'ps-1' && beginMsg.filename === 'B站视频.mp4',
  '应转发 saveBegin 给 offscreen（带 saveId 与文件名）');
var rc = await h.sendAsync({ action: 'pageSaveChunk', saveId: 'ps-1', data: 'AAAA' }, 9);
await tick();
assert.ok(rc && rc.ok, 'pageSaveChunk 应确认 ok');
var chunkMsg = offscreen('saveChunk').pop();
assert.ok(chunkMsg && chunkMsg.saveId === 'ps-1' && chunkMsg.data === 'AAAA', '应转发 saveChunk 给 offscreen');
var re = await h.sendAsync({ action: 'pageSaveEnd', saveId: 'ps-1' }, 9);
await tick();
assert.ok(re && re.ok, 'pageSaveEnd 应确认 ok');
assert.ok(offscreen('saveEnd').some(function (m) { return m.saveId === 'ps-1'; }), '应转发 saveEnd 给 offscreen');
assert.strictEqual(cardState(9, KEY8), null, '保存还没结束不标卡片状态');
// offscreen 保存完成 → 卡片已下载 + 通知内容脚本
h.send({ action: 'pageSaveDone', saveId: 'ps-1', ok: true }, -1);
var st8 = cardState(9, KEY8);
assert.ok(st8 && st8.status === 'done' && st8.source === 'page', '保存成功 → 卡片标已下载');
var pd8 = tabMsg(9, 'pageSaveDone');
assert.ok(pd8.length >= 1 && pd8[pd8.length - 1].msg.ok === true, '应通知内容脚本保存完成（释放 pending）');
var sw8 = tabMsg(9, 'saveWatchResult');
assert.ok(sw8.length >= 1 && sw8[sw8.length - 1].msg.ok === true, '应通知内容脚本释放 keptSaves');

// 用户取消另存为 → 卡片待另存
var KEY9 = 'v:https://x/bv-video2.m4s|a:https://x/bv-audio2.m4s';
await h.sendAsync({ action: 'pageSaveBegin', saveId: 'ps-2', filename: 'B站视频2.mp4', key: KEY9, size: 10 }, 9);
await tick();
h.send({ action: 'pageSaveEnd', saveId: 'ps-2' }, 9);
await tick();
h.send({ action: 'pageSaveDone', saveId: 'ps-2', ok: false, cancelled: true }, -1);
var st9 = cardState(9, KEY9);
assert.ok(st9 && st9.status === 'unsaved', '取消另存为 → 卡片待另存');
var pd9 = tabMsg(9, 'pageSaveDone');
assert.ok(pd9[pd9.length - 1].msg.cancelled === true, '取消要通知内容脚本');

// 失败 → 卡片待另存 + 通知内容脚本错误原因
var KEY10 = 'v:https://x/bv-video3.m4s|a:https://x/bv-audio3.m4s';
await h.sendAsync({ action: 'pageSaveBegin', saveId: 'ps-3', filename: 'B站视频3.mp4', key: KEY10, size: 10 }, 9);
await tick();
h.send({ action: 'pageSaveEnd', saveId: 'ps-3' }, 9);
await tick();
h.send({ action: 'pageSaveDone', saveId: 'ps-3', ok: false, error: '保存失败：磁盘已满' }, -1);
assert.strictEqual(cardState(9, KEY10).status, 'unsaved', '保存失败 → 待另存');
var pd10 = tabMsg(9, 'pageSaveDone');
assert.strictEqual(pd10[pd10.length - 1].msg.error, '保存失败：磁盘已满', '失败原因要回给内容脚本');

// 9. offscreen 的 base64 解码（分块传输用）
var dec = O.b64ToBytes('AAECAwQ=');
assert.deepStrictEqual(Array.prototype.slice.call(dec), [0, 1, 2, 3, 4], 'b64ToBytes 要正确解码分块数据');
assert.strictEqual(O.b64ToBytes('').length, 0, '空块解码为空');

// ---------- 10. v2.16.1：扩展保存固定不弹另存为（saveAs:false） ----------
// Chrome 在保存扩展生成的 blob 文件时，另存为窗口会「未响应」卡死（HLS/B站/抖音批量都复现），
// 所以保存统一改为直接落到默认下载目录。
var saveResp = await h.sendAsync({ action: 'queueSave', url: 'blob:chrome-extension://abc/1', filename: '批量视频.mp4' }, -1);
assert.ok(saveResp && saveResp.ok, 'queueSave 应保存成功');
var dlCalls = h.downloadsCalls();
assert.ok(dlCalls.length >= 1, '应调用 chrome.downloads.download');
assert.strictEqual(dlCalls[dlCalls.length - 1].saveAs, false,
  '保存扩展生成的文件时不能弹另存为（saveAs 必须为 false，否则 Chrome 卡死）');

// ---------- 11. v2.16.2：用户选定文件夹直接写入（File System Access，不弹另存为） ----------
// 参考阿抖：popup 选一次目录，offscreen 用句柄直接写文件，绕过 Chrome 的另存为窗口
// （切换盘符 / 展开文件夹会卡死）。
var written = { name: '', size: 0 };
global.McDirStore = {
  get: function () {
    return Promise.resolve({
      name: 'F盘目录',
      queryPermission: function () { return Promise.resolve('granted'); },
      getFileHandle: function (name, opts) {
        written.name = name;
        return Promise.resolve({
          createWritable: function () {
            return Promise.resolve({
              write: function (f) { written.size = f.size; return Promise.resolve(); },
              close: function () { return Promise.resolve(); }
            });
          }
        });
      }
    });
  }
};
var picked = await O.saveToPickedDir(new Blob([new Uint8Array(10)]), '批量视频.mp4');
assert.strictEqual(picked.ok, true, '选定文件夹应直接写入成功');
assert.strictEqual(picked.via, 'picked-dir', '保存方式标 picked-dir');
assert.strictEqual(written.name, '批量视频.mp4', '文件名传给目录');
assert.strictEqual(written.size, 10, '字节写进文件');

// 权限失效（浏览器重启后降回 prompt）→ 明确返回 needPermission，让调用方回退默认下载目录
global.McDirStore = {
  get: function () {
    return Promise.resolve({
      name: 'F盘目录',
      queryPermission: function () { return Promise.resolve('prompt'); },
      getFileHandle: function () { throw new Error('不应调用 getFileHandle'); }
    });
  }
};
var noPerm = await O.saveToPickedDir(new Blob([new Uint8Array(1)]), 'x.mp4');
assert.strictEqual(noPerm.ok, false, '权限失效不能假装写入成功');
assert.strictEqual(noPerm.needPermission, true, '告知调用方回退默认下载目录');

// 没选过目录 → noDir，回退默认下载目录
delete global.McDirStore;
var noDir = await O.saveToPickedDir(new Blob([new Uint8Array(1)]), 'y.mp4');
assert.strictEqual(noDir.ok, false);
assert.strictEqual(noDir.noDir, true, '没选目录时回退默认下载目录');

console.log('所有断言通过 ✔');
console.log('  队列任务完成 → 卡片已下载；保存被取消 → 待另存；另存成功 → 已下载');
console.log('  移除待另存任务 → 卡片状态清掉');
console.log('  页面内任务：onCreated/onChanged 观察保存结果，取消或 1.5 秒无下载 → 待另存');
console.log('  扩展自己的保存不会误配给页面任务；迟到的完成可把待另存升级成已下载');
console.log('  页面内任务成品分块转发 offscreen 保存，完成/取消/失败都更新卡片并通知内容脚本');
console.log('  扩展保存固定 saveAs:false（不弹另存为窗口，避免 Chrome 卡死）');
console.log('  选定文件夹后直接写入（File System Access），权限失效/未选目录时回退默认下载目录');
process.exit(0);
})().catch(function (e) { console.error(e); process.exit(1); });
