// 抖音 module tests.
//
// 抖音's CDN is the opposite of Bilibili's: paths carry no file extension, the
// file identity lives in the query string, and one CDN host serves note images,
// avatars and covers alike. This drives the real background.js through the site
// adapters and asserts the capture, classification and grouping that follows.
//
// Run: node test/douyin.test.js
'use strict';

var assert = require('assert');
var api = require('./_harness').boot();
var Sites = require('../background/sites.js');

var VIDEO_A = 'https://v3-web.douyinvod.com/8d1f8a0e5b/674f1234/video/tos/cn/tos-cn-ve-15/' +
  'oQBAIhQAAQmALXwI4A3q9c/?a=6383&br=3005&mime_type=video_mp4&dy_q=1790000000';
var VIDEO_B = 'https://v26-web.douyinvod.com/abc123/674f5678/video/tos/cn/media-video-avc1.mp4' +
  '?a=6383&br=1500&mime_type=video_mp4';
// Ground truth: copied off a live 抖音 note page (2026-09-19). The synthetic
// fixtures around it mirror this exact shape — without this one, the tests would
// only be proving that my own guess matches my own other guess.
var IMG_REAL = 'https://p3-pc-sign.douyinpic.com/tos-cn-i-0813c001/' +
  'owKywozOEfAaInC9BAhDArAAAJtVNeDtyJRDgy~tplv-dy-aweme-images:q75.webp' +
  '?biz_tag=aweme_images&from=327834062&lk3s=138a59ce&s=PackSourceEnum_SEARCH' +
  '&sc=image&se=false&x-expires=1792339200&x-signature=I7bjZ0U9mDCqgh0BcsghDyeuYgU%3D';
var IMG_1 = 'https://p3-sign.douyinpic.com/tos-cn-i-0813/oQBAIhQAAQmALXwI4A~tplv-dy-aweme-images:q75.webp' +
  '?biz_tag=aweme_images&from=0';
var IMG_2 = 'https://p9-sign.douyinpic.com/tos-cn-i-0813/oQBAIhQBBQmALXwI4B~tplv-dy-aweme-images:q75.webp' +
  '?biz_tag=aweme_images&from=0';
// Same picture as IMG_1 at a different transform — must not double the gallery.
var IMG_1_ALT = 'https://p3-sign.douyinpic.com/tos-cn-i-0813/oQBAIhQAAQmALXwI4A~tplv-dy-aweme-images:q100.webp';
// A note image the DOM scan saw but could not attribute to any note.
var IMG_ORPHAN = 'https://p3-sign.douyinpic.com/tos-cn-i-0813/orphanC1D2E3F4~tplv-dy-aweme-images:q75.webp';
// An avatar lives on the same host as note images; only the transform differs.
var AVATAR = 'https://p3-sign.douyinpic.com/tos-cn-i-0813/abcdef~tplv-dy-resize-walign:100:100.webp' +
  '?biz_tag=aweme_images';
var LIVE_FLV = 'https://pull-flv-l1.douyincdn.com/stage/stream-1234567890_or4.flv' +
  '?expire=1790000000&sign=abcdef';
var LIVE_HLS = 'https://pull-hls-l1.douyincdn.com/stage/stream-1234567890/playlist.m3u8' +
  '?expire=1790000000&sign=abcdef';
var LIVE_PAGE = 'https://live.douyin.com/123456789';

// Ground truth: a 12:48 抖音 video the user copied straight out of the popup
// (2026-09-19). This one is the VIDEO track of a split pair — the page also
// produced a second row the user confirmed was audio-only.
//
// The load-bearing detail: the query says `mime_type=video_mp4` on the video
// track, and 抖音's CDN uses ONE query template, so the audio track carries the
// same `mime_type=video_mp4`. Anything that "reads mime_type and stops" will
// call the audio track a video. See isAudioTrack in sites.js.
var REAL_SPLIT_VIDEO = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' +
  'oglAKk2agAAQ34SvkqiIAzIC0PPriAagvT2AB/media-video-hvc1/' +
  '?a=6383&ch=0&cr=8&dr=0&er=1&lr=default&cd=0%7C0%7C0%7C3&cv=1&br=233&bt=233&cs=4&ds=3' +
  '&mime_type=video_mp4&qs=0&btag=c0000e00038000&cquery=101s_100o&dy_q=1789796786' +
  '&expire=1789885502&ply_type=4&policy=4&signature=ad9230bbddf563effe52d9780df19260' +
  '&tk=webid&fid=83feff0faa71c9be682fc7017500d786';
