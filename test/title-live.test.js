// 「视频标题时有时无」的回归测试。
//
// 症状（用户实测）：B站 / 抖音 下出来的文件，名字有时候是视频标题，有时候是
// 「bilibili」「douyin_7628…」这种站点名 —— 同一页面上两种都可能出现。
//
// 成因是一条时序链：
//   1. 内容脚本在 document_start 就跑（manifest 里是 run_at: document_start），
//      那时 <title> 还没被解析出来，document.title 是空串。
//   2. 于是第一遍 pageName() 只能给出兜底名（bilibili / douyin_<id>），后台把它
//      记成这个 tab 的标题。
//   3. 视频分片在这一刻之后陆续被 webRequest 抓到，每条都把当时的标题**冻在
//      自己身上**。
//   4. 标题后来变真了，但内容脚本只在「地址变了 / 换片了」时才重报 —— 标题变化
//      不在触发条件里。已经抓到的那批分片于是永远停在兜底名上。
//   5. 弹窗取分组里第一条的 pageTitle，取到哪条全看运气 → 「时有时无」。
//
// 修法分两半，本文件把两半都钉住：
//   - content.js：轮询里加 document.title 的变化检测（但不推进 since）
//   - background.js：标题变好时回填这个页面里已经抓到的条目；换页面上下文则直接替换
//
// Run: node test/title-live.test.js
'use strict';

var assert = require('assert');
var H = require('./_harness.js');

var TAB = 7;
var PAGE = 'https://www.bilibili.com/video/BV1xx411c7mD';
var U_EARLY = 'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/a/b/c-1-30080.mp4?e=1';
var U_LATE = 'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/a/b/c-1-30080.mp4?e=2';

var h = H.boot();

// 忙等一小会儿，让"换页面"的 since 严格晚于已经抓到的条目的 timestamp。
// 真实场景里两者本来就被用户的一次点击隔开，这里只是把那个间隔造出来。
function tick(ms) {
  var t = Date.now();
  while (Date.now() - t < ms) { /* spin */ }
}

var T0 = Date.now();

// ---------- 1. document_start 报上来的是兜底名 ----------
h.msg({
  action: 'pageInfo', pageTitle: 'bilibili', pageUrl: PAGE,
  noteId: '', awemeId: '', since: T0
}, TAB);

h.response(U_EARLY, { contentType: 'video/mp4', length: 1000, tabId: TAB });
var early = h.byUrl(U_EARLY, TAB);
assert.ok(early, '视频分片应该被抓到');
assert.strictEqual(early.pageTitle, 'bilibili', '抓到时只有兜底名可用（此时页面还没有 <title>）');

// ---------- 2. 标题变真之后，已经抓到的条目必须被回填 ----------
// 这一条就是「时有时无」的正解：标题是**页面级**的、晚到的属性，不能让它按
// 抓取时刻各自冻结。
h.msg({
  action: 'pageInfo', pageTitle: '【4K】某某某_哔哩哔哩_bilibili', pageUrl: PAGE,
  noteId: '', awemeId: '', since: T0
}, TAB);
assert.strictEqual(h.byUrl(U_EARLY, TAB).pageTitle, '【4K】某某某_哔哩哔哩_bilibili',
  '标题变真后，先抓到的分片也要补上名字');

// ---------- 3. 换一个视频（since 推进）：直接替换，不被"同档保持先到的"卡住 ----------
// betterTitle 的规则是「同档保持先到的」，那是为了同一次浏览里标题别来回抖。
// 换了页面还守着它，就会把上一篇的标题一直压在新视频上。
tick(12);
var T1 = Date.now();
h.msg({
  action: 'pageInfo', pageTitle: '第二集：另一个人_哔哩哔哩_bilibili', pageUrl: PAGE,
  noteId: '', awemeId: '', since: T1
}, TAB);

assert.strictEqual(h.byUrl(U_EARLY, TAB).pageTitle, '【4K】某某某_哔哩哔哩_bilibili',
  '上一个视频的条目不能被新标题改写');

h.response(U_LATE, { contentType: 'video/mp4', length: 1000, tabId: TAB });
assert.strictEqual(h.byUrl(U_LATE, TAB).pageTitle, '第二集：另一个人_哔哩哔哩_bilibili',
  '换页面后新抓到的条目用新标题（不能被旧标题压住）');

// ---------- 4. 同一次浏览里，后来的兜底名不许顶掉已经拿到的真标题 ----------
h.msg({
  action: 'pageInfo', pageTitle: 'bilibili', pageUrl: PAGE,
  noteId: '', awemeId: '', since: T1
}, TAB);
assert.strictEqual(h.byUrl(U_LATE, TAB).pageTitle, '第二集：另一个人_哔哩哔哩_bilibili',
  '兜底名不许顶掉真标题');

// ---------- 5. 抖音：弹层正文晚渲染，同样要能补上 ----------
var TAB2 = 8;
var U_DY = 'https://v3-web.douyinvod.com/aaa/1111/video/tos/cn/x.mp4';
var T2 = Date.now();
h.msg({
  action: 'pageInfo', pageTitle: 'douyin_7628139160406176229',
  pageUrl: 'https://www.douyin.com/?modal_id=7628139160406176229',
  noteId: '7628139160406176229', awemeId: '', since: T2
}, TAB2);
h.response(U_DY, { contentType: 'video/mp4', length: 2000, tabId: TAB2 });
assert.strictEqual(h.byUrl(U_DY, TAB2).pageTitle, 'douyin_7628139160406176229');

