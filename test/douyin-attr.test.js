// 抖音「当前视频」的归属（v1.1：身份优先于时间）。
//
// 旧逻辑在 token 反查落空时，拿"抓取那一刻屏幕上的 aweme id"当归属（时间猜测）。
// 但抖音会预加载后面 1~2 条：那些字节正是在当前视频还挂着时被请求的 —— 时间猜必然
// 猜成当前这条，于是"标题对、内容不对"。
//
// v1.1 起抖音彻底取消时间猜测：
//   exact    — token 映射命中 / feed 对象自带 aweme_id（可显示、可下载）
//   unknown  — 其余一律未知，不进入当前视频卡片（等 feed 映射到达后自动升级）
//   conflict — 同一 token 映射到两个不同 awemeId（不显示、不下载）
// 标题也绑在身份上：feed 的 desc 存进 awemeId → title 映射，身份确认的条目用它，
// 不再用"请求到达时的页面全局标题"。
//
// Run: node test/douyin-attr.test.js
'use strict';

var assert = require('assert');
var H = require('./_harness.js');

var TAB = 21;
var CDN = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/';
var TOK_A = 'oEMwAQLASAMwvWBNE8oFofbtAgC7AbGVIxAB';
var TOK_B = 'okvP8raWHg8PIQb4DTHVaAsiABjgIvAM';
var U_A = CDN + TOK_A + '/media-video-hvc1/?a=6383';
var U_B = CDN + TOK_B + '/media-video-hvc1/?a=6383';

var A_ID = '7701369784952261939';
var B_ID = '7714669257163144649';

var h = H.boot();