// 用户没给音频那条的地址（两行复制出来是同一个，见下）。形状按媒体段的命名对称
// 推出来，**查询串整套照抄视频那条 —— 包括 mime_type=video_mp4**。这正是要害：
// 只要还写着 video_mp4，靠 mime_type 判就一定会漏。
var REAL_SPLIT_AUDIO = REAL_SPLIT_VIDEO.replace('/media-video-hvc1/', '/media-audio-und-mp4a/');

// Ground truth #2: a 0:50 clip from the same session. No media-* segment at all
// (path ends at the id) — this one really IS a single muxed file, and the
// popup showed exactly one card. It must stay that way.
var REAL_MUXED = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' +
  'oYDYzCFrIBXqAQE7yf9nAWtAcRey8g7lgYAGFq/' +
  '?a=6383&ch=5&cr=3&dr=0&lr=all&cd=0%7C0%7C0%7C3&cv=1&br=551&bt=551&cs=2&ds=4' +
  '&mime_type=video_mp4&qs=0&btag=c0000e00020000&cquery=101s_100B_100H_100K_100o' +
  '&dy_q=1789797028&expire=1789807878&l=202609191350266E233D48B4F4F4A17BBB' +
  '&ply_type=4&policy=4&signature=8402f07f61a320624368602c60a4f11e&tk=webid' +
  '&fid=83feff0faa71c9be682fc7017500d786';

// 长视频会被拆成两条流：画面一条、声音一条，**两条都在 /video/tos/ 下面**，媒体段
// 不同（media-video-hvc1 / media-audio-*）。扫出来两条都叫「视频」，下下来一条没
// 画面、一条没声音 —— 用户就是这么发现的。
var AUDIO_A = VIDEO_A.replace('mime_type=video_mp4', 'mime_type=audio_mp4');
var AUDIO_B = 'https://v26-web.douyinvod.com/abc123/674f5678/video/tos/cn/media-audio-und-mp4a.mp4' +
  '?a=6383&br=129&mime_type=audio_mp4';
// 没有 mime_type 时靠路径里明写的 audio 兜底
var AUDIO_C = 'https://v26-web.douyinvod.com/abc123/674f5678/video/tos/cn/media-audio-und-mp4a.mp4' +
  '?a=6383&br=129';

// ---------- 1. classification ----------
assert.strictEqual(Sites.classify(VIDEO_A).kind, 'video', 'extension-less 抖音 video path');
assert.strictEqual(Sites.classify(VIDEO_A).muxed, true,
  '抖音 muxes audio+video into one file — no second stream to pair with');
assert.strictEqual(Sites.classify(VIDEO_B).kind, 'video', '.mp4 抖音 video path');

// 音频轨：单看路径跟视频那条分不开，只有 mime_type / 路径里的 audio 说得清
assert.strictEqual(Sites.classify(AUDIO_A).kind, 'audio', 'mime_type=audio_mp4 → 音频轨');
assert.strictEqual(Sites.classify(AUDIO_A).muxed, false, '音频轨不可能"已混流"');
assert.strictEqual(Sites.classify(AUDIO_A).groupId, Sites.classify(VIDEO_A).groupId,
  'mime_type 只在查询里 → 两条流的 groupId 相同，popup 会把它俩配成一个节目');
assert.strictEqual(Sites.classify(AUDIO_B).kind, 'audio', 'mime_type=audio_mp4（DASH 路径）');
assert.strictEqual(Sites.classify(AUDIO_C).kind, 'audio',
  '没有 mime_type 时靠路径里的 media-audio 认出来 —— 否则它会被当成已混流的视频');
