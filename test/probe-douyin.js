// 抖音 pattern probe.
//
//   node test/probe-douyin.js                          # 内置样例
//   node test/probe-douyin.js "<url>" "<url>" ...      # 直接给 url
//   node test/probe-douyin.js --file urls.txt          # 每行一个 url（推荐）
//
// 取 url 列表：F12 → Network → 过滤框输入 douyinpic → 列表里 Ctrl+A →
// 右键 → Copy → Copy URLs → 粘进一个 txt。
'use strict';

var fs = require('fs');
var Sites = require('../background/sites.js');

var FIXTURES = [
  ['视频 · 无扩展名路径（最常见）',
    'https://v3-web.douyinvod.com/8d1f8a0e5b/674f1234/video/tos/cn/tos-cn-ve-15/oQBAIhQAAQmALXwI4A3q9c/?a=6383&br=3005&mime_type=video_mp4'],
  ['视频 · 路径带 .mp4',
    'https://v26-web.douyinvod.com/abc123/674f5678/video/tos/cn/media-video-avc1.mp4?a=6383&mime_type=video_mp4'],
  ['图集 · 笔记图片（应识别为 image）',
    'https://p3-pc-sign.douyinpic.com/tos-cn-i-0813c001/owKywozOEfAaInC9BAhDArAAAJtVNeDtyJRDgy~tplv-dy-aweme-images:q75.webp?biz_tag=aweme_images&sc=image'],
  ['头像（应被排除）',
    'https://p3-sign.douyinpic.com/tos-cn-i-0813/abcdef~tplv-dy-resize-walign:100:100.webp'],
  ['封面（应被排除）',
    'https://p3-sign.douyinpic.com/tos-cn-i-0813/abcdef~tplv-dy-cropcenter:300:400.webp'],
  ['直播 · FLV（无终点，应拒绝下载）',
    'https://pull-flv-l1.douyincdn.com/stage/stream-1234567890_or4.flv?expire=1790000000&sign=abcdef'],
  ['直播 · HLS（无终点，应拒绝下载）',
    'https://pull-hls-l1.douyincdn.com/stage/stream-1234567890/playlist.m3u8?expire=1790000000'],
  ['直播页地址（不是媒体文件）',
    'https://live.douyin.com/123456789']
];

var ANY_TRANSFORM = /~(tplv-[a-z0-9-]+)/i;

function transformOf(url) {
  try { return (ANY_TRANSFORM.exec(new URL(url).pathname) || [])[1] || ''; }
  catch (e) { return ''; }
}

// ---------- input ----------
var argv = process.argv.slice(2);
var cases;

if (!argv.length) {
  cases = FIXTURES;
} else if (argv[0] === '--file') {
  var text;
  try { text = fs.readFileSync(argv[1], 'utf8'); }
  catch (e) { console.error('读不到文件: ' + argv[1]); process.exit(2); }
  cases = text.split(/\r?\n/).map(function (l) { return l.trim(); })
    .filter(function (l) { return l && !/^#/.test(l); })
    .map(function (u) { return [null, u]; });
} else {
  cases = argv.map(function (u) { return [null, u]; });
}

if (!cases.length) { console.log('没有输入。'); process.exit(0); }

// ---------- classify ----------
var counts = { image: 0, video: 0, stream: 0, rejected: 0 };
var rejectedTransforms = {};
var verbose = cases.length <= 20;

cases.forEach(function (c) {
  var label = c[0];
  var url = c[1];
  var r = null;
  try { r = Sites.classify(url); } catch (e) { r = null; }

  var verdict;
  if (r) {
    counts[r.kind] = (counts[r.kind] || 0) + 1;
    verdict = 'kind=' + r.kind +
      (r.muxed ? ' +muxed' : '') +
      (r.live ? ' +live' : '') +
      ' | container=' + (r.container || '-') +
      (r.groupId ? ' | groupId=' + r.groupId : '');
  } else {
    counts.rejected++;
    // Why it was rejected matters more than that it was: an image that trips the
    // whitelist shows its transform name here, which is the thing to fix.
    var t = transformOf(url);
    if (t) rejectedTransforms[t] = (rejectedTransforms[t] || 0) + 1;
    verdict = '未识别' + (t
      ? ' —— 变换名 "' + t + '" 不在白名单'
      : ' —— 路径里没有 tplv- 变换，也非视频/直播');
  }

  if (verbose) {
    if (label) console.log('【' + label + '】');
    console.log('  ' + verdict);
    if (!label) console.log('  ' + url);
    console.log('');
  }
});

// ---------- summary ----------
console.log('===== 汇总 (' + cases.length + ' 条) =====');
console.log('  图片 ' + (counts.image || 0) + ' | 视频 ' + (counts.video || 0) +
  ' | 直播/流 ' + (counts.stream || 0) + ' | 未识别 ' + counts.rejected);

var badTransforms = Object.keys(rejectedTransforms);
if (badTransforms.length) {
  console.log('');
  console.log('被拒绝的变换名（若是笔记图片，这些就是要加进白名单的）:');
  badTransforms.forEach(function (t) {
    console.log('  ' + t + '   ×' + rejectedTransforms[t]);
  });
}

if (!argv.length) {
  console.log('');
  console.log('传入 url 或 --file 可探测真实链接。');
}
