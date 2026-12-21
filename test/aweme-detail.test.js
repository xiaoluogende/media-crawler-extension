// 抖音 feed 响应的解析：正则切 vs JSON 直读。
//
// 2026-12-04 在真实推荐页上测出来的一件事：feed 接口命中了（420KB），但老解析器
// 只切出 4 对 aweme_id↔token，而**当前正在播的那条不在里面**。于是归属全线失效，
// 下载到的资源牛头不对马嘴。
//
// 根因：老解析在**原始文本**上跑正则，而 JSON 里斜杠经常被转义成 `\/`：
//   "url_list":["https:\/\/v11-web-prime.douyinvod.com\/video\/tos\/..."]
// 正则 `https?:\/\/` 要求字面量 `://`，遇到 `:\/\/` 就断了 —— 那一整条 aweme
// 静默丢掉，不报错、不提示，只是"少了几条"。
//
// 本文件把两件事同时钉住：老解析在转义文本上确实会漏（所以不能靠它），
// 新解析能完整取出 id / 文案 / 地址 / 时长 / 图集。
//
// Run: node test/aweme-detail.test.js
'use strict';

var assert = require('assert');
var A = require('../content/aweme.js');

var TOK = 'oQA1Ri3fDgAvuSx6AgFAD89HqBfdrAAIEwgnAE';
var VID = 'https://v11-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOK + '/media-video-hvc1/?a=6383&br=987';
var AUD = 'https://v11-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOK + '/media-audio-und-mp4a/?a=6383';