assert.strictEqual(Sites.classify(AUDIO_C).muxed, false, '兜底那条也不能说自己混流');
// 视频那条不受影响：mime_type=video_mp4 不能被 audio 规则误伤
assert.strictEqual(Sites.classify(VIDEO_A).kind, 'video', 'video_mp4 仍然是视频');

// 真实地址：分离轨那对。**查询里两条都写着 mime_type=video_mp4** ——
// 只按 mime_type 判就会把音频那条也当成视频（这正是漏掉它的原因）。
assert.strictEqual(Sites.classify(REAL_SPLIT_VIDEO).kind, 'video', 'REAL 分离轨：画面那条');
assert.strictEqual(Sites.classify(REAL_SPLIT_VIDEO).muxed, true,
  '画面那条在"页面上还有没有独立音频流"这件事被确认之前，先按老样子当混流');
assert.strictEqual(Sites.classify(REAL_SPLIT_AUDIO).kind, 'audio',
  'REAL 分离轨：声音那条 —— 查询里同样写着 mime_type=video_mp4，靠路径里的 media-audio 认出来');
assert.strictEqual(Sites.classify(REAL_SPLIT_AUDIO).muxed, false, '音频轨不可能"已混流"');
assert.notStrictEqual(Sites.classify(REAL_SPLIT_AUDIO).groupId, Sites.classify(REAL_SPLIT_VIDEO).groupId,
  '两条的媒体段不同 → groupId 不同，靠 popup 的 pairSplitTracks 配对');

// 真实地址：单文件混流那条（0:50，路径在 id 处就结束，没有 media-* 段）
assert.strictEqual(Sites.classify(REAL_MUXED).kind, 'video', 'REAL 单文件：仍然是视频');
assert.strictEqual(Sites.classify(REAL_MUXED).muxed, true, 'REAL 单文件：确实是混流的，别误伤');
var realImage = Sites.classify(IMG_REAL);
assert.ok(realImage, 'REAL 抖音 note image url must classify (ground truth)');
assert.strictEqual(realImage.kind, 'image', 'REAL note image url');
assert.strictEqual(realImage.groupId, '',
  'the adapter must NOT group images — only the DOM knows which note one belongs to');
assert.strictEqual(realImage.container, 'webp', 'REAL url extension preserved');
assert.strictEqual(Sites.classify(IMG_1).kind, 'image', 'note image');
// 真实批量里出现的另一种路径前缀（-c000-ce 而不是 -c001）。分类不能依赖它。
assert.strictEqual(Sites.classify(
  'https://p3-pc-sign.douyinpic.com/tos-cn-i-0813c000-ce/oYEJPdPBAc8DWA3MWa7IyLBNTtAxAXyiAEliq' +
  '~tplv-dy-aweme-images:q75.webp?biz_tag=aweme_images&from=327834062&s=PackSourceEnum_COLLECTION&sc=image'
).kind, 'image', 'note image under the -ce path prefix variant');
assert.strictEqual(Sites.classify(IMG_2).kind, 'image', 'note image');
// A suffixed transform variant must not silently drop every image.
assert.strictEqual(
  Sites.classify('https://p3-sign.douyinpic.com/tos-cn-i-0813/abc~tplv-dy-aweme-images-v2:q75.webp').kind,
  'image', 'transform suffix variant still recognised');
assert.strictEqual(Sites.classify(AVATAR), null,
  'an avatar on the image host must not be captured as note content');
assert.strictEqual(Sites.classify(LIVE_FLV).live, true, 'live flv recognised');
assert.strictEqual(Sites.classify(LIVE_FLV).kind, 'stream', 'live flv is a stream, not a video');
assert.strictEqual(Sites.classify(LIVE_HLS).live, true, 'live hls recognised');

// ---------- 2. different videos must not collapse into one card ----------
assert.notStrictEqual(Sites.classify(VIDEO_A).groupId, Sites.classify(VIDEO_B).groupId,
  'two different videos are two different cards');

