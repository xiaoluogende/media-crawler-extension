// 抖音「当前视频」的归属：token 反查 + 时间兜底。
//
// 背景（2026-12-04 实测）：抖音推荐页首屏那批视频**不是接口来的** —— 服务端渲染进
// #RENDER_DATA，而水合完之后那个元素就被清空了（面板里 ssr:true 但 ssrSize:0，
// 重试 6 次、三个来源全空）。于是首屏这些视频没有任何 aweme_id ↔ token 映射，
// 按 token 反查必然落空，popup 筛不住任何东西 —— 卡片里混着好几条视频，下载靠碰运气。
//
// 兜底思路：推荐流是一屏一条、顺序播放。抓媒体请求的那一刻屏幕上正在放哪条，
// 那条就是这批资源的归属。后台在入库时把 tabAwemeNow 记进 item.awemeAtCapture。
//
// 关键的一条纪律：**一条都对不上就不许筛**。锚点可能比媒体请求晚到（DOM 先渲染
// 播放器再挂 data-e2e-vid），此时按时间筛会把面板清空 —— 比多显示几条糟得多。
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

// ---------- 1. 首屏：没有任何 id↔token 映射，只能靠时间 ----------
h.msg({ action: 'pageInfo', pageTitle: '第一条文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: A_ID, since: Date.now() - 5000 }, TAB);

h.response(U_A, { contentType: 'video/mp4', length: 1000, tabId: TAB });
assert.strictEqual(h.byUrl(U_A, TAB).awemeAtCapture, A_ID,
  '抓取时屏幕上是谁，就记成谁 —— 这是 token 反查失效时唯一的依据');

// ---------- 2. 换一条：新抓到的归新视频，旧的保持原样 ----------
h.msg({ action: 'pageInfo', pageTitle: '第二条文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: B_ID, since: Date.now() }, TAB);
h.response(U_B, { contentType: 'video/mp4', length: 1000, tabId: TAB });

assert.strictEqual(h.byUrl(U_B, TAB).awemeAtCapture, B_ID, '换条之后新抓的归新视频');
assert.strictEqual(h.byUrl(U_A, TAB).awemeAtCapture, A_ID,
  '上一条的记录不能被后来的换片改写 —— 改写就等于把用户刷过去的资源算到当前头上');

// ---------- 3. 映射表补上之后，token 反查仍然是首选 ----------
// 时间归属只是兜底：一旦 feed 解析出了 id↔token，就该用精确的那条。
h.msg({ action: 'awemeMap', awemeId: B_ID, token: TOK_B }, TAB);
var resp = h.mediaResponse(TAB);
assert.strictEqual(resp.awemeMap[TOK_B], B_ID, 'token 映射存进去了');
assert.strictEqual(resp.currentAwemeId, B_ID, '当前视频 id 也报给 popup 了');

// ---------- 4. 锚点还没挂上的时候：awemeAtCapture 为空 ----------
// 这种条目在 popup 侧会"一条都对不上"，于是**不筛**（见 popup 的 groupItems）。
var TAB2 = 22;
var U_C = CDN + TOK_A + '/media-audio-und-mp4a/?a=6383';
h.response(U_C, { contentType: 'audio/mp4', length: 500, tabId: TAB2 });
assert.strictEqual(h.byUrl(U_C, TAB2).awemeAtCapture, '',
  '还没见过任何 aweme id 时记空 —— 空表示"不知道"，不是"不属于"');

// ---------- 5. 分组统一成 aweme_id ----------
// feed 给的条目 groupId 自带 aweme_id，网络抓到的是按路径算的 —— 不统一的话
// 同一个视频会被拆成好几张卡片（实测一次出现 4 张）。
var TAB5 = 23;
var TOK5 = 'oUNIFYTEST0123456789abcdef';
var U5 = CDN + TOK5 + '/media-video-hvc1/?a=6383';
h.msg({ action: 'awemeMap', awemeId: '7714881103379304113', token: TOK5 }, TAB5);
h.response(U5, { contentType: 'video/mp4', length: 100, tabId: TAB5 });
assert.strictEqual(h.byUrl(U5, TAB5).groupId, 'dy:7714881103379304113',
  '网络抓到的条目也要按 aweme_id 归组，否则同一个视频拆成多张卡片');

// ---------- 6. 换片后按归属改名：只改反查确认过的 ----------
// 抖音会把下一条的媒体提前下好 —— 那些条目 timestamp 早于 since，按时间筛正好漏掉。
// 但也不能全改：按时间猜出来的归属会错，改了就把别的视频的资源"洗"成当前标题
// （实测：音频轨 9.0MB 对 4.8MB，标题却一样）。
var TAB6 = 24;
var U6 = CDN + TOK_B + '/media-video-hvc1/?a=6383';
var U6X = CDN + 'oUNMAPPEDTRACK0123456789ab' + '/media-audio-und-mp4a/?a=6383';

// 先让 token 映射到位 → U6 是"反查确认"的
h.msg({ action: 'awemeMap', awemeId: B_ID, token: TOK_B }, TAB6);
h.msg({ action: 'pageInfo', pageTitle: '上一条的文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: B_ID, since: Date.now() - 8000 }, TAB6);
h.response(U6, { contentType: 'video/mp4', length: 700, tabId: TAB6 });
// U6X 没有映射 → 只能按时间猜（awemeExact = false）
h.response(U6X, { contentType: 'audio/mp4', length: 400, tabId: TAB6 });
assert.strictEqual(h.byUrl(U6, TAB6).awemeExact, true, '反查到的条目要标记为确认');
assert.strictEqual(h.byUrl(U6X, TAB6).awemeExact, false, '按时间猜的不能标记为确认');

h.msg({ action: 'pageInfo', pageTitle: '这条真正的文案', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: B_ID, since: Date.now() }, TAB6);
assert.strictEqual(h.byUrl(U6, TAB6).pageTitle, '这条真正的文案',
  '反查确认过的条目，换片后要跟着改名 —— 哪怕它是提前下好的');
assert.notStrictEqual(h.byUrl(U6X, TAB6).pageTitle, '这条真正的文案',
  '按时间猜的条目不许改名 —— 改了就是张冠李戴');

// ---------- 7. 反查后到：按时间猜错的归属要被纠正 ----------
// 媒体先被抓到（那时还没有映射，只能按时间猜），feed 响应随后才给出 token↔id。
// 抖音预加载下一条时，那批字节是在当前视频还挂着时抓的 —— 时间猜必然猜成当前这条，
// 于是"标题对、内容不对"。反查一到就必须纠正过来。
var TAB7 = 25;
var TOK7 = 'oLATEMAPTEST0123456789abcd';
var U7 = CDN + TOK7 + '/media-video-hvc1/?a=6383';
h.msg({ action: 'pageInfo', pageTitle: '当前这条', pageUrl: 'https://www.douyin.com/?recommend=1',
  noteId: '', awemeId: 'AAA', since: Date.now() - 9000 }, TAB7);
h.response(U7, { contentType: 'video/mp4', length: 600, tabId: TAB7 });
assert.strictEqual(h.byUrl(U7, TAB7).awemeAtCapture, 'AAA', '映射还没到时只能按时间猜');

h.msg({ action: 'awemeMap', awemeId: 'BBB', token: TOK7 }, TAB7);
assert.strictEqual(h.byUrl(U7, TAB7).awemeAtCapture, 'BBB',
  '反查到了就纠正 —— 这条其实是 BBB 的预加载，不是当前这条的');
assert.strictEqual(h.byUrl(U7, TAB7).groupId, 'dy:BBB', '分组也要跟着纠正');

// ---------- 8. 页面内「重建」：内容脚本自己发起，不带 tabId ----------
// 页面内浮层的按钮只发 {action:'clearMedia'}，没有 tabId —— 后台要用 sender.tab.id。
// 顺带说明：sender.tab.id 比 msg.tabId 可信（后者是消息体里写的，谁都能伪造）。
var TAB8 = 26;
var U8 = CDN + 'oREBUILDTEST0123456789ab' + '/media-video-hvc1/?a=6383';
h.response(U8, { contentType: 'video/mp4', length: 300, tabId: TAB8 });
assert.ok(h.byUrl(U8, TAB8), '先有一条');

h.msg({ action: 'clearMedia' }, TAB8);          // ← 没有 tabId
assert.strictEqual(h.media(TAB8).length, 0, '内容脚本发起的清空要落到自己的 tab 上');

h.msg({ action: 'addDomMedia', items: [{ url: U8, tag: 'video', origin: 'page-scan' }] }, TAB8);
assert.ok(h.byUrl(U8, TAB8), '内容脚本发起的上报也要落到自己的 tab 上');

console.log('所有断言通过 ✔');
console.log('  抓取时屏幕上是哪条，就记进 awemeAtCapture（token 反查失效时的唯一依据）');
console.log('  换片不改写旧记录的归属');
console.log('  映射表补上之后 token 反查仍然优先');
console.log('  没见过 aweme id 时记空 —— popup 那边一条都对不上就不筛');
process.exit(0);