h.msg({
  action: 'pageInfo', pageTitle: '今天画了只猫 #绘画 #板绘',
  pageUrl: 'https://www.douyin.com/?modal_id=7628139160406176229',
  noteId: '7628139160406176229', awemeId: '', since: T2
}, TAB2);
assert.strictEqual(h.byUrl(U_DY, TAB2).pageTitle, '今天画了只猫 #绘画 #板绘',
  '正文渲染出来后，先抓到的视频也要改名');

// ---------- 6. B站 SPA 换视频：地址先变、标题后变，后来的标题必须赢 ----------
// 用户实测：「好几次本次视频的标题是上一个视频的」。切换那一刻 document.title
// 还停在上一个视频上，先报上来的就是旧标题；等新页面渲染完再报，两档都是真标题，
// betterTitle 的「同档保持先到的」会把旧标题钉死。
var TAB3 = 9;
var U_V = 'https://xy1x2x3x4x5xy.mcdn.bilivideo.com/upgcxcode/1/2/44140069771-1-30077.m4s?e=1';
var U_V2 = 'https://xy1x2x3x4x5xy.mcdn.bilivideo.com/upgcxcode/1/2/44140069771-1-30077.m4s?e=2';
var T3 = Date.now();
h.msg({
  action: 'pageInfo', pageTitle: '上一个视频_哔哩哔哩_bilibili', titleSource: 'title',
  pageUrl: PAGE, noteId: '', awemeId: '', since: T3
}, TAB3);
h.response(U_V, { contentType: 'video/mp4', length: 5000, tabId: TAB3 });

tick(12);
var T4 = Date.now();
// 切换瞬间：地址变了，标题还没跟上 —— 新视频的分片此时抓到的就是**旧标题**
h.msg({
  action: 'pageInfo', pageTitle: '上一个视频_哔哩哔哩_bilibili', titleSource: 'title',
  pageUrl: PAGE + '?p=2', noteId: '', awemeId: '', since: T4
}, TAB3);
h.response(U_V2, { contentType: 'video/mp4', length: 5000, tabId: TAB3 });
assert.strictEqual(h.byUrl(U_V2, TAB3).pageTitle, '上一个视频_哔哩哔哩_bilibili',
  '切换瞬间抓到的分片只能先用旧标题（页面标题还没更新）');

// 新页面渲染完，标题变成真的 —— 必须把刚抓到的那批纠正过来
h.msg({
  action: 'pageInfo', pageTitle: '本次视频_哔哩哔哩_bilibili', titleSource: 'title',
  pageUrl: PAGE + '?p=2', noteId: '', awemeId: '', since: T4
}, TAB3);
assert.strictEqual(h.byUrl(U_V2, TAB3).pageTitle, '本次视频_哔哩哔哩_bilibili',
  '页面改口之后，条目必须跟着换成新标题，不能钉在上一个视频上');
assert.strictEqual(h.byUrl(U_V, TAB3).pageTitle, '上一个视频_哔哩哔哩_bilibili',
  '上一个视频的条目保持原样');

// ---------- 7. 正文（caption）也允许纠正 ----------
// 抖音换条那一下，页面上的文案还是上一条的（DOM 后渲染），而 document.title 又
// 根本不变 —— 于是"上一条文案"被当成这条的标题存下来。原先为了防抖把 caption
// 排除在纠正之外，代价就是这个错标题被永久钉死。正文随后渲染出来必须能顶掉它。
var TAB4 = 10;
var U_C = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/oCAPTIONTEST1234567890abcd/media-video-hvc1/?a=1';
var T5 = Date.now();
h.msg({
  action: 'pageInfo', pageTitle: '上一条的文案', titleSource: 'caption',
  pageUrl: 'https://www.douyin.com/?recommend=1', noteId: '', awemeId: '7703222736834923818', since: T5
}, TAB4);
h.response(U_C, { contentType: 'video/mp4', length: 800, tabId: TAB4 });
assert.strictEqual(h.byUrl(U_C, TAB4).pageTitle, '上一条的文案');

h.msg({
  action: 'pageInfo', pageTitle: '这条真正的文案', titleSource: 'caption',
  pageUrl: 'https://www.douyin.com/?recommend=1', noteId: '', awemeId: '7703222736834923818', since: T5
}, TAB4);
// 注意：**已有条目不会被改名** —— 它没有 token 映射（awemeExact=false），
// 按时间猜出来的归属去改名就是张冠李戴（实测音频轨 9.0MB 挂上了当前标题）。
// 但页面级标题已经纠正了，之后抓到的条目就是对的。
var U_C2 = U_C + '&again=1';
h.response(U_C2, { contentType: 'video/mp4', length: 800, tabId: TAB4 });
assert.strictEqual(h.byUrl(U_C2, TAB4).pageTitle, '这条真正的文案',
  '页面标题纠正之后，新抓到的条目要用新文案');

console.log('所有断言通过 ✔');
console.log('  document_start 只能拿到兜底名 —— 这是时序事实，不是 bug');
console.log('  标题变真后回填：先抓到的分片不再冻在 bilibili / douyin_xxx 上');
console.log('  换视频（since 推进）直接替换，旧页面的条目不被改写');
console.log('  同一次浏览里，兜底名顶不掉已经拿到的真标题');
console.log('  B站 SPA 换视频：地址先变、标题后变，后来的标题要能赢');
console.log('  抖音正文后渲染：上一条的文案不许钉死在这一条上');
process.exit(0);