// ---------- 3. capture through the real background.js ----------
api.response(VIDEO_A, { contentType: 'video/mp4', length: 5242880 });
api.response(VIDEO_B, { contentType: 'video/mp4', length: 1048576 });
api.response(IMG_REAL, { contentType: 'image/webp', length: 151552 });
api.response(IMG_1, { contentType: 'image/webp', length: 204800 });
api.response(IMG_2, { contentType: 'image/webp', length: 180224 });
api.response(IMG_1_ALT, { contentType: 'image/webp', length: 409600 });
api.response(AVATAR, { contentType: 'image/webp', length: 4096 });
api.response(LIVE_FLV, { contentType: 'video/x-flv' });

var vid = api.byUrl(VIDEO_A);
assert.ok(vid, '抖音 video captured despite having no media extension on its path');
assert.strictEqual(vid.kind, 'video');
assert.strictEqual(vid.muxed, true, 'muxed flag reaches the popup');
assert.strictEqual(vid.container, 'mp4');
assert.strictEqual(vid.size, 5242880, 'video size recorded');

var img = api.byUrl(IMG_1);
assert.ok(img, '抖音 note image captured despite image/webp content-type');
assert.strictEqual(img.kind, 'image');
assert.strictEqual(img.groupId, '',
  'a network-captured image has no note attribution yet');
assert.ok(!api.byUrl(AVATAR), 'avatar must not be captured');

// ---------- 3b. the DOM scan supplies the grouping the adapter cannot ----------
// This is also the only path that sees memory-cached images: Chrome's webRequest
// never reports them, which is why whole notes came back empty.
var NOTE_A = '7287536831609930798';
var NOTE_B = '7311000000000000000';
api.dom([
  { url: IMG_1, tag: 'img', origin: 'dom-img', noteId: NOTE_A },      // 当前笔记的大图
  { url: IMG_2, tag: 'img', origin: 'dom-img', noteId: NOTE_A },      // 同一篇
  { url: IMG_1_ALT, tag: 'img', origin: 'dom-img', noteId: NOTE_A },  // 同一篇，另一种变换
  { url: IMG_REAL, tag: 'img', origin: 'dom-img', noteId: NOTE_B },   // 另一篇笔记的缩略图
  { url: IMG_ORPHAN, tag: 'img', origin: 'dom-img', noteId: '' }      // 归属不明
]);
assert.strictEqual(api.byUrl(IMG_1).groupId, 'dy:note:' + NOTE_A,
  'a DOM hint upgrades an already-captured image to its note group');
assert.strictEqual(api.byUrl(IMG_2).groupId, 'dy:note:' + NOTE_A, 'same note, same group');
assert.strictEqual(api.byUrl(IMG_1_ALT).groupId, 'dy:note:' + NOTE_A, 'alt transform, same note');
assert.strictEqual(api.byUrl(IMG_REAL).groupId, 'dy:note:' + NOTE_B,
  'a thumbnail of another note keeps its own identity');
assert.strictEqual(api.byUrl(IMG_ORPHAN).groupId, '',
  'an unattributable image stays ungrouped rather than joining the open note');

// Different notes must never merge into one gallery.
assert.notStrictEqual(api.byUrl(IMG_1).groupId, api.byUrl(IMG_REAL).groupId,
  'two notes on one page are two galleries, not one');

var live = api.byUrl(LIVE_FLV);
assert.ok(live, 'live flv captured');
assert.strictEqual(live.live, true);
assert.strictEqual(live.kind, 'stream', 'live flv must not be offered as an ordinary video');

// ---------- 4. gallery assembly (the popup's grouping rules) ----------
// Mirrors popup.js imageKey(): the token before "~tplv-" identifies the picture.
function imageKey(url) {
  var p = new URL(url).pathname;
  var tilde = p.indexOf('~');
  return tilde > 0 ? p.slice(0, tilde) : p;
}
var allImages = api.media().filter(function (m) { return m.kind === 'image'; });
// popup.js only builds a gallery from images that carry a groupId.
var grouped = allImages.filter(function (m) { return !!m.groupId; });

assert.strictEqual(allImages.length, 5, 'every note image url captured, incl. the orphan');
assert.strictEqual(grouped.length, 4, 'the unattributable image stays out of every gallery');

