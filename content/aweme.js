// 从抖音 feed 接口的响应里取出「视频 id ↔ 媒体地址里的 token」。
//
// 为什么需要它：推荐流的媒体地址带一个 per-aweme 的 token（画轨音轨共用），而 DOM 里
// 只有当前视频的 aweme id，**两者推不出彼此**（实测 token 解 base64 是 28 字节二进制，
// 不是 id 的编码；整份 HTML 里也搜不到任何媒体 token）。同时含这两样东西的只有 feed
// 接口的响应 —— 页面**已经收到**的那一份，只读。
//
// UMD：MAIN world 脚本没有 importScripts，所以挂在 window 上给 content_main.js 用；
// Node 测试 require 同一份 —— 别在两边各写一套正则。
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AwemeMap = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 抖音媒体路径的标记。它把"真媒体地址"跟响应里其他一堆 http 串（封面、头像、
  // 音乐、分享链接…）分开 —— 没有这道闸，下面"取最后一段"的兜底会把某张封面的
  // 长文件名当成 token，然后整个节目区就筛到别的视频上去了。
  var MEDIA_PATH = /\/video\/tos\//i;
  // token 没有固定前缀，只有形状：一长串字母数字。
  var TOKENISH = /^[A-Za-z0-9]{20,}$/;
  var MEDIA_SEG = /^media-[a-z0-9-]+$/i;

  // 每个 aweme 对象都以 "aweme_id":" 开头 —— 拿它当切分点。
  var SPLIT = /"aweme_id"\s*:\s*"/;
  var ID = /^(\d{15,25})/;
  var URL_IN_TEXT = /https?:\/\/[^"\\]+/g;

  // 一条媒体地址属于哪个视频。抽不出来就返回空（表示"不知道"，不是"不属于"）。
  //
  // **不能拿前缀来认**：实测路径前缀有 `tos-cn-ve-15` 和 `tos-cn-ve-15c000-ce` 两种，
  // 写死哪一种都会整类漏掉。两种地址形状也都要认：
  //   分离轨  …/video/tos/cn/tos-cn-ve-15/<TOKEN>/media-video-hvc1/?…
  //   单文件  …/video/tos/cn/tos-cn-ve-15/<TOKEN>/?…          ← 没有 media-* 段
  function tokenOf(url) {
    var path = String(url || '').split('?')[0].split('#')[0];
    if (!MEDIA_PATH.test(path)) return '';
    var segs = path.split('/').filter(Boolean);
    // 分离轨：紧挨着 media-* 段的前一段就是 token
    for (var i = 0; i < segs.length - 1; i++) {
      if (MEDIA_SEG.test(segs[i + 1]) && TOKENISH.test(segs[i])) return segs[i];
    }
    // 单文件混流：没有 media-* 段，token 就是最后一段
    var last = segs[segs.length - 1] || '';
    return TOKENISH.test(last) ? last : '';
  }

  // 媒体地址准入检查（下载卡片只收真正能下到字节的地址）。
  //
  // 抖音返回的地址里混着两类东西：
  //   - 真媒体：CDN 上的 /video/tos/... 或已知 CDN 主机上的媒体文件；
  //   - 跳转接口 / 页面：www.douyin.com/aweme/v1/play/?video_id=…、/aweme/v1/web/…
  //     这类地址拿回来是网页（HTML/JSON），交给浏览器下载就是 标题.txt。
  // 排序（把 CDN 排前面）不等于过滤 —— 只剩跳转接口时照样会选中它，所以必须显式拒绝。
  var JUMP_API = /\/aweme\/v\d+\/(?:play|web)\b/i;
  var MEDIA_EXT = /\.(?:mp4|m4v|mov|m4s|webm|mp3|m4a|aac|flac|ogg|wav)(?:\?|$)/i;
  var DOUYIN_CDN = /(?:^|\.)(?:douyinvod\.com|douyinpic\.com|byteimg\.com|amemv\.com)$/i;
  var DOUYIN_PAGE_HOST = /(?:^|\.)douyin\.com$/i;

  function isAdmittedUrl(raw) {
    if (!raw) return false;
    var u;
    try { u = new URL(String(raw)); } catch (e) { return false; }
    if (!/^https?:$/.test(u.protocol)) return false;
    if (JUMP_API.test(u.pathname)) return false;
    if (MEDIA_PATH.test(u.pathname)) return true;
    // 抖音网页主机上非 /video/tos/ 的地址一律不是媒体直链（页面、接口、跳转）
    if (DOUYIN_PAGE_HOST.test(u.hostname)) return false;
    return DOUYIN_CDN.test(u.hostname) && MEDIA_EXT.test(u.pathname);
  }

  // 按 "aweme_id" 把响应切成一段段，**每一段的边界就是下一个 aweme 的开头**。
  //
  // 边界是必须的，不是讲究：早先写的是"从 aweme_id 往后截 8000 字找 token"，
  // 那是一个猜的窗口 —— 太短会漏掉长对象（带 bit_rate 数组的 aweme 轻松超过 8000
  // 字），太长就会把**下一个视频**的地址算到这一个头上。而对错一个 id 的后果是
  // 节目区显示成别的视频、下到的也是别的视频，比不显示还糟。
  function parse(text, max) {
    var out = [];
    if (!text || typeof text !== 'string') return out;
    var limit = max || 40;
    var parts = text.split(SPLIT);
    for (var i = 1; i < parts.length && out.length < limit; i++) {
      var idm = ID.exec(parts[i]);
      if (!idm) continue;
      URL_IN_TEXT.lastIndex = 0;
      var u, token = '';
      while ((u = URL_IN_TEXT.exec(parts[i]))) {
        token = tokenOf(u[0]);
        if (token) break;
      }
      if (token) out.push({ id: idm[1], token: token });
    }
    return out;
  }

  // ---------------------------------------------------------------
  // 直读：JSON.parse 整个 feed 响应，按对象取字段
  // ---------------------------------------------------------------
  //
  // 上面 parse() 那套是**在原始文本上切**：按 `"aweme_id":"` 分段，再在每段里找
  // 第一个媒体地址。它是能用的，但有两个躲不掉的坑（2026-12-04 实测踩到）：
  //
  //   1. JSON 里斜杠经常被转义成 `\/`，正则 `https?:\/\/` 匹配不到 —— 那一整条
  //      aweme 就静默丢掉。实测 420KB 的响应只切出 4 对，**当前正在播的那条不在
  //      里面**，归属于是全线失效（下载到的资源牛头不对马嘴）。
  //   2. 靠"第一段里第一个 /video/tos/ 地址"猜归属，字段顺序一变就猜错。
  //
  // 解析成对象之后这两个问题都不存在：desc 和 play_addr 是**同一个对象**的两个
  // 字段，物理上不可能对不上。所以只要能 parse，就优先走这条路。
  //
  // 不写死路径：抖音的响应外层包着 data / aweme_list，版本之间会变。这里做通用
  // 遍历，找"带 aweme_id 且带 video 或 images 的对象" —— 形状变了也照样找得到。
  function urlsOf(addr) {
    var out = [];
    var list = (addr && (addr.url_list || addr.urlList)) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i]) out.push(String(list[i]));
    }
    return out;
  }

  // 收集 video 对象里所有 /video/tos/ 媒体地址（play_addr / play_addr_h264 /
  // play_addr_265 / bit_rate[].play_addr / 分离轨 audio 等）。只用来抽 token 做
  // 身份映射 —— 播放器实际拉的 DASH 轨（media-video-hvc1 / media-audio-und-mp）
  // 的 token 和它们同源，映射到 aweme_id 后才能精确归属到当前视频。
  function collectTosUrls(node, out, seen, depth) {
    if (!node || depth > 5 || out.length >= 24) return;
    if (typeof node === 'string') {
      if (/\/video\/tos\//i.test(node) && isAdmittedUrl(node) && !seen[node]) {
        seen[node] = 1;
        out.push(node);
      }
      return;
    }
    if (Object.prototype.toString.call(node) === '[object Array]') {
      for (var i = 0; i < node.length; i++) collectTosUrls(node[i], out, seen, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;
    for (var k in node) {
      if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
      if (k === 'cover' || k === 'origin_cover' || k === 'dynamic_cover' || k === 'animated_cover') continue;
      collectTosUrls(node[k], out, seen, depth + 1);
    }
  }

  function detailOf(o) {
    var v = o.video || {};
    var urls = urlsOf(v.play_addr || v.playAddr);
    // 有些响应只在 bit_rate[] 里给地址（多清晰度），取第一档
    if (!urls.length) {
      var br = v.bit_rate || v.bitRate || [];
      for (var i = 0; i < br.length && !urls.length; i++) {
        urls = urlsOf(br[i].play_addr || br[i].playAddr);
      }
    }
    // 所有媒体地址（含 bit_rate 的各清晰度、分离轨）只用来抽 token
    var allUrls = [];
    var seenU = {};
    collectTosUrls(v, allUrls, seenU, 0);
    var images = [];
    if (Object.prototype.toString.call(o.images) === '[object Array]') {
      for (var k = 0; k < o.images.length; k++) {
        var u = urlsOf(o.images[k])[0];
        if (u) images.push(u);
      }
    }
    // **直链优先**：url_list 里偶尔混着 `www.douyin.com/aweme/v1/play/?video_id=…`
    // 这种跳转接口。拿它去 fetch 会拿到一个网页（实测存下来叫 www.douyin.com.txt），
    // 而不是视频。把带 /video/tos/ 的排到前面，其余留作最后手段。
    // 准入过滤：跳转接口 / 页面地址一律不要（排序救不了"只剩跳转接口"的情况）。
    urls = urls.filter(isAdmittedUrl);
    urls.sort(function (a, b) {
      var ra = /\/video\/tos\//i.test(a) ? 0 : 1;
      var rb = /\/video\/tos\//i.test(b) ? 0 : 1;
      return ra - rb;
    });
    var token = '';
    for (var t = 0; t < urls.length && !token; t++) token = tokenOf(urls[t]);
    // 这个 aweme 的全部 token（play_addr 单文件 + bit_rate/DASH 轨共用/各自的 token）
    var tokens = [];
    var seenTok = {};
    function addTok(u) {
      var tk = tokenOf(u);
      if (tk && !seenTok[tk]) { seenTok[tk] = 1; tokens.push(tk); }
    }
    for (var ui = 0; ui < urls.length; ui++) addTok(urls[ui]);
    for (var ai = 0; ai < allUrls.length; ai++) addTok(allUrls[ai]);
    if (!token && tokens.length) token = tokens[0];
    // 准确字节数。下载那边靠它判断"下完了没有"——没有它就会把第一个分片
    // 当成整个文件（实测：无论多大的视频都 1 秒"下好"，存下来是残片）。
    var pa = v.play_addr || v.playAddr || {};
    var size = pa.data_size || pa.dataSize || v.data_size || v.dataSize || 0;
    return {
      id: String(o.aweme_id || ''),
      desc: String(o.desc == null ? '' : o.desc),
      duration: v.duration || 0,
      size: size,
      urls: urls.slice(0, 4),
      tokens: tokens,
      images: images,
      token: token
    };
  }

  // 直接吃已经解析好的对象。页面自己会调 response.json()，我们在那里接一手 ——
  // 不 clone、不重发、不额外读一次流，拿到的就是页面刚解析出来的那一份。
  function parseDetailObject(root, max) {
    var out = [];
    var seen = {};
    var limit = max || 60;
    // 节点预算：feed 响应动辄 400KB+，正常也就一两万个节点。给个上限是为了
    // 遇到畸形/超大响应时不至于把主线程拖住 —— 找够 limit 条或走完预算就停。
    var budget = 40000;

    function walk(node, depth) {
      if (!node || depth > 8 || out.length >= limit) return;
      if (--budget < 0) return;
      if (Object.prototype.toString.call(node) === '[object Array]') {
        for (var i = 0; i < node.length; i++) walk(node[i], depth + 1);
        return;
      }
      if (typeof node !== 'object') return;
      if (node.aweme_id && (node.video || node.images)) {
        var d = detailOf(node);
        if (d.id && !seen[d.id]) {
          seen[d.id] = 1;
          out.push(d);
        }
      }
      for (var k in node) {
        if (Object.prototype.hasOwnProperty.call(node, k)) walk(node[k], depth + 1);
      }
    }

    walk(root, 0);
    return out;
  }

  function parseDetail(text, max) {
    var root;
    try { root = JSON.parse(text); } catch (e) { return []; }
    return parseDetailObject(root, max);
  }

  return {
    parse: parse,
    parseDetail: parseDetail,
    parseDetailObject: parseDetailObject,
    tokenOf: tokenOf,
    isAdmittedUrl: isAdmittedUrl
  };
});
