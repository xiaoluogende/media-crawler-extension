// Media Crawler — MAIN world script
// Runs in the page's own JS context: full access to cookies/Referer, so CDN
// requests behave exactly like the player's.
//  1. Notifies the isolated content script of media requests (fetch/XHR).
//  2. Fetches media bytes on demand with progress events.
//  3. Saves Blobs via <a download> and provides a navigation fallback.
(function () {
  'use strict';

  var TYPE = '__MC_TYPE__';
  var MEDIA_EXT = /\.(mp4|webm|mkv|avi|mov|flv|wmv|m4v|m4s|mp4s|mp3|wav|ogg|flac|aac|wma|m4a|opus|mid|midi|oga|weba|3gp|ts|m3u8|mpd|ism|f4v|f4a)(\?.*)?$/i;

  function isMediaUrl(u) {
    if (!u) return false;
    try { return MEDIA_EXT.test(new URL(u, location.href).pathname); }
    catch (e) { return MEDIA_EXT.test(String(u)); }
  }

  function post(data, transfer) {
    try { window.postMessage(data, '*', transfer || []); } catch (e) {}
  }

  function notify(url, method, contentType) {
    dyStats.notified++;
    post({ TYPE: TYPE, __MC_TYPE__: 'MC_MEDIA', url: url, method: method, contentType: contentType || '' });
  }

  // --- 视频 id ↔ 媒体地址 的对应关系（只读） ---
  //
  // 抖音推荐流的 DOM 里有当前视频的 id（[data-e2e="feed-active-video"][data-e2e-vid]），
  // 但媒体地址里只有一个 per-aweme 的 token，两者推不出彼此（实测：token 解 base64 是
  // 28 字节二进制，不是 id 的编码；整个 HTML 里也搜不到任何媒体 token）。
  //
  // 同时含这两样东西的只有 feed 接口的响应 —— 页面**已经收到**的那一份。这里只是读它，
  // 不构造请求、不改响应。实测 /aweme/v1/web/tab/feed/ 的 505KB 响应里，每个 aweme
  // 对象同时带 aweme_id 和它的播放地址（同一 token 下 video/audio 两条轨）。
  // 实测 2026-12-04 的 apiUrls 里同时有这两条：
  //   /aweme/v1/web/tab/feed/      ← 下滑到下一批
  //   /aweme/v2/web/module/feed/   ← 之前完全漏了（正则只写了 v1），首屏那批很可能是它给的
  // 所以版本号和 module/feed 都要认。
  // 实测（2026-12-04）光认 feed 是不够的：推荐流里滑到的**合集/剧集**（第97集那种）
  // 数据来自 aweme/detail 或 mix/aweme，推荐流的响应里根本没有它 ——
  // 于是当前视频永远没有映射，归属只能靠时间猜，猜错就把别的视频的音轨洗成当前标题。
  var FEED_API = /\/aweme\/v[12]\/web\/(?:tab\/feed|module\/feed|feed|aweme\/detail|mix\/aweme|aweme\/related|related)\//;

  // --- 抖音诊断面板（阶段 0，临时） ---
  //
  // 抖音的媒体是 MSE + **Worker 里拉的**：实测一个推荐页 document 的
  // performance 里有 250 条资源、媒体 0 条，而 <video>.src 是 blob:。
  // resource timing 记在发起请求的那个全局作用域上，Worker 有自己的一份 ——
  // 所以「页面到底请求过哪些媒体」在 document 这边永远看不到。
  //
  // 那就只能看我们自己的 hook：feed 接口命中没有、响应多大、解析出几对 id↔token。
  // 默认不显示，localStorage.__mcDyDebug = '1' 之后才贴到页面上。
  var DY_MEDIA_HINT = /\/video\/tos\/|mime_type=|\.m4s|\.mp4/i;
  var dyStats = {
    feedTries: 0,     // feed 接口**被调用**的次数（正则命中就加，不管解析成不成）
    feedHits: 0,      // 其中**解析出 aweme 对象**的次数
    feedParsed: 0,    // 最近一次解析出几条
    feedRaw: 0,       // 最近一次响应的字符数
    feedHead: '',     // 响应开头 100 字 —— 解析不出时看它就知道拿到的到底是什么
    feedErr: '',      // 读响应体失败的原因（clone / text / fetch）—— 空表示没失败
    feedSize: 0,      // 最近一次的响应字符数
    pairs: 0,         // 最近一次解析出几对 aweme_id ↔ token
    ids: [],          // 前 3 个 aweme_id
    mediaReqs: 0,     // 主线程自己拉过的媒体请求数（0 就说明是 Worker 在拉）
    notified: 0,      // 其中被 isMediaUrl 认出来、真的上报了的条数
    samples: [],      // 最近 3 条媒体 URL 的形状 + tokenOf() 抽出来的 token
    apiUrls: [],      // 最近几条 feed/aweme 接口的 URL —— 用来找主 feed 的真实路径
    apiTotal: 0,      // 一共见过多少个不同的接口路径（大于 apiUrls.length 就说明截断了）
    desc: '',         // 最近一次解析出的**第一条**文案（只是批次里的第一个，不代表当前视频）
    vidDesc: '',      // **当前在放那条**的文案 —— 面板上要看的其实是这个
    vidHit: false,    // 当前这条在不在解析结果里（false 就说明映射还没覆盖到它）
    awemeUrl: '',     // 当前这条 feed 里给的 play_addr —— 下载用的就是它
    known: 0,         // 累计认得的 aweme 条数（去重）—— 覆盖率看这个，不是看单次 pairs
    ssrSrc: '',       // 首屏数据是从哪个位置读到的（RENDER_DATA / _ROUTER_DATA / …）
    ssrHits: 0,       // 首屏数据读成功几次
    ssrSize: 0,       // 那个数据块的字符数
    ssr: false,       // 有没有 SSR 数据块（RENDER_DATA）—— 首条视频可能直接内嵌在 HTML 里
    src: '',          // <video>.src 前 40 字
    vid: ''           // DOM 锚点上的当前视频 id
  };

  // 抖音的接口路径不能靠猜。实测整页刷新后 FEED_API 一次都没命中，
  // 而画面确实在放 —— 说明主 feed 换了路径，或者根本没走主线程的 fetch。
  //
  // 上一版只存 6 条，被 play/progress、social/count 这类周边接口占满了，
  // 真正的 feed 反而被挤掉。现在：上限提到 10 条，**满了先挤非 feed 的**，
  // 并且连不带 /aweme/ 的 feed 路径也一起收。
  var dyApiSeen = {};

  function noteApi(url) {
    if (!dyDebugOn()) return;
    var u = String(url || '').replace(/^https?:\/\//, '');
    var key = u.split('?')[0];
    if (dyApiSeen[key]) return;
    dyApiSeen[key] = 1;
    dyStats.apiTotal = 0;
    for (var k in dyApiSeen) { if (dyApiSeen.hasOwnProperty(k)) dyStats.apiTotal++; }
    var list = dyStats.apiUrls;
    if (list.length >= 10) {
      var victim = -1;
      for (var i = 0; i < list.length; i++) {
        if (!/feed|recommend/i.test(list[i])) { victim = i; break; }
      }
      if (victim < 0) { dyPanel(); return; }
      list.splice(victim, 1);
    }
    list.push(key.slice(0, 90));
    dyPanel();
  }

  // 抖音媒体 URL 的形状 + 我们能不能从里面抽出 token。
  // 这一栏是阶段 2 的判据：tok 全是 NONE 就说明 tokenOf() 对新地址失效了，
  // 归属必然错乱 —— 那就不该继续修正则，而是改成直读 feed 的 play_addr。
  var dySeen = {};

  function noteMediaReq(url) {
    dyStats.mediaReqs++;
    if (dyDebugOn()) {
      var key = String(url).slice(0, 90);
      if (!dySeen[key] && dyStats.samples.length < 3) {
        dySeen[key] = 1;
        var tok = '';
        try { tok = window.AwemeMap ? window.AwemeMap.tokenOf(url) : ''; } catch (e) {}
        dyStats.samples.push({
          u: String(url).replace(/^https?:\/\//, '').slice(0, 110),
          tok: tok ? tok.slice(0, 12) : 'NONE'
        });
      }
    }
    dyPanel();
  }

  // 调试开关**只在启动时读一次**。
  //
  // 以前每次 dyPanel() 都读一次 localStorage，而 dyPanel 挂在每个媒体请求上
  // （一次浏览几百次请求）—— 同步存储访问是真开销，只是平时感觉不到。
  // 现在关掉调试时，整条链路只剩一次布尔比较，等于不存在。
  var dyDebug = (function () {
    try { return localStorage.getItem('__mcDyDebug') === '1'; } catch (e) { return false; }
  })();

  function dyDebugOn() { return dyDebug; }

  // 手动关掉之后就别再冒出来了（本次页面有效，刷新后按 localStorage 的开关重新判）
  var dyPanelClosed = false;

  function dyPanel() {
    if (!dyDebugOn() || dyPanelClosed) return;
    try {
      var v = document.querySelector('video');
      var a = document.querySelector('[data-e2e="feed-active-video"]');
      dyStats.ssr = !!document.getElementById('RENDER_DATA');
      dyStats.src = String((v && v.src) || '').slice(0, 40);
      dyStats.vid = (a && a.getAttribute('data-e2e-vid')) || '';
      // 面板上的 desc 以前取的是"这一批的第一条"，跟屏幕上放的那条毫无关系 ——
      // 看着就像"标题对不上"。真正该看的是**当前 vid 对应的文案**。
      dyStats.vidHit = !!(dyStats.vid && Object.prototype.hasOwnProperty.call(dyKnown, dyStats.vid));
      dyStats.vidDesc = String((dyKnown[dyStats.vid] || '')).slice(0, 30);
      var u = dyUrls[dyStats.vid];
      dyStats.awemeUrl = (u && u[0]) ? String(u[0]).replace(/^https?:\/\//, '').slice(0, 110) : '';
      var el = document.getElementById('mc-dy-probe');
      if (!el) {
        el = document.createElement('div');
        el.id = 'mc-dy-probe';
        el.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;background:#fff;' +
          'color:#000;font:12px/1.5 monospace;padding:6px 22px 6px 6px;max-width:100%;' +
          'max-height:40vh;overflow:auto;word-break:break-all;white-space:pre-wrap;' +
          'box-shadow:0 2px 8px rgba(0,0,0,.2)';
        // 关闭按钮：不用再去 console 改 localStorage 了
        var x = document.createElement('span');
        x.textContent = '×';
        x.title = '关闭调试面板';
        x.style.cssText = 'position:absolute;right:6px;top:2px;cursor:pointer;' +
          'font:16px/1 monospace;font-weight:700;';
        x.addEventListener('click', function (e) {
          e.stopPropagation();
          dyPanelClosed = true;
          try { el.parentNode.removeChild(el); } catch (err) {}
        });
        el.appendChild(x);
        (document.body || document.documentElement).appendChild(el);
      }
      // 只更新文字节点，别把 × 一起冲掉
      var body = el.__mcBody;
      if (!body) {
        body = document.createElement('span');
        el.insertBefore(body, el.firstChild);
        el.__mcBody = body;
      }
      body.textContent = 'MCDY ' + JSON.stringify(dyStats);
    } catch (e) { /* 只读探针，绝不影响页面 */ }
  }

  // 解析在 content/aweme.js 里，跟 Node 测试共用一份（manifest 把它排在前面）。
  // 接口结构变了只是取不到，不会抛、不会影响页面。
  // 抖音首屏那批视频**不是接口来的**：服务端直接渲染进页面，只有滑过首屏、要
  // 下一批时才调 /aweme/v1/web/tab/feed/。实测：整页刷新后 feedHits=0 而画面照样在放。
  //
  // 而且**不能只在 DOMContentLoaded 读一次**：实测那一刻 #RENDER_DATA 元素已经存在
  // （面板里 ssr:true）但里面是空的 —— 抖音是水合之后才填进去的。所以要多试几次，
  // 并且多认几个可能的位置（它换过几轮）。
  //
  // RENDER_DATA 里是 URL 编码过的 JSON，解一次码就能直接喂 parseDetail
  // （通用遍历，不关心外层是接口响应还是页面数据块）。
  function ssrSources() {
    var out = [];
    try {
      var el = document.getElementById('RENDER_DATA');
      if (el && el.textContent) {
        var dec = el.textContent;
        try { dec = decodeURIComponent(dec); } catch (e) { /* 没编码就用原文 */ }
        if (dec) out.push({ src: 'RENDER_DATA', text: dec });
      }
    } catch (e) {}
    try {
      if (window._ROUTER_DATA) {
        out.push({ src: '_ROUTER_DATA', text: JSON.stringify(window._ROUTER_DATA) });
      }
    } catch (e) {}
    try {
      if (window.__INITIAL_STATE__) {
        out.push({ src: '__INITIAL_STATE__', text: JSON.stringify(window.__INITIAL_STATE__) });
      }
    } catch (e) {}
    return out;
  }

  var dyKnown = {};
  // aweme_id -> play_addr 列表。面板要看"我们到底准备下什么"。
  var dyUrls = {};

  // 把一份「含 aweme 对象的 JSON」吃进去：解析、记账、上报。返回认出的条数。
  // source: 'api' | 'ssr'
  function ingestList(list, source) {
    if (!list || !list.length) return 0;
    if (source === 'api') dyStats.feedParsed = list.length;

    if (source === 'ssr') { dyStats.ssrHits++; dyStats.ssrSize = text.length; }
    else { dyStats.feedHits++; dyStats.feedSize = text.length; }

    for (var j = 0; j < list.length; j++) {
      dyKnown[list[j].id] = list[j].desc || '';
      if (list[j].urls && list[j].urls.length) dyUrls[list[j].id] = list[j].urls;
    }
    dyStats.known = 0;
    for (var kk in dyKnown) { if (dyKnown.hasOwnProperty(kk)) dyStats.known++; }
    dyStats.pairs = list.length;
    dyStats.ids = list.slice(0, 3).map(function (x) { return x.id; });
    dyStats.desc = String(list[0].desc || '').slice(0, 24);
    dyPanel();

    for (var i = 0; i < list.length; i++) {
      post({
        TYPE: TYPE,
        __MC_TYPE__: 'MC_AWEME',
        awemeId: list[i].id,
        token: list[i].token || '',
        desc: list[i].desc || '',
        // play_addr 也一起带上：抖音清空之后没有新请求可抓，performance 又看不见
        // （媒体在 Worker 里拉），只剩这份地址能重建资源列表。
        // 而且它和 desc / aweme_id 是同一个对象里的字段，归属不可能对不上。
        urls: list[i].urls || [],
        size: list[i].size || 0
      });
    }
    return list.length;
  }

  function ingestAwemes(text, source) {
    if (!text || !window.AwemeMap) return 0;
    // 优先 JSON.parse 直读（见 aweme.js 的注释：正则切 JSON 会漏，实测当前视频
    // 那条就是这么丢的）。parse 只在 JSON 解析失败时兜底。
    var list = window.AwemeMap.parseDetail ? window.AwemeMap.parseDetail(text) : [];
    if (!list.length) {
      list = (window.AwemeMap.parse(text) || []).map(function (x) {
        return { id: x.id, token: x.token, desc: '' };
      });
    }
    return ingestList(list, source);
  }

  function reportAwemes(text) { return ingestAwemes(text, 'api'); }

  // --- 接页面自己的解析结果（替代 clone） ---
  //
  // 实测：resp.clone().text() 对抖音的 feed 响应**永远不 resolve** —— feedTries 涨到 8，
  // feedRaw 一直是 0、feedErr 还是空的（既不成功也不失败）。响应是流式的，clone 出来
  // 的 body 等不到结束。
  //
  // 但页面自己要读这份数据，一定会调 response.json()。在那里接一手，拿到的就是它
  // 刚解析出来的对象：不 clone、不重发、不额外读一次流，代价为零。
  function hookResponseBody() {
    if (typeof Response === 'undefined' || !Response.prototype) return;

    var origJson = Response.prototype.json;
    Response.prototype.json = function () {
      var self = this;
      var p = origJson.apply(this, arguments);
      try {
        if (self && self.url && FEED_API.test(self.url)) {
          p.then(function (data) {
            dyStats.feedTries++;
            var list = window.AwemeMap && window.AwemeMap.parseDetailObject
              ? window.AwemeMap.parseDetailObject(data) : [];
            dyStats.feedHead = 'json-hook';   // 走的是页面自己的 .json()，没读原始文本
            dyStats.feedErr = '';
            ingestList(list, 'api');
            dyPanel();
          }).catch(function (e) {
            dyStats.feedErr = 'json-hook:' + (e && e.message);
            dyPanel();
          });
        }
      } catch (e) { /* 只读探针，绝不影响页面 */ }
      return p;
    };

    var origText = Response.prototype.text;
    Response.prototype.text = function () {
      var self = this;
      var p = origText.apply(this, arguments);
      try {
        if (self && self.url && FEED_API.test(self.url)) {
          p.then(function (t) {
            dyStats.feedTries++;
            dyStats.feedRaw = String(t || '').length;
            dyStats.feedHead = String(t || '').slice(0, 100);
            dyStats.feedErr = '';
            reportAwemes(t);
            dyPanel();
          }).catch(function (e) {
            dyStats.feedErr = 'text-hook:' + (e && e.message);
            dyPanel();
          });
        }
      } catch (e) { /* 只读探针，绝不影响页面 */ }
      return p;
    };
  }
  hookResponseBody();

  // 首屏数据：最多试 6 次（0.4s 起，逐步拉长），拿到就停。
  // 「重新扫描」会强制再试一次 —— 那时页面通常已经水合完了。
  var ssrTries = 0;
  var ssrTimer = null;

  function readSsrOnce(force) {
    var srcs = ssrSources();
    for (var i = 0; i < srcs.length; i++) {
      if (ingestAwemes(srcs[i].text, 'ssr')) {
        dyStats.ssrSrc = srcs[i].src;
        if (ssrTimer) { clearTimeout(ssrTimer); ssrTimer = null; }
        dyPanel();
        return;
      }
    }
    if (force) return;
    ssrTries++;
    if (ssrTries >= 6) return;
    if (ssrTimer) clearTimeout(ssrTimer);
    ssrTimer = setTimeout(function () { readSsrOnce(false); }, 400 * ssrTries);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { readSsrOnce(false); });
  } else {
    readSsrOnce(false);
  }

  // --- Passive media interception (headers only; the body is never consumed) ---
  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input, init) {
      var url = '';
      if (typeof input === 'string') url = input;
      else if (input instanceof Request) url = input.url;
      else url = String(input);
      var p = origFetch.apply(this, arguments);
      if (/\/aweme\/|feed|recommend/i.test(url)) noteApi(url);
      if (DY_MEDIA_HINT.test(url)) noteMediaReq(url);
      if (isMediaUrl(url)) {
        p.then(function (resp) {
          try { notify(url, 'fetch', resp.headers.get('content-type') || ''); } catch (e) {}
        }).catch(function () {});
      }
      // feed 响应**不在这里 clone**：实测 clone().text() 对抖音永远不 resolve。
      // 改由 hookResponseBody() 接页面自己的 .json()/.text() 调用。
      return p;
    };
  }

  var origXhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__mcUrl = url;
    if (/\/aweme\/|feed|recommend/i.test(String(url || ''))) noteApi(url);
    if (DY_MEDIA_HINT.test(String(url || ''))) noteMediaReq(url);
    if (isMediaUrl(url)) {
      this.addEventListener('loadend', function () {
        var ct = '';
        try { ct = this.getResponseHeader('content-type') || ''; } catch (e) {}
        notify(url, 'xhr', ct);
      });
    }
    if (FEED_API.test(String(url || ''))) {
      dyStats.feedTries++;
      this.addEventListener('load', function () {
        try {
          var t = this.responseText;
          dyStats.feedRaw = String(t || '').length;
          dyStats.feedHead = String(t || '').slice(0, 100);
          dyStats.feedErr = '';
          reportAwemes(t);
          dyPanel();
        } catch (e) { /* 只读探针，绝不影响页面 */ }
      });
    }
    return origXhrOpen.apply(this, arguments);
  };

  // --- On-demand byte fetch with progress, range support and stall watchdog ---
  var NO_DATA_TIMEOUT = 30000; // abort if no byte / no response for 30s

  // 正在进行的 fetch 的 AbortController（用户取消页面内任务时中止）
  var fetchAborts = {};
  function abortFetch(requestId) {
    var c = fetchAborts[requestId];
    delete fetchAborts[requestId];
    if (c) { try { c.abort(); } catch (e) {} }
  }

  function fetchBytes(requestId, url, options) {
    options = options || {};
    var credentials = options.credentials === 'omit' ? 'omit' : 'include';
    var controller = null;
    if (typeof AbortController !== 'undefined') controller = new AbortController();
    if (controller) fetchAborts[requestId] = controller;
    var headers = null;
    if (options.range) {
      headers = new Headers();
      headers.set('Range', options.range);
    }
    var settled = false;
    var watchdog = null;
    function armWatchdog() {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(function () {
        if (settled) return;
        settled = true;
        try { if (controller) controller.abort(); } catch (e) {}
        sendFetchError(requestId, new Error('数据传输超时（30 秒无数据）'));
      }, NO_DATA_TIMEOUT);
    }
    function finishOk(buf, ct) {
      if (settled) return;
      settled = true;
      delete fetchAborts[requestId];
      if (watchdog) clearTimeout(watchdog);
      post({
        __MC_TYPE__: 'MC_FETCH_RESULT', requestId: requestId, ok: true,
        buffer: buf, size: buf.byteLength, contentType: ct
      }, [buf]);
    }

    armWatchdog();
    post({ __MC_TYPE__: 'MC_FETCH_STAGE', requestId: requestId, stage: 'connecting' });

    var fetchInit = { credentials: credentials, mode: 'cors' };
    if (controller) fetchInit.signal = controller.signal;
    if (headers) fetchInit.headers = headers;

    fetch(url, fetchInit).then(function (resp) {
      if (!resp.ok && resp.status !== 0) throw new Error('HTTP ' + resp.status);
      var ct = '';
      try { ct = resp.headers.get('content-type') || ''; } catch (e) {}
      var total = 0;
      try { total = parseInt(resp.headers.get('content-length') || '0', 10) || 0; } catch (e) {}
      var sink = new ChunkSink(total);
      post({ __MC_TYPE__: 'MC_FETCH_STAGE', requestId: requestId, stage: 'downloading', total: total, contentType: ct });

      if (resp.body && resp.body.getReader) {
        var reader = resp.body.getReader();
        function pump() {
          return reader.read().then(function (r) {
            if (r.done) {
              finishOk(sink.result(), ct);
              return;
            }
            sink.push(r.value);
            armWatchdog();
            post({ __MC_TYPE__: 'MC_FETCH_PROGRESS', requestId: requestId, loaded: sink.length, total: total });
            return pump();
          });
        }
        return pump();
      }
      return resp.arrayBuffer().then(function (ab) {
        post({ __MC_TYPE__: 'MC_FETCH_PROGRESS', requestId: requestId, loaded: ab.byteLength, total: ab.byteLength });
        finishOk(ab, ct);
      });
    }).catch(function (e) {
      delete fetchAborts[requestId];
      if (settled) return;
      settled = true;
      if (watchdog) clearTimeout(watchdog);
      sendFetchError(requestId, e);
    });
  }

  // Collect chunks into one ArrayBuffer. When the server declared a
  // content-length, write straight into the final buffer and drop each chunk as
  // it lands — a 300MB DASH stream would otherwise hold the chunk list AND the
  // concatenated copy simultaneously (~600MB peak) before muxing even starts.
  function ChunkSink(total) {
    this.total = total > 0 ? total : 0;
    this.buf = this.total ? new Uint8Array(this.total) : null;
    this.chunks = [];
    this.length = 0;
  }
  ChunkSink.prototype.push = function (value) {
    if (this.buf && this.length + value.byteLength <= this.buf.length) {
      this.buf.set(value, this.length);
    } else {
      if (this.buf) { this.chunks.push(this.buf.subarray(0, this.length)); this.buf = null; }
      this.chunks.push(value);
    }
    this.length += value.byteLength;
  };
  ChunkSink.prototype.result = function () {
    if (this.buf && this.length === this.buf.length) return this.buf.buffer;
    if (this.buf) this.chunks.push(this.buf.subarray(0, this.length));
    var out = new Uint8Array(this.length);
    var off = 0;
    for (var i = 0; i < this.chunks.length; i++) {
      out.set(this.chunks[i], off);
      off += this.chunks[i].byteLength;
    }
    return out.buffer;
  };

  function sendFetchError(requestId, e) {
    post({ __MC_TYPE__: 'MC_FETCH_RESULT', requestId: requestId, ok: false, error: String(e && e.message || e) });
  }

  // --- Save bytes as a file (page-origin Blob → honors Referer/cookies context) ---
  function saveBytes(requestId, filename, buffer, mime) {
    try {
      var blob = new Blob([buffer], { type: mime || 'application/octet-stream' });
      var blobUrl = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename || 'media';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        try { document.body.removeChild(a); } catch (e) {}
        URL.revokeObjectURL(blobUrl);
      }, 10000);
      post({ __MC_TYPE__: 'MC_SAVE_RESULT', requestId: requestId, ok: true });
    } catch (e) {
      post({ __MC_TYPE__: 'MC_SAVE_RESULT', requestId: requestId, ok: false, error: String(e && e.message || e) });
    }
  }

  // --- Fallback: plain navigation download (works without CORS) ---
  function navigateDownload(requestId, url, filename) {
    try {
      var a = document.createElement('a');
      a.href = url;
      a.download = filename || '';
      a.target = '_blank';
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { try { document.body.removeChild(a); } catch (e) {} }, 1000);
      post({ __MC_TYPE__: 'MC_NAVIGATE_RESULT', requestId: requestId, ok: true });
    } catch (e) {
      post({ __MC_TYPE__: 'MC_NAVIGATE_RESULT', requestId: requestId, ok: false, error: String(e && e.message || e) });
    }
  }

  // --- 页面资源清点（「重新扫描」/ 清空后恢复） ---
  //
  // webRequest 只看得到**新发生**的请求。浏览器命中缓存时根本不派发，于是「清空」
  // 之后即使视频还在播，也再没有任何请求可抓 —— 用户只能刷新页面。
  //
  // performance 的 resource timing 缓冲区记着这个文档加载过的每一个资源，不受缓存
  // 影响、也不受"我们抓没抓过"影响。它必须在 MAIN world 读：隔离世界有独立的
  // performance 对象，看不到页面自己的记录。
  //
  // 2026-12-04 实测 B站 视频页（BV1m5kyzfExn）：38 条 .m4s，URL 形如
  //   https://cn-hljheb-ct-01-01.bilivideo.com/upgcxcode/72/90/44135679072/44135679072-1-30077.m4s
  // 同一个 cid 的视频轨是 -1-<qn>、音频轨是 -2-<qn>；路径中间那两段目录（72/90）
  // 是 CDN 分片目录，不同节点会变 —— 所以认视频只能认 cid。
  //
  // 同时 window.__INITIAL_STATE__.videoData 带 title / bvid / cid，这是"当前是哪个
  // 视频"最准的身份：document.title 要等渲染完才更新，会晚一拍。
  // 注意它是服务端渲染的**初始**状态，SPA 换视频后可能不更新，所以由 content.js
  // 拿 bvid 和地址栏核对之后再决定用不用。
  function scanPageMedia(requestId) {
    var items = [];
    var seen = {};
    try {
      var list = performance.getEntriesByType('resource') || [];
      for (var i = 0; i < list.length && i < 4000; i++) {
        var u = list[i].name;
        // 一次 206 分段下载会产生多条同名记录，按 URL 去重
        if (!u || seen[u] || !isMediaUrl(u)) continue;
        seen[u] = 1;
        items.push({ url: u, size: list[i].transferSize || 0 });
      }
    } catch (e) { /* 只读探针，绝不影响页面 */ }

    var vd = {};
    try { vd = (window.__INITIAL_STATE__ || {}).videoData || {}; } catch (e) {}

    post({
      __MC_TYPE__: 'MC_PAGE_MEDIA',
      requestId: requestId,
      items: items,
      title: String(vd.title || ''),
      bvid: String(vd.bvid || ''),
      cid: vd.cid || 0
    });
  }

  // 面板要跟着 src / 当前视频 id 变化，2 秒刷一次。没开调试时只是一次
  // localStorage 读取，代价可以忽略。
  if (dyDebug) setInterval(dyPanel, 2000);

  // 抖音作品详情接口：按 aweme_id 现取一份权威数据（标题 + 当前可用的播放地址）。
  // 必须在页面 MAIN world 里发：同源、带 cookie。实测 feed 列表里的 play_addr 直接
  // GET 会 403，而 detail 接口返回的是当前可用的签名地址（参考「阿抖」插件的做法）。
  function fetchDetail(requestId, awemeId) {
    var url = 'https://www.douyin.com/aweme/v1/web/aweme/detail/?aid=6383&version_code=190500&aweme_id=' +
      encodeURIComponent(String(awemeId || ''));
    fetch(url, { credentials: 'include' }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    }).then(function (data) {
      post({ __MC_TYPE__: 'MC_DETAIL_RESULT', requestId: requestId, ok: true, data: data });
    }).catch(function (e) {
      post({ __MC_TYPE__: 'MC_DETAIL_RESULT', requestId: requestId, ok: false, error: String(e && e.message || e) });
    });
  }

  // 抖音博主作品列表接口（参考「阿抖」的批量下载）：按 sec_uid 分页拉全部作品。
  // 同源、带 cookie（页面 MAIN world 里发）。喜欢列表走页面 DOM 滚动抓取（阿抖同款）。
  function fetchPostList(requestId, secUid, cursor, count) {
    var url = 'https://www.douyin.com/aweme/v1/web/aweme/post/?aid=6383' +
      '&sec_user_id=' + encodeURIComponent(String(secUid || '')) +
      '&max_cursor=' + encodeURIComponent(String(cursor || 0)) +
      '&count=' + encodeURIComponent(String(count || 20));
    fetch(url, { credentials: 'include' }).then(function (resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.json();
    }).then(function (data) {
      post({ __MC_TYPE__: 'MC_POST_LIST', requestId: requestId, ok: true, data: data });
    }).catch(function (e) {
      post({ __MC_TYPE__: 'MC_POST_LIST', requestId: requestId, ok: false, error: String(e && e.message || e) });
    });
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window || !event.data) return;
    var d = event.data;
    switch (d.__MC_TYPE__) {
      case 'MC_PING':
        post({ __MC_TYPE__: 'MC_PONG', nonce: d.nonce });
        break;
      case 'MC_SCAN_PAGE':
        // 「重新扫描」也重新读一次首屏数据块 —— 页面可能已经换过一轮
        readSsrOnce(true);
        scanPageMedia(d.requestId);
        break;
      case 'MC_FETCH':
        fetchBytes(d.requestId, d.url, { credentials: d.credentials, range: d.range });
        break;
      case 'MC_FETCH_ABORT':
        abortFetch(d.requestId);
        break;
      case 'MC_DETAIL':
        fetchDetail(d.requestId, d.awemeId);
        break;
      case 'MC_POST_LIST':
        fetchPostList(d.requestId, d.secUid, d.cursor, d.count);
        break;
      case 'MC_SAVE':
        saveBytes(d.requestId, d.filename, d.buffer, d.mime);
        break;
      case 'MC_NAVIGATE':
        navigateDownload(d.requestId, d.url, d.filename);
        break;
    }
  });
})();