var noteA = grouped.filter(function (m) { return m.groupId === 'dy:note:' + NOTE_A; });
var noteB = grouped.filter(function (m) { return m.groupId === 'dy:note:' + NOTE_B; });
assert.strictEqual(noteA.length, 3, 'the open note has three image responses');
assert.strictEqual(noteB.length, 1, 'the other note has exactly one — it must not bleed in');

var seen = {};
var deduped = noteA.filter(function (im) {
  var k = imageKey(im.url);
  if (seen[k]) return false;
  seen[k] = true;
  return true;
});
assert.strictEqual(deduped.length, 2, 'the alternate transform collapses back to one picture');

// ---------- 5. live page urls must never be treated as media ----------
assert.strictEqual(Sites.classify(LIVE_PAGE), null, 'a live page url is not a media file');

// ---------- 6. 标题可以升级，不能先到先得 ----------
// 真实故障：第一次扫描常赶在弹层正文渲染出来之前 → 拿到兜底名；之后每次扫描
// 拿到的真正文被"先到先得"丢掉，于是文件名永远是那串数字。走真实 background.js。
var LATE_IMG = 'https://p3-sign.douyinpic.com/tos-cn-i-0813/lateNoteXYZ~tplv-dy-aweme-images:q75.webp';
var FALLBACK_NAME = 'douyin_7628139160406176229';
var REAL_TITLE = '跟《牛来》一样，"回报率"逆天的国产片';

api.dom([{ url: LATE_IMG, tag: 'img', origin: 'dom-img', noteId: NOTE_A, pageTitle: FALLBACK_NAME }], 2);
assert.strictEqual(api.byUrl(LATE_IMG, 2).pageTitle, FALLBACK_NAME, '先到的是兜底名');

api.dom([{ url: LATE_IMG, tag: 'img', origin: 'dom-img', noteId: NOTE_A, pageTitle: REAL_TITLE }], 2);
assert.strictEqual(api.byUrl(LATE_IMG, 2).pageTitle, REAL_TITLE,
  '后扫描拿到的真正文必须顶掉先到的兜底名');

api.dom([{ url: LATE_IMG, tag: 'img', origin: 'dom-img', noteId: NOTE_A, pageTitle: 'douyin_999999999' }], 2);
assert.strictEqual(api.byUrl(LATE_IMG, 2).pageTitle, REAL_TITLE,
  '真标题不该被后来的兜底名顶掉');

// ---------- 7. 请求活动：只有**网络**观测算数 ----------
// 判"哪条是这个页面正在放的"全靠这个数组（popup.js 的 heat / betterMain 读它）。
// DOM 扫描每次都会把同一批 URL 重报一遍 —— 那是我们自己制造的心跳，算进去的话
// 每条 URL 看着都像"一直在拉"，判据就废了。
var HIT_URL = 'https://v3-web.douyinvod.com/hitTest/9999/video/tos/cn/hit.mp4';
api.response(HIT_URL, { status: 206, contentType: 'video/mp4', contentRange: 'bytes 0-99/1048576', tabId: 3 });
assert.strictEqual(api.byUrl(HIT_URL, 3).hits.length, 1, '一次网络请求记一次');

api.response(HIT_URL, { status: 206, contentType: 'video/mp4', contentRange: 'bytes 100-199/1048576', tabId: 3 });
var afterNet = api.byUrl(HIT_URL, 3);
assert.strictEqual(afterNet.hits.length, 2, '又拉了一片 → 两次');
assert.strictEqual(afterNet.size, 1048576, '总长仍然只从 Content-Range 来');
assert.strictEqual(afterNet.segmentCount, 2, '分片次数照旧统计');

// 把钟往前拨 5 秒再走 DOM —— 否则前后可能落在同一毫秒，断言就成了废话。
var realNow = Date.now;
Date.now = function () { return realNow() + 5000; };
var netStamp = afterNet.timestamp;
api.dom([{ url: HIT_URL, tag: 'video', origin: 'dom-src' }], 3);
var afterDom = api.byUrl(HIT_URL, 3);
assert.strictEqual(afterDom.hits.length, 2, 'DOM 扫描重报同一条 URL 不算一次请求');
assert.strictEqual(afterDom.timestamp, netStamp, 'DOM 观测不推进"最后一次请求时刻"');
assert.ok(afterDom.domSeen, '但记下"DOM 里见过它"');