// 真实响应里的形状：斜杠被转义，外层包 data.aweme_list
var RAW = JSON.stringify({
  status_code: 0,
  data: {
    aweme_list: [{
      aweme_id: '7715319971236072704',
      desc: '震惊瘫坐，核弹爆炸 #影视 #解说',
      video: {
        duration: 25000,
        play_addr: { url_list: [VID, AUD] }
      }
    }]
  }
});
// JSON.stringify 不会转义斜杠，手动造一份"真·转义"的文本
var ESCAPED = RAW.replace(/\//g, '\\/');

// ---------- 1. 老解析在转义文本上会漏 ----------
// 这一条是"为什么必须换解析方式"的证据，不是新功能。
assert.strictEqual(A.parse(ESCAPED).length, 0,
  '正则切 JSON 遇到 \\/ 转义就整条丢掉 —— 这就是当前视频不在映射里的原因');
assert.strictEqual(A.parse(RAW).length, 1, '未转义时老解析能出结果（所以问题是间歇性的）');

// ---------- 2. JSON 直读：转义与否都一样 ----------
[['未转义', RAW], ['转义', ESCAPED]].forEach(function (pair) {
  var list = A.parseDetail(pair[1]);
  assert.strictEqual(list.length, 1, pair[0] + '：应解析出 1 条');
  var d = list[0];
  assert.strictEqual(d.id, '7715319971236072704', pair[0] + '：aweme_id');
  assert.strictEqual(d.desc, '震惊瘫坐，核弹爆炸 #影视 #解说', pair[0] + '：文案（标题就用它）');
  assert.strictEqual(d.duration, 25000, pair[0] + '：时长');
  assert.strictEqual(d.urls.length, 2, pair[0] + '：两条地址');
  assert.ok(d.urls[0].indexOf('https://v11-web-prime') === 0, pair[0] + '：地址已还原成正常 URL');
  assert.strictEqual(d.token, TOK, pair[0] + '：token 抽得出来（归属靠它）');
});

// ---------- 3. 图集：images[] 每张取第一档 ----------
var GAL = JSON.stringify({
  aweme_list: [{
    aweme_id: '7700000000000000001',
    desc: '今天的画',
    images: [
      { url_list: ['https://p3-pc-sign.douyinpic.com/a~tplv-dy-aweme-images:q75.webp'] },
      { url_list: ['https://p3-pc-sign.douyinpic.com/b~tplv-dy-aweme-images:q75.webp'] }
    ]
  }]
});
var g = A.parseDetail(GAL);
assert.strictEqual(g.length, 1);
assert.strictEqual(g[0].images.length, 2, '图集两张都取到');
assert.strictEqual(g[0].urls.length, 0, '纯图集没有视频地址');

// ---------- 4. 地址只在 bit_rate[] 里时也要取到 ----------
var BR = JSON.stringify({
  aweme_list: [{
    aweme_id: '7700000000000000002',
    desc: '多清晰度',
    video: {
      bit_rate: [
        { play_addr: { url_list: ['https://v11-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/' + TOK + '/media-video-hvc1/'] } }
      ]
    }
  }]
});
var b = A.parseDetail(BR);
assert.strictEqual(b.length, 1);
assert.strictEqual(b[0].urls.length, 1, 'bit_rate 里的地址要能兜底取到');

// ---------- 5. 边界 ----------
assert.deepStrictEqual(A.parseDetail('not json'), [], '不是 JSON → 空数组，不抛');
assert.deepStrictEqual(A.parseDetail(''), [], '空串 → 空数组');
assert.deepStrictEqual(A.parseDetail('{"data":{}}'), [], '没有 aweme 对象 → 空数组');

// 同一个响应里重复出现（比如推荐位再挂一次）只算一条
var DUP = JSON.stringify({
  aweme_list: [
    { aweme_id: '7700000000000000003', desc: 'A', video: { play_addr: { url_list: [VID] } } },
    { aweme_id: '7700000000000000003', desc: 'A', video: { play_addr: { url_list: [VID] } } }
  ]
});
assert.strictEqual(A.parseDetail(DUP).length, 1, '同一个 aweme_id 去重');

// ---------- 6. 准确字节数 ----------
// 下载端靠它判断"下完了没有"。没有它的时候 expectedSize 是 0，于是"不管拿回多少
// 字节都算完成" —— 表现就是无论多大的视频都 1 秒下好，存下来是残片。
var SIZED = JSON.stringify({
  aweme_list: [{
    aweme_id: '7700000000000000010', desc: '有大小',
    video: { play_addr: { url_list: [VID], data_size: 1234567 } }
  }]
});
assert.strictEqual(A.parseDetail(SIZED)[0].size, 1234567, 'play_addr.data_size 要解析出来');

var SIZED2 = JSON.stringify({
  aweme_list: [{
    aweme_id: '7700000000000000011', desc: '外层大小',
    video: { data_size: 7654321, play_addr: { url_list: [VID] } }
  }]
});
assert.strictEqual(A.parseDetail(SIZED2)[0].size, 7654321, 'video.data_size 也能兜底');

// ---------- 7. 直链优先 ----------
// url_list 里偶尔混着 `www.douyin.com/aweme/v1/play/?video_id=…` 这种跳转接口。
// 拿它去 fetch 会拿到一个网页（实测存下来叫 www.douyin.com.txt），不是视频。
var MIXED = JSON.stringify({
  aweme_list: [{
    aweme_id: '7700000000000000012', desc: '混了跳转接口',
    video: {
      play_addr: {
        url_list: ['https://www.douyin.com/aweme/v1/play/?video_id=v0200fg10000', VID]
      }
    }
  }]
});
var mixedUrls = A.parseDetail(MIXED)[0].urls;
assert.strictEqual(mixedUrls.length, 1, '跳转接口要直接过滤掉（拿回来是网页，不是视频）');
assert.ok(mixedUrls[0].indexOf('/video/tos/') !== -1, '只留 CDN 直链');
assert.ok(!/aweme\/v1\/play/.test(mixedUrls.join(' ')), '跳转接口不能留在下载地址里');
assert.strictEqual(A.isAdmittedUrl('https://www.douyin.com/aweme/v1/play/?video_id=x'), false, '跳转接口不准入');
assert.strictEqual(A.isAdmittedUrl('https://www.douyin.com/video/7700000000000000012'), false, '视频页面地址不准入');
assert.strictEqual(A.isAdmittedUrl('https://v26-web-prime.douyinvod.com/video/tos/cn/tos-cn-ve-15/TOKEN12345678901234567890/?a=1'), true, 'CDN 直链准入');
assert.strictEqual(A.isAdmittedUrl('javascript:alert(1)'), false, '非 http(s) 不准入');
assert.strictEqual(A.isAdmittedUrl('not a url'), false, '解析不了的地址不准入');

// ---------- 8. 首屏 RENDER_DATA：URL 编码的 JSON ----------
// 实测推荐页整页刷新后 feedHits=0 而 ssr=true —— 首屏那批视频不走接口，是服务端
// 直接渲染进 <script id="RENDER_DATA"> 的。内容是 encodeURIComponent 过的 JSON，
// 解一次码就能喂同一个解析器（它是通用遍历，不关心外层是什么）。
var SSR = encodeURIComponent(JSON.stringify({
  app: {
    videoDetail: {
      aweme_id: '7700000000000000009',
      desc: '首屏视频 #推荐',
      video: { duration: 15000, play_addr: { url_list: [VID] } }
    }
  }
}));
var s = A.parseDetail(decodeURIComponent(SSR));
assert.strictEqual(s.length, 1, '首屏数据块解出来能解析');
assert.strictEqual(s[0].id, '7700000000000000009');
assert.strictEqual(s[0].desc, '首屏视频 #推荐');
assert.strictEqual(s[0].token, TOK, '首屏这条也能抽出 token');

console.log('所有断言通过 ✔');
console.log('  正则切 JSON 遇到 \\/ 转义会整条丢掉 —— 这就是"当前视频不在映射里"的根因');
console.log('  JSON 直读：id / 文案 / 地址 / 时长 / 图集 一次拿全，转义与否都不影响');
console.log('  bit_rate 里才有地址的也能兜底取到');
console.log('  首屏 RENDER_DATA（URL 编码的 JSON）解一次码就能喂同一个解析器');
process.exit(0);
