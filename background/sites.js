// Site adapters — per-site url shaping the generic sniffer cannot infer.
//
// The generic detector reads a url's file extension. 抖音's CDN is built the
// opposite way: the path carries no extension at all and the file identity
// lives entirely in the query string, so every path-derived guess (container,
// kind, grouping) comes out empty or wrong.
//
// UMD so the same file runs as an MV3 service-worker importScripts() target and
// as a plain CommonJS module under the Node tests.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SiteAdapters = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DOUYIN_VIDEO_HOSTS = /(?:^|\.)(douyinvod\.com|douyin\.com|snssdk\.com|ixigua\.com)$/i;
  var DOUYIN_IMAGE_HOSTS = /(?:^|\.)(douyinpic\.com|douyincdn\.com)$/i;
  // Live pull edges. 抖音 never serves VOD as FLV, so a `.flv` here is always a
  // live stream; `.m3u8` only counts when it sits on a pull-* edge host.
  var DOUYIN_LIVE_HOSTS = /(?:^|\.)(douyincdn\.com|douyinvod\.com)$/i;

  // 抖音 hands out note images, avatars, covers and emoji stickers from the SAME
  // host, and a note page loads dozens of avatars/covers. Only the transform
  // segment separates them.
  //
  // This is a WHITELIST on purpose: the transform space is large and
  // undocumented, so "accept unless it looks like an avatar" would leak UI
  // chrome into the gallery the moment a new transform appears. Matching the
  // note-image transform positively fails closed instead.
  //
  // Verified 2026-09-19 against a live note page:
  //   https://p3-pc-sign.douyinpic.com/tos-cn-i-0813c001/<token>~tplv-dy-aweme-images:q75.webp
  // That url is kept as a fixture in test/douyin.test.js. If 抖音 ever renames
  // the transform the gallery goes empty (fail-closed) rather than filling with
  // avatars — update this line and the fixture together.
  // Prefix, not an exact match: a suffix like "…-v2" must not silently drop
  // every image, and it still rejects "tplv-dy-resize-walign" / "-cropcenter".
  var NOTE_IMAGE_TRANSFORM = /^tplv-dy-aweme-images(?:$|-)/i;
  var ANY_TRANSFORM = /~(tplv-[a-z0-9-]+)/i;
  // Fallback marker for urls that carry no transform segment at all.
  var NOTE_IMAGE_BIZ_TAG = /(?:^|[?&])biz_tag=aweme_images(?:&|$)/i;

  // A video CDN url for 抖音 web. Two shapes are in the wild: with a `.mp4` on
  // the path, and with no extension at all (`…/video/tos/cn/tos-cn-ve-15/<id>/`).
  var VIDEO_PATH_FEATURE = /\/video\/tos\/|mime_type=video_mp4/i;
  var VIDEO_EXT = /\.(?:mp4|m4v|mov)(?:\?|$)/i;

  // 抖音对长视频会把音、视频拆成两条流，两条**都挂在 /video/tos/ 下面**，路径一模
  // 一样，只有查询里的 mime_type 说明这条是画面还是声音。视频侧已知是
  // mime_type=video_mp4（上面那行），音频侧对称地写成 audio*。
  //
  // 不先判它的话，音频那条会命中下面的 isDouyinVideo → 被当成"已混流的视频"：
  // 卡片上写着「视频 + 音频（已混流）」，下下来却没有声音。
  var MIME_TYPE = /[?&]mime_type=([a-z0-9_]+)/i;
  // 路径里的媒体段明写了 audio（media-audio-und-mp4a 这种），跟 media-video-hvc1 对称。
  var AUDIO_PATH_MARKER = /(?:^|[/_-])audio(?:[/_-]|$)/i;

  // **路径必须先看，mime_type 只能兜底。**
  //
  // 踩过的坑：原来写成"有 mime_type 就按它定、没有才看路径"，于是音频那条被漏了。
  // 抖音 CDN 的查询串是一套**模板** —— 实测抓下来的视频地址写着
  // `…&mime_type=video_mp4&…`，而音频那条用的是同一套模板，**也照样写着
  // mime_type=video_mp4**。一看到它就 return，路径里明明白白写着的 media-audio-*
  // 就再也看不到了，音频轨于是又被打成"已混流的视频"。
  function isAudioTrack(u) {
    if (AUDIO_PATH_MARKER.test(u.pathname)) return true;
    var m = MIME_TYPE.exec(u.search);
    return !!m && /^audio/i.test(m[1]);
  }

  // Live pull streams (抖音直播) never end.
  function isDouyinLive(u) {
    if (!DOUYIN_LIVE_HOSTS.test(u.hostname)) return false;
    if (/\.flv(?:\?|$)/i.test(u.pathname)) return true;
    return /\.m3u8(?:\?|$)/i.test(u.pathname) && /^pull-/.test(u.hostname);
  }

  function parse(url) {
    try { return new URL(url); } catch (e) { return null; }
  }

  function isDouyinVideo(u) {
    if (!DOUYIN_VIDEO_HOSTS.test(u.hostname)) return false;
    if (VIDEO_PATH_FEATURE.test(u.pathname + u.search)) return true;
    return VIDEO_EXT.test(u.pathname);
  }

  function isDouyinImage(u) {
    if (!DOUYIN_IMAGE_HOSTS.test(u.hostname)) return false;
    var transform = ANY_TRANSFORM.exec(u.pathname);
    // A transform that is not the note-image one means UI chrome — an avatar,
    // a cover or a sticker — however the query is tagged.
    if (transform) return NOTE_IMAGE_TRANSFORM.test(transform[1]);
    return NOTE_IMAGE_BIZ_TAG.test(u.search);
  }

  // 抖音's player muxes audio and video into ONE mp4 — there is no second stream
  // to pair with, so the Bilibili-style 完整视频/仅视频/仅音频 card is meaningless.
  function classify(url, contentType) {
    var u = parse(url);
    if (!u) return null;
    var ct = String(contentType || '').toLowerCase();

    // Most specific shape first — a live pull must never be offered as an
    // ordinary download, it has no end.
    if (isDouyinLive(u)) {
      return {
        site: 'douyin',
        kind: 'stream',
        groupId: '',
        container: /\.flv(?:\?|$)/i.test(u.pathname) ? 'flv' : 'hls',
        quality: '',
        muxed: false,
        live: true
      };
    }

    if (isDouyinImage(u)) {
      return {
        site: 'douyin',
        kind: 'image',
        // Deliberately ungrouped. A feed or search page renders dozens of notes
        // side by side and their thumbnails are indistinguishable from the open
        // note's images in the url — only the DOM position says which note an
        // image belongs to, so the content script assigns the group and this
        // value stays empty for images it never saw.
        groupId: '',
        container: imageExt(u),
        quality: '',
        muxed: false,
        live: false
      };
    }

    // 音频轨必须排在视频前面判 —— 它同样落在 /video/tos/ 下，单看路径两条分不开。
    // 见 isAudioTrack 上的注释。限定在视频域名上：图片域名下也有带 "audio" 的路径。
    if (DOUYIN_VIDEO_HOSTS.test(u.hostname) && isAudioTrack(u)) {
      return {
        site: 'douyin',
        kind: 'audio',
        // 路径跟视频那条一样时，popup 的 groupId 配对会把它俩配成一个节目。
        groupId: 'dy:' + u.pathname,
        container: 'mp4',
        quality: '',
        muxed: false,
        live: false
      };
    }

    if (isDouyinVideo(u) && !/^image\//.test(ct)) {
      return {
        site: 'douyin',
        kind: 'video',
        // Path alone identifies the video: quality variants live in the query.
        groupId: 'dy:' + u.pathname,
        container: 'mp4',
        quality: '',
        muxed: true,
        live: false
      };
    }

    return null;
  }

  function imageExt(u) {
    var m = /\.([a-z0-9]{2,4})(?:\?|$)/i.exec(u.pathname);
    if (m && /^(webp|jpe?g|png|avif|gif|heic)$/i.test(m[1])) return m[1].toLowerCase();
    return 'jpg';
  }

  // A site-specific url that is worth capturing even though its path has no
  // media extension and its Content-Type ("image/webp") is outside the audio/
  // video set the generic gate accepts.
  function isKnown(url, contentType) {
    return classify(url, contentType) !== null;
  }

  return { classify: classify, isKnown: isKnown };
});