// 反面：网络观测必须推进它，否则上面那条断言是假的
api.response(HIT_URL, { status: 206, contentType: 'video/mp4', contentRange: 'bytes 200-299/1048576', tabId: 3 });
assert.ok(api.byUrl(HIT_URL, 3).timestamp > netStamp, '网络观测推进"最后一次请求时刻"');
Date.now = realNow;

// ---------- 8. 响应头能推翻适配器的判断 ----------
// 适配器是从 URL 形状推的，响应头描述的是**字节本身**。CDN 常把音频流标成
// video/mp4（B站也是这样），所以只有 audio/* 这一个方向可信、也够用。
var CT_AUDIO_URL = 'https://v3-web.douyinvod.com/ttt/9999/video/tos/cn/ctTest/?a=1&br=200';
api.response(CT_AUDIO_URL, { contentType: 'audio/mp4', status: 206, contentRange: 'bytes 0-99/9999', tabId: 4 });
var ctItem = api.byUrl(CT_AUDIO_URL, 4);
assert.strictEqual(ctItem.kind, 'audio', 'URL 像视频、但响应头说是音频 → 听响应头的');
assert.strictEqual(ctItem.muxed, false, '音频流不能带"已混流"的说法');

// URL 像视频、响应头也说是视频 —— 照旧
var CT_VIDEO_URL = 'https://v3-web.douyinvod.com/ttt/9999/video/tos/cn/ctVideo/?a=1&br=200';
api.response(CT_VIDEO_URL, { contentType: 'video/mp4', status: 206, contentRange: 'bytes 0-99/9999', tabId: 4 });
assert.strictEqual(api.byUrl(CT_VIDEO_URL, 4).kind, 'video', 'video/* 不改判');

// ---------- 9. 视频 id ↔ 媒体 token 的映射 ----------
// 节目区靠它把范围收窄到"当前这个视频"。token 是从真实网络请求里抄下来的：
// 抖音的画轨和音轨共用同一个 token，所以一个 token 就代表一个视频。
var T = 5;
var AWEME = '7678922799968226598';
var TOKEN = 'oQpCAS0gP2QT7IoiAaTgnIAYgPiBAuAuAaEOq';
var V_URL = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOKEN + '/media-video-hvc1/?mime_type=video_mp4';
var A_URL = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOKEN + '/media-audio-und-mp4a/?mime_type=video_mp4';
// 另一个视频（另一条 feed 里抓到过的 token），用来证明筛选分得开
var OTHER_TOKEN = 'okEAANvfOLXRsJA9zfnqBAFssAYDDEgAANqM6B';
var OTHER_URL = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + OTHER_TOKEN + '/media-video-hvc1/?mime_type=video_mp4';

api.response(V_URL, { status: 206, contentType: 'video/mp4', contentRange: 'bytes 0-99/68000000', tabId: T });
api.response(A_URL, { status: 206, contentType: 'video/mp4', contentRange: 'bytes 0-99/17000000', tabId: T });
api.response(OTHER_URL, { status: 206, contentType: 'video/mp4', contentRange: 'bytes 0-99/30000000', tabId: T });

assert.strictEqual(api.byUrl(V_URL, T).awemeToken, TOKEN, '画轨挂上了它那个 per-aweme 的 token');
assert.strictEqual(api.byUrl(A_URL, T).awemeToken, TOKEN, '音轨共用同一个 token');
assert.strictEqual(api.byUrl(OTHER_URL, T).awemeToken, OTHER_TOKEN, '另一个视频是另一个 token');

api.msg({ action: 'awemeMap', awemeId: AWEME, token: TOKEN }, T);
assert.deepStrictEqual(api.mediaResponse(T).awemeMap, { [TOKEN]: AWEME },
  'getMedia 顺带把映射交给 popup —— 它靠这张表筛节目区');