// ---------- 1. 首屏：没有任何 id↔token 映射 → UNKNOWN，不按时间猜 ----------
h.msg({ action: 'pageInfo', pageTitle: '第一条文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: A_ID, since: Date.now() - 5000, contextVersion: 1 }, TAB);

h.response(U_A, { contentType: 'video/mp4', length: 1000, tabId: TAB });
var itemA = h.byUrl(U_A, TAB);
assert.strictEqual(itemA.ownership, 'unknown', '没有映射时是 UNKNOWN，不再按时间归属');
assert.strictEqual(itemA.awemeAtCapture, '', '不能用"抓取时屏幕上是谁"填 awemeAtCapture');
assert.strictEqual(itemA.awemeExact, false, '时间猜的不能标记为精确');
assert.strictEqual(itemA.groupId, 'dy:tok:' + TOK_A, '同一 token 的轨先按 token 归组，等映射到达再升级');

// ---------- 2. 换一条：unknown 条目的归属不被改写 ----------
h.msg({ action: 'pageInfo', pageTitle: '第二条文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: B_ID, since: Date.now(), contextVersion: 2 }, TAB);
h.response(U_B, { contentType: 'video/mp4', length: 1000, tabId: TAB });
assert.strictEqual(h.byUrl(U_B, TAB).ownership, 'unknown', '新抓到的同样先 UNKNOWN');
assert.strictEqual(h.byUrl(U_A, TAB).awemeAtCapture, '', '换片不改写旧条目的归属');

// ---------- 3. 映射到达：token 反查 → exact（这是唯一的归属来源） ----------
h.msg({ action: 'awemeMap', awemeId: A_ID, token: TOK_A, desc: 'A 的 feed 文案' }, TAB);
var resp = h.mediaResponse(TAB);
assert.strictEqual(resp.awemeMap[TOK_A], A_ID, 'token 映射存进去了');
assert.strictEqual(resp.currentAwemeId, B_ID, '当前视频 id 也报给 popup 了');
assert.strictEqual(h.byUrl(U_A, TAB).ownership, 'exact', 'token 反查命中 → exact');
assert.strictEqual(h.byUrl(U_A, TAB).awemeAtCapture, A_ID, '归属变成映射到的 awemeId');
assert.strictEqual(h.byUrl(U_A, TAB).groupId, 'dy:' + A_ID, '分组跟着升级成 dy:<aweme_id>');
assert.strictEqual(h.byUrl(U_A, TAB).pageTitle, 'A 的 feed 文案', '标题绑在身份上：用 feed 的 desc');
assert.strictEqual(h.byUrl(U_B, TAB).ownership, 'unknown', '别的 token 不受影响');

// ---------- 4. 锚点还没挂上的时候：unknown 且 awemeAtCapture 为空 ----------
var TAB2 = 22;
var U_C = CDN + TOK_A + '/media-audio-und-mp4a/?a=6383';
h.response(U_C, { contentType: 'audio/mp4', length: 500, tabId: TAB2 });
assert.strictEqual(h.byUrl(U_C, TAB2).awemeAtCapture, '',
  '还没见过任何 aweme id 时记空 —— 空表示"不知道"，不是"不属于"');
assert.strictEqual(h.byUrl(U_C, TAB2).ownership, 'unknown');

// ---------- 5. 分组统一成 aweme_id ----------
var TAB5 = 23;
var TOK5 = 'oUNIFYTEST0123456789abcdef';
var U5 = CDN + TOK5 + '/media-video-hvc1/?a=6383';
h.msg({ action: 'awemeMap', awemeId: '7714881103379304113', token: TOK5 }, TAB5);
h.response(U5, { contentType: 'video/mp4', length: 100, tabId: TAB5 });
assert.strictEqual(h.byUrl(U5, TAB5).groupId, 'dy:7714881103379304113',
  '映射先到：网络抓到的条目直接按 aweme_id 归组，同一个视频不拆成多张卡片');

// ---------- 6. 标题绑身份：feed desc 优先，unknown 条目不被页面标题改写 ----------
var TAB6 = 24;
var U6 = CDN + TOK_B + '/media-video-hvc1/?a=6383';
var U6X = CDN + 'oUNMAPPEDTRACK0123456789ab' + '/media-audio-und-mp4a/?a=6383';

h.msg({ action: 'pageInfo', pageTitle: '上一条的文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: B_ID, since: Date.now() - 8000, contextVersion: 1 }, TAB6);
h.msg({ action: 'awemeMap', awemeId: B_ID, token: TOK_B, desc: 'B 的 feed 文案' }, TAB6);
h.response(U6, { contentType: 'video/mp4', length: 700, tabId: TAB6 });
h.response(U6X, { contentType: 'audio/mp4', length: 400, tabId: TAB6 });
assert.strictEqual(h.byUrl(U6, TAB6).ownership, 'exact', '映射命中的条目是精确归属');
assert.strictEqual(h.byUrl(U6, TAB6).pageTitle, 'B 的 feed 文案', '标题用身份映射的 desc，不是页面标题');
assert.strictEqual(h.byUrl(U6X, TAB6).ownership, 'unknown', '没映射的条目是 UNKNOWN');

// 页面标题后来改口：exact 条目仍以 feed desc 为准；unknown 条目不许被改名
h.msg({ action: 'pageInfo', pageTitle: '这条真正的文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: B_ID, since: Date.now() - 8000, contextVersion: 2 }, TAB6);
assert.strictEqual(h.byUrl(U6, TAB6).pageTitle, 'B 的 feed 文案',
  '身份确认的条目标题来自 feed desc，页面标题改口不能覆盖它');
assert.strictEqual(h.byUrl(U6X, TAB6).pageTitle, '上一条的文案',
  'UNKNOWN 条目不许按页面标题改名 —— 改了就是张冠李戴');

// ---------- 7. 迟到映射：unknown → exact，分组/标题一起纠正 ----------
var TAB7 = 25;
var TOK7 = 'oLATEMAPTEST0123456789abcd';
var U7 = CDN + TOK7 + '/media-video-hvc1/?a=6383';
h.msg({ action: 'pageInfo', pageTitle: '当前这条', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: '7700000000000000123', since: Date.now() - 9000, contextVersion: 1 }, TAB7);
h.response(U7, { contentType: 'video/mp4', length: 600, tabId: TAB7 });
assert.strictEqual(h.byUrl(U7, TAB7).ownership, 'unknown', '映射还没到时是 UNKNOWN（不猜）');
assert.strictEqual(h.byUrl(U7, TAB7).awemeAtCapture, '', '归属留空，等映射');

h.msg({ action: 'awemeMap', awemeId: '7700000000000000456', token: TOK7, desc: '预加载那条的文案' }, TAB7);
assert.strictEqual(h.byUrl(U7, TAB7).ownership, 'exact', '映射迟到后升级成 exact');
assert.strictEqual(h.byUrl(U7, TAB7).awemeAtCapture, '7700000000000000456',
  '归属是映射到的那个 id，不是屏幕上当时那条');
assert.strictEqual(h.byUrl(U7, TAB7).groupId, 'dy:7700000000000000456', '分组也要跟着纠正');
assert.strictEqual(h.byUrl(U7, TAB7).pageTitle, '预加载那条的文案', '标题跟着身份换成 desc');

// ---------- 8. 同一 token 映射冲突：标记 conflict，不覆盖旧映射 ----------
var TAB8 = 26;
var TOK8 = 'oCONFLICTTOKEN0123456789ab';
var U8 = CDN + TOK8 + '/media-video-hvc1/?a=6383';
h.msg({ action: 'awemeMap', awemeId: '7700000000000000789', token: TOK8, desc: '第一个映射' }, TAB8);
h.response(U8, { contentType: 'video/mp4', length: 500, tabId: TAB8 });
assert.strictEqual(h.byUrl(U8, TAB8).ownership, 'exact');
h.msg({ action: 'awemeMap', awemeId: '7700000000000000999', token: TOK8, desc: '冲突的映射' }, TAB8);
assert.strictEqual(h.byUrl(U8, TAB8).ownership, 'conflict', '同 token 映射到第二个 id → 标记冲突');
assert.strictEqual(h.byUrl(U8, TAB8).awemeAtCapture, '', '冲突条目不再归属任何视频');
assert.strictEqual(h.mediaResponse(TAB8).awemeMap[TOK8], '7700000000000000789', '保留先到的映射，不覆盖');
// 冲突之后该 token 新抓到的条目也直接是冲突态
var U8B = CDN + TOK8 + '/media-audio-und-mp4a/?a=6383';
h.response(U8B, { contentType: 'audio/mp4', length: 300, tabId: TAB8 });
assert.strictEqual(h.byUrl(U8B, TAB8).ownership, 'conflict', '冲突 token 的新条目也是 conflict');
// 同一 token 重复报同一个 id 不算冲突
var TAB8C = 27;
h.msg({ action: 'awemeMap', awemeId: '7700000000000000789', token: TOK8 }, TAB8C);
h.msg({ action: 'awemeMap', awemeId: '7700000000000000789', token: TOK8 }, TAB8C);
assert.strictEqual(h.mediaResponse(TAB8C).awemeMap[TOK8], '7700000000000000789', '重复同一映射不算冲突');

// ---------- 9. pageInfo 的 contextVersion：旧版本迟到的消息被丢弃 ----------
var TAB9 = 28;
h.msg({ action: 'pageInfo', pageTitle: '新页面', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: '7700000000000000111', since: 100, contextVersion: 5 }, TAB9);
h.msg({ action: 'pageInfo', pageTitle: '旧页面', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: '7700000000000000222', since: 50, contextVersion: 3 }, TAB9);
var r9 = h.mediaResponse(TAB9);
assert.strictEqual(r9.currentAwemeId, '7700000000000000111', '旧版本的 pageInfo 不能覆盖新上下文');
assert.strictEqual(r9.contextVersion, 5, 'getMedia 带出当前上下文版本');
// 不带 contextVersion 的老消息仍然接受（兼容）
h.msg({ action: 'pageInfo', pageTitle: '无版本', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: '7700000000000000333', since: 200 }, TAB9);
assert.strictEqual(h.mediaResponse(TAB9).currentAwemeId, '7700000000000000333', '不带版本的 pageInfo 照常接受');

// ---------- 10. 页面/跳转地址：不入库、不下载 ----------
var TAB10 = 29;
var JUMP = 'https://www.douyin.com/aweme/v1/play/?video_id=v0200fg10000abc&ratio=1080p';
h.response(JUMP, { contentType: 'text/html', length: 100, tabId: TAB10 });
assert.strictEqual(h.byUrl(JUMP, TAB10), undefined, '跳转接口不能进媒体库');
var dlReject = h.send({ action: 'downloadDirect', url: JUMP, filename: '标题.mp4' }, TAB10);
assert.strictEqual(dlReject.success, false, 'downloadDirect 拒绝网页/跳转地址');
assert.ok(/网页|跳转/.test(dlReject.error || ''), '给出明确原因');
var dlOk = h.send({ action: 'downloadDirect', url: U_A, filename: '标题.mp4' }, TAB10);
assert.strictEqual(dlOk.success, true, 'CDN 直链照常下载');

// ---------- 11. 页面内「重建」：内容脚本自己发起，不带 tabId ----------
var TAB11 = 30;
var U11 = CDN + 'oREBUILDTEST0123456789ab' + '/media-video-hvc1/?a=6383';
h.response(U11, { contentType: 'video/mp4', length: 300, tabId: TAB11 });
assert.ok(h.byUrl(U11, TAB11), '先有一条');

h.msg({ action: 'clearMedia' }, TAB11);          // ← 没有 tabId
assert.strictEqual(h.media(TAB11).length, 0, '内容脚本发起的清空要落到自己的 tab 上');

h.msg({ action: 'addDomMedia', items: [{ url: U11, tag: 'video', origin: 'page-scan' }] }, TAB11);
assert.ok(h.byUrl(U11, TAB11), '内容脚本发起的上报也要落到自己的 tab 上');

// ---------- 12. 回看 A → B → A：两边的映射都留着，各自归位 ----------
var TAB12 = 31;
var TOK_R1 = 'oREVISITA000000000000000001';
var TOK_R2 = 'oREVISITB000000000000000002';
var U_R1 = CDN + TOK_R1 + '/media-video-hvc1/?a=1';
var U_R2 = CDN + TOK_R2 + '/media-video-hvc1/?a=1';
h.msg({ action: 'awemeMap', awemeId: '7700000000000002001', token: TOK_R1, desc: 'A 的文案' }, TAB12);
h.msg({ action: 'awemeMap', awemeId: '7700000000000002002', token: TOK_R2, desc: 'B 的文案' }, TAB12);
h.response(U_R1, { contentType: 'video/mp4', length: 100, tabId: TAB12 });
h.response(U_R2, { contentType: 'video/mp4', length: 100, tabId: TAB12 });
h.msg({ action: 'pageInfo', pageTitle: 'A 的文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: '7700000000000002001', since: 1, contextVersion: 1 }, TAB12);
h.msg({ action: 'pageInfo', pageTitle: 'B 的文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: '7700000000000002002', since: 2, contextVersion: 2 }, TAB12);
h.msg({ action: 'pageInfo', pageTitle: 'A 的文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: '7700000000000002001', since: 3, contextVersion: 3 }, TAB12);
assert.strictEqual(h.byUrl(U_R1, TAB12).ownership, 'exact');
assert.strictEqual(h.byUrl(U_R2, TAB12).ownership, 'exact');
assert.strictEqual(h.byUrl(U_R1, TAB12).awemeAtCapture, '7700000000000002001', '回看 A 仍归 A');
assert.strictEqual(h.byUrl(U_R2, TAB12).awemeAtCapture, '7700000000000002002', 'B 仍归 B，不被最后一次切换改写');
assert.strictEqual(h.mediaResponse(TAB12).currentAwemeId, '7700000000000002001', '当前视频回到 A');

// ---------- 13. feed 条目没有 desc 时不能拿页面标题占住身份标题 ----------
var TAB13 = 32;
var TOK13 = 'oEMPTYDESC000000000000000013';
var U13 = CDN + TOK13 + '/?a=1';
var ID13 = '7700000000000003001';
h.msg({ action: 'pageInfo', pageTitle: '抖音', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: ID13, since: 1, contextVersion: 1 }, TAB13);
h.msg({ action: 'addDomMedia', items: [{
  url: U13, tag: 'video', origin: 'aweme', groupId: 'dy:' + ID13, awemeAtCapture: ID13,
  pageTitle: '', size: 1000, awemeToken: TOK13
}] }, TAB13);
var i13 = h.byUrl(U13, TAB13);
assert.ok(i13, 'feed 条目要入库');
assert.strictEqual(i13.ownership, 'exact', 'feed 自带 id → exact');
assert.strictEqual(i13.pageTitle, '', '没有 desc 时标题留空，不能拿页面标题（"抖音"）凑数');
h.msg({ action: 'pageInfo', pageTitle: '这条真正的文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: ID13, since: 1, contextVersion: 2 }, TAB13);
assert.strictEqual(h.byUrl(U13, TAB13).pageTitle, '这条真正的文案', '页面标题随后到了，exact 条目要能补上');

// ---------- 14. 只有 desc 没有 token：标题照样更新，映射等下次 ----------
var TAB14 = 33;
var TOK14 = 'oNOTOKENDESC0000000000000014';
var U14 = CDN + TOK14 + '/media-video-hvc1/?a=1';
var ID14 = '7700000000000004001';
h.msg({ action: 'awemeMap', awemeId: ID14, token: TOK14 }, TAB14);
h.response(U14, { contentType: 'video/mp4', length: 200, tabId: TAB14 });
assert.strictEqual(h.byUrl(U14, TAB14).ownership, 'exact');
h.msg({ action: 'awemeMap', awemeId: ID14, token: '', desc: '后到的 desc 文案' }, TAB14);
assert.strictEqual(h.byUrl(U14, TAB14).pageTitle, '后到的 desc 文案',
  '没 token 但有 desc：已归属该 id 的条目要改名');
assert.strictEqual(h.byUrl(U14, TAB14).ownership, 'exact', '归属状态不受影响');

console.log('所有断言通过 ✔');
console.log('  抖音归属只认身份：token 映射 / feed 自带 id；不再按"抓取时屏幕上是谁"猜');
console.log('  未确认的资源是 UNKNOWN，等映射迟到后自动升级成 exact（分组、标题一起纠正）');
console.log('  同一 token 映射冲突 → conflict，保留先到映射、不显示不下载');
console.log('  标题绑在身份上：feed desc 存进 awemeId→title 映射，页面标题不能覆盖');
console.log('  pageInfo 带 contextVersion，旧版本迟到消息被丢弃');
console.log('  跳转接口 / 网页地址不入库、不下载');
process.exit(0);
