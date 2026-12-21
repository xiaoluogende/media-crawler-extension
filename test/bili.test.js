// B站 适配的回归测试。
//
// 2026-12-04 用真实页面实测（BV1m5kyzfExn，Chrome DevTools 里跑的探针）拿到两件事：
//
//   1. window.__INITIAL_STATE__.videoData = { title, bvid, cid } —— 标题和视频身份
//      都在里面，而且不带 "_哔哩哔哩_bilibili" 这种尾巴。
//   2. 视频地址形如
//        https://cn-hljheb-ct-01-01.bilivideo.com/upgcxcode/72/90/44135679072/44135679072-1-30077.m4s
//      视频轨是 -1-<qn>、音频轨是 -2-<qn>；路径中间那两段（72/90）是 **CDN 分片目录**，
//      不同节点会变 —— 以前拿整条路径当身份，同一个视频会被拆成两张一模一样的卡片。
//
// 本文件钉住两件事：归组只认 cid；清空之后靠页面自报能把资源找回来。
//
// Run: node test/bili.test.js
'use strict';

var assert = require('assert');
var H = require('./_harness.js');

var TAB = 11;
var CDN = 'https://cn-hljheb-ct-01-01.bilivideo.com';
var CID = 44135679072;
var CID2 = 44135799999;

// 同一个 cid：三条不同 URL（不同分片目录 + 不同轨道）
var V1 = CDN + '/upgcxcode/72/90/' + CID + '/' + CID + '-1-30077.m4s?e=a';
var V2 = CDN + '/upgcxcode/72/91/' + CID + '/' + CID + '-1-30080.m4s?e=b';
var A1 = CDN + '/upgcxcode/72/93/' + CID + '/' + CID + '-2-30280.m4s?e=c';
// 另一个视频
var OTHER = CDN + '/upgcxcode/11/22/' + CID2 + '/' + CID2 + '-1-30077.m4s?e=d';

var h = H.boot();

h.response(V1, { contentType: 'video/mp4', length: 100, tabId: TAB });
h.response(V2, { contentType: 'video/mp4', length: 200, tabId: TAB });
h.response(A1, { contentType: 'video/mp4', length: 50, tabId: TAB });
h.response(OTHER, { contentType: 'video/mp4', length: 300, tabId: TAB });

// ---------- 1. 归组只认 cid ----------
assert.strictEqual(h.byUrl(V1, TAB).groupId, 'bili:' + CID, '视频轨按 cid 归组');
assert.strictEqual(h.byUrl(A1, TAB).groupId, 'bili:' + CID,
  '音频轨跟视频轨同组 —— 否则卡片上只有画面没有声音');
assert.strictEqual(h.byUrl(V2, TAB).groupId, 'bili:' + CID,
  '不同 CDN 分片目录（72/90 vs 72/91）不能拆成两个节目');
assert.strictEqual(h.byUrl(OTHER, TAB).groupId, 'bili:' + CID2,
  '不同视频必须分开');
assert.notStrictEqual(h.byUrl(V1, TAB).groupId, h.byUrl(OTHER, TAB).groupId);

// 编码要认得出来，卡片上才显示得出清晰度
assert.strictEqual(h.byUrl(V1, TAB).kind, 'video');
assert.strictEqual(h.byUrl(A1, TAB).kind, 'audio', '音频轨不能被标成视频');

// ---------- 2. 清空之后，页面自报能把资源找回来 ----------
// 这是「必须刷新页面才抓得到」的正解：清空那一刻没有任何新请求，DOM 里也没有地址
// （B站 走 MSE，<video> 的 src 是 blob:）。只有 MAIN world 读 performance 的
// resource 缓冲区才能重建 —— 这里用 origin: 'page-scan' 模拟那批条目。
h.msg({ action: 'clearMedia', tabId: TAB }, TAB);
assert.strictEqual(h.media(TAB).length, 0, '清空要真的清空');

h.dom([
  { url: V1, tag: '', origin: 'page-scan' },
  { url: A1, tag: '', origin: 'page-scan' }
], TAB);
assert.ok(h.byUrl(V1, TAB), '重新扫描后视频轨回来了');
assert.ok(h.byUrl(A1, TAB), '重新扫描后音频轨回来了');
assert.strictEqual(h.byUrl(V1, TAB).groupId, 'bili:' + CID, '找回来的条目归组不变');

// page-scan 不是网络观测，不能推进"最近还在拉字节"那个时钟
assert.strictEqual(h.byUrl(V1, TAB).hits.length, 0,
  'page-scan 不该被当成网络活动（否则"哪条在播"会被它带偏）');

console.log('所有断言通过 ✔');
console.log('  B站 归组只认 cid：不同 CDN 分片目录 / 不同轨道都并到同一个节目');
console.log('  音频轨和视频轨同组，不同视频分开');
console.log('  清空之后「重新扫描」能靠页面自报把资源找回来');
process.exit(0);