// 映射表不认识这个 tab 时给空对象，不是 undefined —— popup 直接 Object.keys 它
assert.deepStrictEqual(api.mediaResponse(99).awemeMap, {}, '没建立映射的 tab 给空表');

// 换片要**推**给弹窗，不能让它等下一次轮询 —— 用户刷到下一条就该立刻看到
// （"不需要用户频繁点击清除按钮然后等半天才刷新"）。
var sentBefore = api.sent().length;
api.msg({ action: 'pageInfo', awemeId: AWEME, pageTitle: 'x' }, T);
assert.strictEqual(api.sent().length, sentBefore + 1, '换片 → 推一次');
assert.strictEqual(api.sent()[sentBefore].action, 'contextChanged', '推的是 contextChanged');
assert.strictEqual(api.mediaResponse(T).currentAwemeId, AWEME, 'getMedia 也带上当前视频 id');

// 同一个视频重复报（内容脚本每 500ms 轮询，只要没换就一直报）不许刷屏
var sentAfter = api.sent().length;
api.msg({ action: 'pageInfo', awemeId: AWEME, pageTitle: 'x' }, T);
api.msg({ action: 'pageInfo', awemeId: AWEME, pageTitle: 'x' }, T);
assert.strictEqual(api.sent().length, sentAfter, 'id 没变就不推');

// 记录**不删** —— 预加载的下一条必须留着，删了用户切过去就是空的且永远填不上
assert.strictEqual(api.media(T).length, 3, '换片不删任何记录（预加载的那条还得留着）');

// ---------- 10. 从 feed 响应里解析 视频id ↔ 媒体 token ----------
// 节目区"只留当前这个视频"全靠这张表，所以解析错一个 id 的后果是显示成别的视频、
// 下到的也是别的视频 —— 比不显示还糟。
var Aweme = require('../content/aweme.js');

function feedJson(items) {
  return JSON.stringify({
    status_code: 0,
    aweme_list: items.map(function (it) {
      var o = {
        aweme_id: it.id,
        desc: it.desc || '',
        statistics: { digg_count: 12345, comment_count: 67 }
      };
      if (it.token) {
        o.video = {
          duration: 768000,
          play_addr: {
            uri: 'v0d00fg10000' + it.id,
            url_list: [
              'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + it.token +
                '/media-video-hvc1/?a=6383&br=1106&mime_type=video_mp4',
              'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + it.token +
                '/media-audio-und-mp4a/?a=6383&br=189&mime_type=video_mp4'
            ]
          }
        };
      }
      if (it.pad) o.music = { title: 'x'.repeat(it.pad) };
      return o;
    })
  });
}

var TOK_1 = 'oQpCAS0gP2QT7IoiAaTgnIAYgPiBAuAuAaEOq';
var TOK_2 = 'okEAANvfOLXRsJA9zfnqBAFssAYDDEgAANqM6B';

var parsed = Aweme.parse(feedJson([
  { id: '7678922799968226598', token: TOK_1 },
  { id: '7676534225621478563', token: TOK_2 }
]));
assert.deepStrictEqual(parsed, [
  { id: '7678922799968226598', token: TOK_1 },
  { id: '7676534225621478563', token: TOK_2 }
], '两个视频各拿到自己的 token');

// 要害：**前一条没有播放地址时，不能把后一条的地址算到它头上。**
// 这是"往后截 8000 字找 token"那种写法的必然错误 —— 窗口一跨过 aweme 边界就串了。
var bleed = Aweme.parse(feedJson([
  { id: '1111111111111111111' },                       // 图文帖，没有 video
  { id: '2222222222222222222', token: TOK_2 }
]));
assert.deepStrictEqual(bleed, [{ id: '2222222222222222222', token: TOK_2 }],
  '前一条没有地址就不产出，绝不许把后一条的地址算给它');

// 长对象（bit_rate 数组那种）不能漏 —— 窗口写死长度在这里会失手
var long = Aweme.parse(feedJson([
  { id: '3333333333333333333', token: TOK_1, pad: 20000 }
]));
assert.deepStrictEqual(long, [{ id: '3333333333333333333', token: TOK_1 }],
  '前头垫了两万字的长对象照样找得到');

// 路径前缀还有 `tos-cn-ve-15c000-ce` 这种带后缀的变体 —— 真实请求里抓到的：
//   /video/tos/cn/tos-cn-ve-15c000-ce/o8IoEQEU90WpAKDqWFC0fKtec2yA3Eyweg9lCS/media-video-hvc1/
// 把前缀写成 `tos-cn-ve-\d+/` 会整条漏掉，那些视频永远拿不到 token。
var CE_URL = 'https://v26-web.douyinvod.com/953842849380697426cc2b39e8421e73/6aae5faa/video/tos/cn/' +
  'tos-cn-ve-15c000-ce/o8IoEQEU90WpAKDqWFC0fKtec2yA3Eyweg9lCS/media-video-hvc1/?a=6383&br=3123&mime_type=video_mp4';
assert.strictEqual(Aweme.tokenOf(CE_URL), 'o8IoEQEU90WpAKDqWFC0fKtec2yA3Eyweg9lCS',
  '-ce 前缀变体也要抽得出 token');
assert.strictEqual(Aweme.tokenOf(
  'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOK_1 + '/media-audio-und-mp4a/?a=1'
), TOK_1, '常规前缀');
assert.strictEqual(Aweme.tokenOf('https://x/video/tos/cn/media-video-avc1.mp4'), '',
  '没有 token 段就老实返回空 —— 空表示"不知道"，不是"不属于"');

// 单文件混流那条形状：路径到 token 就结束了，**没有 media-* 段**
var SINGLE_URL = 'https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' +
  'oYDYzCFrIBXqAQE7yf9nAWtAcRey8g7lgYAGFq/?a=6383&br=551&mime_type=video_mp4';
assert.strictEqual(Aweme.tokenOf(SINGLE_URL), 'oYDYzCFrIBXqAQE7yf9nAWtAcRey8g7lgYAGFq',
  '单文件混流那条形状也要抽得出 token');

// 响应里除了媒体地址还有封面、头像、音乐……不能被它们骗到
assert.strictEqual(Aweme.tokenOf(
  'https://p3-pc-sign.douyinpic.com/tos-cn-i-0813c001/owKywozOEfAaInC9BAhDArAAAJtVNeDtyJRDgy~tplv-dy-aweme-images:q75.webp?biz_tag=aweme_images'
), '', '封面图不是媒体地址，抽不出 token');
assert.strictEqual(Aweme.tokenOf('https://www.douyin.com/user/MS4wLjABAAAA-Fvb1A2LSwkdk4sSWwQcrgHMB_'),
  '', '用户主页不是媒体地址');
assert.strictEqual(Aweme.tokenOf(''), '', '空串不抛');

// 烂输入不能抛
assert.deepStrictEqual(Aweme.parse(''), [], '空串');
assert.deepStrictEqual(Aweme.parse(null), [], 'null');
assert.deepStrictEqual(Aweme.parse('{"aweme_id":"123"}'), [], '有 id 没地址');

console.log('所有断言通过 ✔');
console.log('  抖音视频  groupId =', vid.groupId, '| muxed =', vid.muxed);
console.log('  图集      ' + allImages.length + ' 个图片响应 → 当前笔记去重后', deduped.length, '张');
console.log('  归属      当前笔记 ' + noteA.length + ' · 别的笔记 ' + noteB.length + ' · 未归属 ' +
  (allImages.length - grouped.length));
console.log('  头像      已正确排除');
console.log('  直播 FLV  kind =', live.kind, '| live =', live.live);
console.log('  标题升级  兜底名 → 真正文（后到的顶掉先到的），真标题不会被顶回去');
console.log('  请求活动  网络观测记进 hits，DOM 重报不算（判"哪条在播"全靠它）');
console.log('  音视频分离：mime_type=audio_mp4 / 路径里的 audio → 音频轨，不再是"已混流"');

process.exit(0);
