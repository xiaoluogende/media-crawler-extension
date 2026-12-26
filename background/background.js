// Media Crawler — background service worker (MV3)
// Responsibilities:
//  - passively capture media requests (webRequest) with real response headers
//  - reliably tell audio vs video apart (Bilibili DASH format codes take priority)
//  - store per-tab media metadata and pair audio/video streams of the same program
//  - provide a last-resort direct download via chrome.downloads

// Per-site url shaping (抖音 et al) lives in its own UMD module so the Node
// tests can require() it directly.
importScripts('/background/sites.js');
// 取名的判据跟内容脚本共用一份，别在两边各写一套 —— 见 content/title.js。
importScripts('/content/title.js');
// 媒体地址 -> per-aweme token 的抽取规则同理，跟 MAIN world 的解析共用一份。
importScripts('/content/aweme.js');

// --- State ---
const mediaStore = {}; // tabId -> { url: item }

// 单个 tab 的记录条数上限。
//
// 为什么需要它：`mediaStore` 每 2 秒整体写一次 `chrome.storage.session`，而 session 区
// 有配额（QUOTA_BYTES = 10MB，Chrome 102+）。记录随刷视频增长（见 currentTokenOf 上方
// 「记录本身不能删」那段：预加载的条目删了切换时面板就永远填不上），但也不能无限涨 ——
// 超配额后 `storage.session.set` 会 reject，而当前代码是 `.catch(function () {})`
// 静默吞掉，表现就是「SW 被回收后整个面板空了，且没有任何报错」。
//
// 淘汰策略：只删**最久没有网络活动**的（timestamp 最小）。正在播的、预加载的、最近
// 切换到的都还在活跃窗口里，不会被碰到；被删掉的是早就刷过去、再也不会回看的那些。
// 上限取得很宽（1500），正常浏览（几百条）根本碰不到 —— 这是防失控的兜底，不是日常裁剪。
const MEDIA_STORE_MAX = 1500;
// 入库序号：同一毫秒内来的几条 timestamp 完全相同（实测突发请求时 5 条里 4 条同值），
// 只按 timestamp 排序的话先后是任意的 —— 可能把刚抓到的当"最旧"删掉。用自增序号兜住。
var storeSeq = 0;

function pruneMediaStore(tabId) {
  var store = mediaStore[tabId];
  if (!store) return 0;
  var keys = Object.keys(store);
  if (keys.length <= MEDIA_STORE_MAX) return 0;
  // 最久未活跃的排前面；timestamp 相同就按入库序号（先来的更旧）
  keys.sort(function (a, b) {
    var ta = store[a].timestamp || 0, tb = store[b].timestamp || 0;
    if (ta !== tb) return ta - tb;
    return (store[a].seq || 0) - (store[b].seq || 0);
  });
  var drop = keys.length - MEDIA_STORE_MAX;
  for (var i = 0; i < drop; i++) delete store[keys[i]];
  return drop;
}
// tabId -> { since, title }
//
// 为什么不是 tabId -> 字符串：**标题是页面级的，而且是晚到的**。
// 内容脚本在 document_start 就跑（那时 <title> 还没被解析出来），第一遍报上来的
// 只能是兜底名（bilibili / douyin / douyin_7628…）。之后标题变真了，可已经抓到的
// 分片各自冻着那个兜底名 —— 表现就是「同一页面上，早抓到的叫 bilibili，晚抓到的
// 叫真标题」，也就是用户看到的「标题时有时无」。
//
// since 是内容脚本给的「当前页面上下文」时间戳（换笔记/换片时会变）。它让两件事
// 同时成立：同一次浏览里标题可以一路变好（betterTitle 升级），换了页面则直接替换
// —— 否则 betterTitle「同档保持先到的」会把上一篇的标题一直压在新页面上。
const tabPageTitles = {}; // tabId -> { since: number, title: string }
// tabId -> 内容脚本报的「这次页面上下文从什么时候开始」（换笔记/换片会推进）。
//
// popup 是一边轮询一边渲染的，靠它把上一个视频的资源排除掉。只在打开弹窗时取一次
// 不够 —— 用户就是开着面板在换视频的，扫描不会重跑，于是 since 一直停在打开那一刻，
// 上一个视频的分片仍然"属于当前页面"，两张卡片一起挂在面板上。表现就是
// 「资源没有跟着视频走」。
const tabPageSince = {};
// downloadId -> { tabId, at }。抖音走 chrome.downloads 下载（页面内 fetch 被 CORS 堵死），
// 那条路没有进度事件 —— 只能从 chrome.downloads 这边捞出来再推回页面。
const dlTabs = {};

function pageTitleOf(tabId) {
  var e = tabPageTitles[tabId];
  return (e && e.title) || '';
}

// 记下这个 tab 的标题。返回发生了什么，调用方据此决定要不要回填条目：
//   'switch'    —— 页面上下文换了（since 变了），标题直接替换
//   'corrected' —— 同一次浏览里页面**改口**了，后来的标题赢
//   'kept'      —— 没变 / 新标题更差，保持原样
//
// 'corrected' 这一档是 B站「本次视频显示上一个视频的标题」的正解：SPA 切换视频时
// 地址先变、标题后变，第一次报上来的还是上一个视频的标题；而 betterTitle 的规则是
// 「同档保持先到的」，两档都是真标题，于是旧标题被永久钉死。
// 正文（caption）除外 —— 抖音正文会重复渲染，让后来的赢会来回抖。
function rememberPageTitle(tabId, title, since, source) {
  if (!title) return 'kept';
  var e = tabPageTitles[tabId];
  if (since !== undefined && (!e || e.since !== since)) {
    tabPageTitles[tabId] = { since: since, title: title };
    return 'switch';
  }
  if (!e) {
    tabPageTitles[tabId] = { since: since, title: title };
    return 'kept';
  }
  var prev = e.title;
  // 正文（caption）也允许纠正。原先把它排除是为了防抖，代价是抖音换条那一下抓到
  // 的**上一条文案**被永久钉死 —— 而正文是后渲染的，真正的标题随后才到。
  if (title !== prev && source &&
      typeof PageTitle !== 'undefined' && PageTitle.rank &&
      PageTitle.rank(title) >= PageTitle.rank(prev)) {
    e.title = title;
    return 'corrected';
  }
  e.title = betterTitle(prev, title);
  return e.title !== prev ? 'corrected' : 'kept';
}

// 换片之后，把**属于这一条 aweme** 的条目全部改名。
//
// 跟 retitleItems 的区别：那个按时间筛（timestamp >= since），而抖音会把下一条的
// 媒体**提前下好** —— 那些条目的 timestamp 早于 since，按时间筛正好漏掉它们。
// 这里按归属筛：awemeAtCapture 等于这一条，就改成这一条的文案。
function retitleByAweme(tabId, awemeId, title) {
  if (!awemeId || !title) return;
  if (typeof PageTitle === 'undefined' || !PageTitle.rank || PageTitle.rank(title) < 2) return;
  var store = mediaStore[tabId];
  if (!store) return;
  var changed = false;
  Object.keys(store).forEach(function (k) {
    var it = store[k];
    if (it.awemeAtCapture !== awemeId) return;
    // 只改**反查确认过**的。按时间猜的条目改了就变成"张冠李戴"。
    if (!it.awemeExact) return;
    if (it.pageTitle !== title) {
      it.pageTitle = title;
      changed = true;
    }
  });
  if (changed) schedulePersist();
}

// 标题变好之后，把**这个页面里已经抓到的**条目补上名字。
// 只补 since 之后抓到的：再早的属于上一个页面，给它们盖上当前标题就是错的。
function retitleItems(tabId, title, since, force) {
  if (!title) return;
  var store = mediaStore[tabId];
  if (!store) return;
  var canRank = typeof PageTitle !== 'undefined' && PageTitle.rank;
  var titleRank = canRank ? PageTitle.rank(title) : 2;
  var changed = false;
  Object.keys(store).forEach(function (k) {
    var it = store[k];
    if (since !== undefined && it.timestamp < since) return;
    // 强制替换也留一道口子：条目自己的标题要是明显更好（比如正文），别拿页面标题盖掉
    if (force && canRank && it.pageTitle && PageTitle.rank(it.pageTitle) > titleRank) return;
    var next = force ? title : betterTitle(it.pageTitle, title);
    if (next && next !== it.pageTitle) {
      it.pageTitle = next;
      changed = true;
    }
  });
  if (changed) schedulePersist();
}

// --- 请求活动 ---
//
// 判断"哪条媒体是这个页面正在放的"，唯一靠得住的依据是**还在不在拉字节**：
// 正在播的视频会持续按 Range 拉后续字节（每 1~3 秒一次），预加载的邻居拉一把就停，
// 切走的那个彻底静默。只留一个时间戳分不出"刚拉了一下"和"一直在拉"，所以留一小段
// 历史。popup 侧读这个数组算"最近 N 秒拉了几次"，见 popup/popup.js 的 heat()。
const HIT_WINDOW_MS = 60000;
const HIT_MAX = 40;

// 只有**真的网络观测**才算一次请求。DOM 扫描每次都会把同一批 URL 重新报一遍，
// 那是我们自己制造的心跳，算进去的话每条 URL 看着都像"一直在拉"。
function isNetworkOrigin(o) {
  return o === 'network' || o === 'network-intercepted';
}

// --- 视频 id ↔ 媒体 token ---
//
// tabId -> { <媒体地址里的 token>: <aweme id> }。内容脚本从页面**已经收到**的 feed
// 接口响应里读出来（见 content/content_main.js），只读、不构造请求。
//
// 为什么非要有它：抖音推荐流的媒体地址带一个 per-aweme 的 token，DOM 里则有当前视频
// 的 aweme id，**两者推不出彼此**（token 解 base64 是二进制；HTML 里搜不到 token）。
// 没有这张表就只能靠"谁在请求"猜，而实测预加载会让猜必错 —— 换片时新视频一个请求都
// 不发，上一个视频反而还在拉。有了它，节目区能精确地只留当前这个视频。
const tabAwemeMap = {}; // tabId -> { token: awemeId }

// tabId -> **当前**在播视频的 id（内容脚本每次换片都报，见 content.js 的轮询）。
//
// 必须存在后台并由 getMedia 带出去，不能让 popup 只在打开时取一次：用户是**一边刷
// 一边看着面板**的，弹窗在打开那一刻扫一次就再也不扫了，于是 id 永远停在第一条 ——
// 表现就是"视频卡片出现过一次就不再刷新"。点清除之后更难看：新来的媒体一条都匹配
// 不上那个旧 token，节目区直接变空，只剩「其他媒体资源」在涨。
const tabAwemeNow = {}; // tabId -> awemeId（可能是 ''，表示这个页面没有这个锚点）

// 媒体地址 -> 那个 per-aweme 的 token。规则只在 content/aweme.js 里写一处
// （路径前缀有 `tos-cn-ve-15` 和 `tos-cn-ve-15c000-ce` 两种变体，见那个文件的注释）。
function mediaTokenOf(url) {
  if (typeof AwemeMap === 'undefined') return '';
  return AwemeMap.tokenOf(url);
}

// 这里**故意不删**别的视频的记录。
//
// 用户的要求是"刷过去的视频不许出现在插件里"，那由 popup 侧筛掉（见 popup.js 的
// groupItems）—— 界面上一点痕迹都不留，这一点是做到了的。
//
// 但记录本身不能删，原因是**预加载**：抖音会把下一个视频的媒体提前下好，用户切过去
// 时它一个请求都不发（实测）。如果按"只留当前视频"把它删了，用户切过去时既没有记录、
// 也不会有新请求 —— 面板就是空的，而且**永远填不上**。删掉的正是让切换变快的那份数据。
//
// 代价是存储随刷视频增长。可接受：每条记录就是一个小对象，一次浏览几百条也就几十 KB；
// 页面导航时整个 tab 的记录会清掉（见 tabs.onUpdated）。
function currentTokenOf(tabId) {
  var id = tabAwemeNow[tabId];
  var map = tabAwemeMap[tabId];
  if (!id || !map) return '';
  var keys = Object.keys(map);
  for (var i = 0; i < keys.length; i++) {
    if (map[keys[i]] === id) return keys[i];
  }
  return '';
}

// 告诉开着的弹窗"换片了" —— 让它立刻重画，而不是等下一次轮询。
// 没开弹窗时报错是正常的，咽掉。
function notifyPopups() {
  try {
    chrome.runtime.sendMessage({ action: 'contextChanged' }).catch(function () {});
  } catch (e) { /* 没有接收方 */ }
}

// 反查表是**后到的**：媒体先被抓到（那时还没映射，只能按时间猜），feed 响应随后
// 才给出 token↔id。所以每次学到一对新映射，都要把之前按时间猜错的条目纠正过来。
// 不纠正的话，预加载的那批会一直挂着"上一条"的归属和标题。
function fixItemsByToken(tabId, token, awemeId) {
  if (!token || !awemeId) return;
  var store = mediaStore[tabId];
  if (!store) return;
  var changed = false;
  var gid = 'dy:' + awemeId;
  Object.keys(store).forEach(function (k) {
    var it = store[k];
    if (it.awemeToken !== token) return;
    it.awemeExact = true;
    if (it.awemeAtCapture !== awemeId) { it.awemeAtCapture = awemeId; changed = true; }
    if (it.groupId !== gid) { it.groupId = gid; changed = true; }
  });
  if (changed) schedulePersist();
}

function noteHit(item, now) {
  item.timestamp = now;
  item.lastSeen = now;
  if (!item.firstSeen) item.firstSeen = now;
  if (!item.hits) item.hits = [];
  item.hits.push(now);
  var cut = now - HIT_WINDOW_MS;
  while (item.hits.length && item.hits[0] < cut) item.hits.shift();
  if (item.hits.length > HIT_MAX) item.hits.splice(0, item.hits.length - HIT_MAX);
  return item;
}

// Media extensions that are always captured (core DASH streams)
const ALWAYS_ON_EXTS = { m4s: 1, mp4: 1 };
const DEFAULT_ENABLED_EXTS = [
  'mp4', 'mp4s', 'webm', 'mkv', 'avi', 'mov', 'flv', 'wmv', 'm4v', 'm4s', '3gp', 'ts',
  'mp3', 'wav', 'ogg', 'oga', 'flac', 'aac', 'wma', 'm4a', 'opus', 'mid', 'midi', 'weba', 'f4v', 'f4a',
  'm3u8', 'mpd', 'ism'
];
let enabledExts = {};
DEFAULT_ENABLED_EXTS.forEach(function (e) { enabledExts[e] = true; });

// Bilibili DASH quality labels (format code -> human label)
const VIDEO_QUALITY = {
  30011: '360P', 30016: '360P',
  30032: '480P',
  30064: '720P', 30074: '720P60',
  30080: '1080P', 30102: '1080P', 30112: '1080P高码率', 30116: '1080P60',
  30120: '4K', 30121: '4K', 30122: '4K高码率',
  30125: 'HDR', 30126: '杜比视界', 30127: '8K',
  30130: 'AV1 4K', 30132: 'AV1 1080P', 30133: 'AV1 1080P高码率',
  // Newer PGC / HTML5 codecs
  100016: '360P', 100032: '480P', 100050: '480P',
  100064: '720P', 100074: '720P60',
  100080: '1080P', 100112: '1080P高码率', 100113: '1080P', 100116: '1080P60',
  100120: '4K', 100121: '4K', 100122: '4K高码率',
  100125: 'HDR', 100126: '杜比视界', 100127: '8K'
};
const AUDIO_QUALITY = {
  30216: '64K',
  30232: '132K',
  30280: '192K',
  30250: '杜比全景声',
  30251: 'Hi-Res无损',
  30259: 'Opus'
};

const MEDIA_EXT_REGEX = /\.(mp4|webm|mkv|avi|mov|flv|wmv|m4v|m4s|mp4s|mp3|wav|ogg|flac|aac|wma|m4a|opus|mid|midi|oga|weba|3gp|ts|m3u8|mpd|ism|f4v|f4a)(\?.*)?$/i;
const AUDIO_EXT_REGEX = /\.(mp3|wav|ogg|flac|aac|wma|m4a|f4a|opus|mid|midi|oga|weba)(\?.*)?$/i;
const VIDEO_EXT_REGEX = /\.(mp4|webm|mkv|avi|mov|flv|wmv|m4v|m4s|mp4s|3gp|ts|f4v)(\?.*)?$/i;
const STREAM_EXT_REGEX = /\.(m3u8|mpd|ism)(\?.*)?$/i;
const FORMAT_CODE_REGEX = /[\/-](\d{5,6})\.m4s(?:\?|$)/i;

// --- Options (enabled extensions) ---
function loadOptions(cb) {
  chrome.storage.local.get('options', function (data) {
    if (data.options && Array.isArray(data.options.enabledExts)) {
      enabledExts = {};
      data.options.enabledExts.forEach(function (e) { enabledExts[String(e).toLowerCase()] = true; });
    }
    if (cb) cb();
  });
}
loadOptions();
chrome.storage.onChanged.addListener(function (changes, area) {
  if (area === 'local' && changes.options && changes.options.newValue) {
    var exts = changes.options.newValue.enabledExts;
    if (Array.isArray(exts)) {
      enabledExts = {};
      exts.forEach(function (e) { enabledExts[String(e).toLowerCase()] = true; });
    }
  }
});

function extAllowed(url) {
  var m = url.match(/\.([a-z0-9]+)(?:\?|$)/i);
  if (!m) return true; // extension-less URLs rely on content-type
  var ext = m[1].toLowerCase();
  if (ALWAYS_ON_EXTS[ext]) return true;
  return enabledExts[ext] === true;
}

// --- Session persistence (best effort; survives SW restarts) ---
var storeDirty = false;
var persistWarned = 0;   // 上次警告时间，避免每 2 秒刷一条日志
function schedulePersist() {
  storeDirty = true;
}
setInterval(function () {
  if (!storeDirty) return;
  storeDirty = false;
  try {
    if (chrome.storage && chrome.storage.session) {
      chrome.storage.session.set({ mediaStore: mediaStore }).catch(function (err) {
        // 写失败最常见的原因是超配额（session 区 QUOTA_BYTES = 10MB）。原来这里
        // `.catch(function () {})` 全吞掉，超配额之后 SW 一被回收整个面板就空了，
        // 而且**没有任何报错** —— 排查时完全看不出原因。
        // 现在标记下次重试（否则这一批记录就永久丢了），并每分钟最多警告一次。
        storeDirty = true;
        var now = Date.now();
        if (typeof console !== 'undefined' && console.warn && now - persistWarned > 60000) {
          persistWarned = now;
          console.warn('[MediaCrawler] mediaStore 写入 storage.session 失败（可能超配额）：' +
            (err && err.message || err));
        }
      });
    }
  } catch (e) { /* storage.session unavailable */ }
}, 2000);

function restoreSession() {
  try {
    if (chrome.storage && chrome.storage.session) {
      chrome.storage.session.get('mediaStore', function (data) {
        if (data && data.mediaStore) {
          Object.keys(data.mediaStore).forEach(function (tabId) {
            mediaStore[tabId] = data.mediaStore[tabId];
          });
        }
      });
    }
  } catch (e) { /* unavailable */ }
}
restoreSession();

// --- webRequest capture ---
chrome.webRequest.onCompleted.addListener(
  function (details) {
    if (!details.url || details.url.startsWith('chrome-extension://')) return;
    if (details.tabId < 0) return;

    var ctype = getHeader(details.responseHeaders, 'content-type');
    // A recognised site url bypasses BOTH generic gates: 抖音 serves
    // extension-less paths (so isMediaUrl fails) and hands note images out as
    // image/webp (so hasMediaContentType fails too).
    var site = classifySite(details.url, ctype);
    if (!site) {
      if (!isMediaUrl(details.url) && !hasMediaContentType(details.responseHeaders)) return;
      if (!extAllowed(details.url)) return;
    }

    var clen = parseInt(getHeader(details.responseHeaders, 'content-length'), 10) || 0;

    // Bilibili / Douyin (and every DASH/MSE player) pull one big file down as
    // dozens of byte-range requests against the SAME url. In that case
    // content-length is the size of ONE fragment, never the size of the file —
    // the authoritative total only ever appears in Content-Range.
    //
    // Only the RESPONSE can tell us this: onCompleted exposes responseHeaders
    // but not requestHeaders (those live on onSendHeaders), and a Range request
    // header would be misleading anyway — a server that ignores Range answers
    // 200 with the entire file, which must not be reported as fragmented.
    var cr = parseContentRange(getHeader(details.responseHeaders, 'content-range'));
    var isFragment = !!cr || details.statusCode === 206;
    var fragBytes = cr ? (cr.end - cr.start + 1) : clen;
    // Without Content-Range we cannot know the total for a fragmented fetch, so
    // leave it unknown (0) rather than advertising a fragment as the file size.
    var total = cr ? cr.total : (isFragment ? 0 : clen);

    var detected = detect(details.url, ctype, clen, site);
    addMediaItem(details.tabId, {
      url: details.url,
      kind: detected.kind,
      code: detected.code || 0,
      quality: detected.quality || '',
      container: detected.container || '',
      groupId: detected.groupId || '',
      muxed: !!detected.muxed,
      live: !!detected.live,
      site: detected.site || '',
      origin: 'network',
      pageUrl: details.initiator || details.documentUrl || '',
      pageTitle: pageTitleOf(details.tabId),
      contentType: ctype,
      size: total,
      segmented: isFragment,
      fragmentBytes: fragBytes,
      acceptRanges: /bytes/i.test(getHeader(details.responseHeaders, 'accept-ranges')),
      timestamp: Date.now()
    });
    // 这个页面第一次抓到东西 —— 让页面内浮层出来（带一个「重建」按钮）。
    try {
      var n = Object.keys(mediaStore[details.tabId] || {}).length;
      if (n === 1) {
        chrome.tabs.sendMessage(details.tabId, { action: 'mediaSeen' }).catch(function () {});
      }
    } catch (e) { /* 没有内容脚本就算了 */ }
  },
  { urls: ['<all_urls>'] },
  // onCompleted accepts only responseHeaders / extraHeaders — passing
  // requestHeaders here throws and takes the whole service worker down with it.
  ['responseHeaders']
);

function getHeader(headers, name) {
  if (!headers) return '';
  for (var i = 0; i < headers.length; i++) {
    if (headers[i].name.toLowerCase() === name) return headers[i].value || '';
  }
  return '';
}

// "bytes 0-68399/187345219" -> { start, end, total }
// total is "*" for a 416 / unsatisfiable-range response.
function parseContentRange(value) {
  var m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(String(value || '').trim());
  if (!m) return null;
  return { start: parseInt(m[1], 10), end: parseInt(m[2], 10), total: m[3] === '*' ? 0 : parseInt(m[3], 10) };
}

function hasMediaContentType(headers) {
  var ct = getHeader(headers, 'content-type').toLowerCase();
  return /^(audio|video)\//.test(ct) || /mpegurl|dash\+xml|mp2t/.test(ct);
}

// --- Detection ---
function pathOf(url) {
  try { return new URL(url).pathname.toLowerCase(); }
  catch (e) { return String(url).toLowerCase().split('?')[0]; }
}

function isMediaUrl(url) {
  return MEDIA_EXT_REGEX.test(pathOf(url));
}

// Extract Bilibili-style DASH format code from .../<cid>-1-30080.m4s
function extractFormatCode(url) {
  var m = pathOf(url).match(FORMAT_CODE_REGEX);
  return m ? parseInt(m[1], 10) : 0;
}

// Pairing key: the path prefix with the track and format codes removed, so the
// video and audio renditions of one program collapse onto the same key.
// The track digit is optional: B站 writes .../<cid>-<track>-<qn>.m4s for the two
// renditions of a stream, but other CDNs omit it and vary only the quality code.
// Deliberately excludes origin/host: B站 (and many CDNs) serve audio and video
// from different mirror hosts (upos-sz-mirror08c / cos.* …), which previously
// split one program into two unpaired cards.
function buildGroupId(url, code) {
  if (!code) return '';
  try {
    var p = new URL(url).pathname;
    // B站 DASH 的地址形如 .../<cid>/<cid>-<track>-<qn>.m4s（2026-12-04 实测：
    //   https://cn-hljheb-ct-01-01.bilivideo.com/upgcxcode/72/90/44135679072/44135679072-1-30077.m4s）。
    //
    // 只认 cid。以前是拿整条路径当身份，但前缀里的 /upgcxcode/72/90/ 是 CDN 分片
    // 目录，不同节点会不一样（同一个视频能出现 /72/90/ 和 /72/91/），于是同一个视频
    // 被拆成两张一模一样的卡片。cid 才是视频身份，视频轨（-1-）和音频轨（-2-）
    // 也靠它配成一对。
    var m = /\/(\d{6,})\/\1(?:-\d{1,3})?-\d{5,6}\.m4s$/i.exec(p);
    if (m) return 'bili:' + m[1];
    // .../<cid>-<track>-<qn>.m4s  or  .../<cid>-<qn>.m4s. The track digit is
    // optional because B站 writes it for the two renditions of a stream while
    // other CDNs vary only the quality code. Stripping it is what lets the
    // video (...-1-30080) and audio (...-2-30280) of one program pair up.
    return 'path:' + p.replace(/(?:-\d{1,3})?-\d{5,6}\.m4s$/i, '');
  } catch (e) { return ''; }
}

function containerFromPath(path) {
  var m = path.match(/\.([a-z0-9]+)(?:\?|$)/);
  if (!m) return '';
  var ext = m[1];
  if (ext === 'm4s' || ext === 'mp4' || ext === 'mov' || ext === 'm4v') return 'mp4';
  if (ext === 'webm' || ext === 'weba') return 'webm';
  if (ext === 'ts') return 'ts';
  if (ext === 'm3u8') return 'hls';
  if (ext === 'mpd') return 'dash';
  if (ext === 'm4a' || ext === 'aac' || ext === 'mp3' || ext === 'flac' ||
      ext === 'ogg' || ext === 'oga' || ext === 'wav' || ext === 'opus') return ext;
  return ext;
}

function classifySite(url, contentType) {
  if (typeof SiteAdapters === 'undefined') return null;
  try { return SiteAdapters.classify(url, contentType); } catch (e) { return null; }
}

// Returns { kind, code, quality, groupId, container, muxed, live, site }
function detect(url, contentType, contentLength, site) {
  var path = pathOf(url);
  var code = extractFormatCode(url);
  var kind = 'unknown';

  // 1) Site adapters win outright — they encode knowledge the generic rules
  //    cannot recover from a url (extension-less paths, image transforms,
  //    streams that are already muxed).
  site = site || classifySite(url, contentType);
  if (site) {
    // 适配器是从 URL 形状推的，响应头描述的是**字节本身**。两者打架时听响应头的。
    // 只认 audio/* 这一个方向：CDN 经常把音频流标成 video/mp4（B站也是这样，见下面
    // format code 的注释），所以反向不能信 —— video/* 说明不了它不是音频。
    var act = (contentType || '').toLowerCase();
    var aKind = site.kind, aMuxed = !!site.muxed;
    if (/^audio\//.test(act) && aKind === 'video') { aKind = 'audio'; aMuxed = false; }
    return {
      kind: aKind,
      code: 0,
      quality: site.quality || '',
      groupId: site.groupId || '',
      container: site.container || '',
      muxed: aMuxed,
      live: !!site.live,
      site: site.site
    };
  }

  // 1) Bilibili / DASH format codes — most reliable signal for .m4s (CDNs often
  //    label audio streams as video/mp4), so check before Content-Type.
  if (code) {
    if (code >= 30200 && code <= 30299) {
      kind = 'audio';
    } else if (code >= 30000 && code <= 30199) {
      kind = 'video';
    } else if (code === 100022) {
      kind = 'audio';
    } else if (code >= 100023 && code <= 100199) {
      kind = 'video';
    }
  }

  // 2) Content-Type from response headers
  var ct = (contentType || '').toLowerCase();
  if (kind === 'unknown') {
    if (/^audio\//.test(ct)) kind = 'audio';
    else if (/^video\//.test(ct)) kind = 'video';
    else if (/mpegurl|dash\+xml|mp2t/.test(ct)) kind = 'stream';
  }

  // 3) URL extension
  if (kind === 'unknown') {
    if (STREAM_EXT_REGEX.test(path)) kind = 'stream';
    else if (AUDIO_EXT_REGEX.test(path)) kind = 'audio';
    else if (VIDEO_EXT_REGEX.test(path)) kind = 'video';
  }

  var container = containerFromPath(path);

  // A live FLV pull carries no Content-Length and never completes. Calling it an
  // ordinary video means the download hangs until the 30s stall watchdog fires;
  // as a stream the UI can refuse up front instead.
  if (container === 'flv' && kind === 'video') kind = 'stream';
  var live = container === 'flv' && !contentLength;

  var quality = '';
  if (code) {
    quality = (kind === 'audio' ? AUDIO_QUALITY[code] : VIDEO_QUALITY[code]) || ('编码' + code);
  }

  return {
    kind: kind,
    code: code,
    quality: quality,
    groupId: buildGroupId(url, code),
    container: container,
    muxed: false,
    live: live,
    site: ''
  };
}

// Size bookkeeping contract for a media item:
//   size          best known TOTAL file size in bytes (0 = still unknown)
//   segmented     true once this url was seen served as byte ranges
//   segmentCount  how many range requests we observed
//   capturedBytes how many bytes we watched go by (approximate: ranges may repeat)
// title.js 用 importScripts 注进来，正常情况一定在；万一哪天加载顺序被打乱，
// 退化成"有就用、没有就保持原样"，别为了一个文件名把整个嗅探搞挂。
function betterTitle(prev, next) {
  if (typeof PageTitle === 'undefined' || !PageTitle.better) return prev || next || '';
  return PageTitle.better(prev, next);
}

function addMediaItem(tabId, item) {
  // 记下这条 URL 属于哪个视频 —— 地址里的 token 拿 tabAwemeMap 反查。
  if (!item.awemeToken) item.awemeToken = mediaTokenOf(item.url);
  // 再记一个**时间归属**：抓它的那一刻，屏幕上正在放哪条。
  //
  // 这是 token 反查失效时的兜底。实测抖音首屏那批视频不是接口来的（RENDER_DATA
  // 水合完就被清空了，读不到），所以它们根本没有 id↔token 映射 —— 反查必然落空，
  // 于是"当前视频"筛不住任何东西，卡片里混着好几条。
  // 推荐流是一屏一条、顺序播放，所以"它上屏期间被请求的媒体就是它的"这个推断
  // 是成立的，而且不依赖抖音任何内部结构。
  // 归属先看 token 反查（精确），拿不到才用时间猜（抓取时屏幕上是谁）。
  //
  // 顺序不能反：抖音会把下一条的媒体**提前下好**，那些字节是在当前视频还挂在
  // 屏幕上时抓的 —— 时间猜测会把它算成当前这条，于是"标题对、内容不对"。
  // 反查表来自 feed 响应，token 和 aweme_id 出自同一个对象，不可能错。
  var tokId = (item.awemeToken && tabAwemeMap[tabId] && tabAwemeMap[tabId][item.awemeToken]) || '';
  // awemeExact：这个归属是**反查出来的**（准），还是按时间猜的（会错）。
  // 只有准的那些才配被改名 —— 猜错的条目一改名，就被"洗"成当前视频的标题，
  // 看着像同一条，实际是别的视频的资源（实测：音频轨 9.0MB 对 4.8MB）。
  item.awemeExact = !!tokId;
  if (tokId) item.awemeAtCapture = tokId;
  if (item.awemeAtCapture === undefined) item.awemeAtCapture = tabAwemeNow[tabId] || '';

  // 抖音：分组统一成 `dy:<aweme_id>`。
  // feed 给的条目（groupId 自带 aweme_id）和网络抓到的条目（groupId 是按路径算的）
  // 必须落进同一组，否则同一个视频会变成好几张卡片 —— 实测一次出现 4 张，
  // 57.7MB / 209.4MB / 1.2MB 混在一起，根本分不清哪张是当前这条。
  if (item.site === 'douyin' || item.awemeToken) {
    var aid = tokId || item.awemeAtCapture || '';
    if (aid) item.groupId = 'dy:' + aid;
  }

  if (!mediaStore[tabId]) mediaStore[tabId] = {};
  var existing = mediaStore[tabId][item.url];

  if (!existing) {
    item.capturedBytes = item.segmented ? (item.fragmentBytes || 0) : 0;
    item.segmentCount = item.segmented ? 1 : 0;
    delete item.fragmentBytes;
    if (isNetworkOrigin(item.origin)) noteHit(item, Date.now());
    else { item.domSeen = Date.now(); item.hits = []; }
    mediaStore[tabId][item.url] = item;
    item.seq = ++storeSeq;
    // 只在**新增**条目时裁剪：更新已有条目不会让总数变大，没必要每次都排序。
    pruneMediaStore(tabId);
    schedulePersist();
    return;
  }

  // Upgrade with stronger signals
  if (item.contentType && !existing.contentType) existing.contentType = item.contentType;
  // 标题**可以升级**，不能先到先得。
  // 先到先得是错的：第一次扫描常赶在弹层正文渲染出来之前，拿到的是兜底名
  // （douyin_762813…），之后每次扫描拿到的真正文都被这一行丢掉 —— 表现就是
  // "正文明明在页面上，文件名却一直是那串数字"。判据在 PageTitle 里，能测。
  if (item.pageTitle) {
    // feed 给的条目（origin: 'aweme'）标题是**权威的**：desc 和这条 URL 出自同一个
    // aweme 对象，不可能张冠李戴。而 betterTitle 的规则是"同档保持先到的"，
    // 会把先入库的旧标题一直压着 —— 表现就是"大小变了、名字还是上一个视频的"。
    if (item.origin === 'aweme') existing.pageTitle = item.pageTitle;
    else existing.pageTitle = betterTitle(existing.pageTitle, item.pageTitle);
  }
  if (item.quality && !existing.quality) existing.quality = item.quality;
  if (item.code && !existing.code) existing.code = item.code;
  if (item.groupId && !existing.groupId) existing.groupId = item.groupId;
  if (item.container && !existing.container) existing.container = item.container;
  if (item.acceptRanges) existing.acceptRanges = true;
  // Network/header detection wins over unknown DOM guesses
  if (existing.kind === 'unknown' && item.kind !== 'unknown') existing.kind = item.kind;

  // A later observation carrying a real total always beats an earlier guess —
  // this is what makes "66.8KB" grow into the actual 178MB.
  if (item.size > existing.size) existing.size = item.size;

  if (item.segmented) {
    existing.segmented = true;
    existing.segmentCount = (existing.segmentCount || 0) + 1;
    existing.capturedBytes = (existing.capturedBytes || 0) + (item.fragmentBytes || 0);
  } else if (item.size && !existing.capturedBytes) {
    existing.capturedBytes = item.size;
  }

  // timestamp 只由**网络**观测推进 —— 见 noteHit 上面的注释。DOM 每次扫描都
  // 重报一遍，让它推进的话"哪条最近被请求过"就退化成"哪条最后被扫描到"，
  // 而那个顺序说明不了任何事。
  if (isNetworkOrigin(item.origin)) noteHit(existing, Date.now());
  else existing.domSeen = Date.now();
  schedulePersist();
}

// --- Message handling ---

// ================= 下载队列 =================
//
// 队列在后台（service worker）里维护，执行放在 offscreen 文档里 —— 这样用户关掉
// 页面任务也不会死（内容脚本一死，在它里面跑的任务就跟着没了）。
// 状态写进 chrome.storage.session：SW 被回收再唤醒也能接着显示。
//
// 任务：{ id, title, kind:'hls'|'raw', url, base, filename, tabId, expectedSize,
//         status:'queued'|'running'|'done'|'failed', percent, label, error,
//         loaded, total, speed, fileSize }
// loaded / total / speed 是「下载明细」用的：已下载字节、总字节（未知为 0）、
// 当前速率（字节/秒）。界面拿它们算大小、速率和剩余时间。
var dlQueue = [];
var dlRunning = false;
var offscreenReady = false;
// taskId -> 取消兜底定时器（offscreen 没回 queueDone 时强制收尾）。不写进 storage。
var cancelTimers = {};

// 删掉任务留在 OPFS 的成品（「待保存」任务被移除 / 清理时）
function discardTaskFile(taskId) {
  try {
    chrome.runtime.sendMessage({ target: 'offscreen', action: 'discard', taskId: taskId }).catch(function () {});
  } catch (e) {}
}

// ================= 节目卡片状态（已下载 / 待另存） =================
// tabId -> { cardKey: { status:'done'|'unsaved', source:'queue'|'page', taskId?, key?, filename? } }
// 弹窗里对应的节目卡片：status 有值 → 金边；status==='unsaved' → 多一个「另存」按钮。
var tabCards = {};
function saveCards() {
  try { chrome.storage.session.set({ mcCards: tabCards }); } catch (e) {}
}
try {
  chrome.storage.session.get('mcCards', function (r) {
    if (r && r.mcCards) tabCards = r.mcCards;
  });
} catch (e) {}

function setCardState(tabId, key, state) {
  if (!tabId || !key) return;
  if (!tabCards[tabId]) tabCards[tabId] = {};
  if (state) tabCards[tabId][key] = state;
  else delete tabCards[tabId][key];
  if (!Object.keys(tabCards[tabId]).length) delete tabCards[tabId];
  saveCards();
}
// 待另存的任务被移除 / 清理 → 卡片上的「另存」也该消失
function clearUnsavedCardByTask(tabId, taskId) {
  var m = tabCards[tabId];
  if (!m) return;
  var changed = false;
  Object.keys(m).forEach(function (k) {
    var st = m[k];
    if (st && st.source === 'queue' && st.taskId === taskId && st.status === 'unsaved') {
      delete m[k];
      changed = true;
    }
  });
  if (changed) saveCards();
}

// ---- 页面内任务（B站/抖音）的保存监视 ----
// 这些任务在页面里用 <a download> 保存，扩展拿不到回调。靠 chrome.downloads 的
// onCreated / onChanged 观察这次下载：
//   complete → 卡片金边「已下载」；interrupted（用户取消）或 1.5 秒内没创建 → 待另存
// 内容脚本在内存里留着成品，点卡片「另存」时重新触发一次保存。
var saveWatches = [];
var internalSaves = [];   // offscreen 自己的保存（chrome.downloads / anchor），别误配给页面任务
var watchSeq = 0;
// 页面内任务（B站/抖音）成品的扩展保存：saveId -> { tabId, key, filename, at }
// 内容脚本把成品分块发给后台 → 转发 offscreen 写 OPFS → 后台 chrome.downloads 保存。
var pageSaves = {};

function baseNameOf(p) {
  var t = String(p || '').replace(/\\/g, '/');
  var i = t.lastIndexOf('/');
  return i === -1 ? t : t.slice(i + 1);
}
function isCancelReason(err) { return /cancel/i.test(String(err || '')); }

function resolveSaveWatch(w, status) {
  if (!w || w.resolved === 'done') return;
  if (w.resolved === status) return;
  w.resolved = status;
  var tabId = w.tabId, key = w.key;
  if (!tabId || !key) return;
  setCardState(tabId, key, {
    status: status === 'done' ? 'done' : 'unsaved',
    source: 'page',
    key: key,
    filename: w.filename || ''
  });
  try {
    chrome.tabs.sendMessage(tabId, {
      action: 'saveWatchResult', key: key, ok: status === 'done', cancelled: status !== 'done'
    }).catch(function () {});
  } catch (e) {}
}

function saveQueue() {
  try { chrome.storage.session.set({ mcQueue: dlQueue }); } catch (e) {}
}

function broadcastQueue() {
  try {
    chrome.runtime.sendMessage({ action: 'queueUpdate', queue: dlQueue }).catch(function () {});
  } catch (e) {}
  // 页面内浮层也要看到队列（内容脚本收不到 runtime.sendMessage，只能 tabs.sendMessage）
  try {
    var seen = {};
    for (var i = 0; i < dlQueue.length; i++) {
      var tid = dlQueue[i].tabId;
      if (tid === undefined || tid === null || seen[tid]) continue;
      seen[tid] = 1;
      chrome.tabs.sendMessage(tid, { action: 'queueState', queue: dlQueue }).catch(function () {});
    }
  } catch (e) {}
}

// 扩展更新后，旧的 offscreen 文档可能还活着（hasDocument() 仍为 true）——
// 那样就会一直跑旧代码。这里按版本号检测：版本变了就关掉重建。
try {
  var mcVer = chrome.runtime.getManifest().version;
  chrome.storage.local.get('mcVer', function (r) {
    if (!r || r.mcVer !== mcVer) {
      try { chrome.storage.local.set({ mcVer: mcVer }); } catch (e) {}
      offscreenReady = false;
      if (chrome.offscreen && chrome.offscreen.closeDocument) {
        chrome.offscreen.closeDocument().catch(function () {});
      }
    }
  });
} catch (e) {}

function ensureOffscreen() {
  if (offscreenReady) return Promise.resolve();
  var create = function () {
    return chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['BLOBS'],
      justification: '在后台下载并合成音视频文件（关闭页面后继续下载）'
    }).then(function () { offscreenReady = true; });
  };
  // 扩展更新后旧的 offscreen 文档可能还活着（hasDocument() 仍 true）——
  // 直接复用就会一直跑旧代码。所以：存在就先关掉，再按当前版本重建。
  // 队列是顺序执行的（dlRunning 时不会走到这里），关掉重建不会打断正在跑的任务。
  if (chrome.offscreen && chrome.offscreen.hasDocument) {
    return chrome.offscreen.hasDocument().then(function (has) {
      if (!has) return create();
      return chrome.offscreen.closeDocument().catch(function () {}).then(create);
    }).catch(create);
  }
  return create().catch(function (e) {
    if (String(e && e.message || e).indexOf('single offscreen') !== -1) { offscreenReady = true; return; }
    throw e;
  });
}

function pumpQueue() {
  if (dlRunning) return;
  var next = null;
  for (var i = 0; i < dlQueue.length; i++) {
    if (dlQueue[i].status === 'queued') { next = dlQueue[i]; break; }
  }
  if (!next) return;
  dlRunning = true;
  next.status = 'running';
  next.startedAt = Date.now();
  if (next.resave) {
    // 重新保存：成品已经在 OPFS 里，只等用户选保存位置，不重新下载
    next.percent = 100;
    next.speed = 0;
    next.label = '等待选择保存位置…';
  } else {
    next.percent = 0;
    next.loaded = 0;
    next.speed = 0;
    next.total = next.expectedSize || next.total || 0;
    next.label = '准备中…';
  }
  saveQueue();
  broadcastQueue();
  ensureOffscreen().then(function () {
    if (next.resave) {
      return chrome.runtime.sendMessage({ target: 'offscreen', action: 'save', task: next });
    }
    return chrome.runtime.sendMessage({ target: 'offscreen', action: 'run', task: next });
  }).catch(function (e) {
    next.status = 'failed';
    next.error = '无法启动下载引擎：' + (e && e.message || e);
    dlRunning = false;
    saveQueue();
    broadcastQueue();
    pumpQueue();
  });
}

function finishQueueTask(taskId, ok, err, extra) {
  extra = extra || {};
  var found = null;
  for (var i = 0; i < dlQueue.length; i++) {
    if (dlQueue[i].id === taskId) { found = dlQueue[i]; break; }
  }
  // 已经收尾过的任务（取消兜底先跑完、offscreen 的 queueDone 后到）直接忽略：
  // 不能把 dlRunning 再清一次，否则会把正在跑的下一个任务也放行、并发跑两个。
  if (!found || found.status !== 'running') return;
  if (cancelTimers[taskId]) { clearTimeout(cancelTimers[taskId]); delete cancelTimers[taskId]; }
  var t = found;
  t.cancelling = false;
  t.resave = false;
  t.speed = 0;
  if (extra.saveCancelled) {
    // 用户在保存位置对话框点了取消：成品还在 OPFS，任务转「待保存」，可重新保存
    t.status = 'unsaved';
    t.percent = 100;
    t.label = '已取消保存';
    t.error = '';
    if (extra.fileSize) { t.fileSize = extra.fileSize; t.loaded = extra.fileSize; t.total = extra.fileSize; }
    if (extra.filename) t.filename = extra.filename;
    if (extra.buildMode) t.buildMode = extra.buildMode;
    t.finishedAt = Date.now();
  } else if (extra.cancelled) {
    t.status = 'cancelled';
    t.label = '已取消';
    t.error = '';
    t.finishedAt = Date.now();
  } else {
    t.status = ok ? 'done' : 'failed';
    t.percent = ok ? 100 : t.percent;
    t.label = ok ? '完成' : '失败';
    if (err) t.error = err;
    if (extra.filename) t.filename = extra.filename;
    if (extra.skipped) t.skipped = extra.skipped;
    // 断点续传：这一轮有多少片是从本地缓存读的（0 / undefined 表示全新下载）
    if (extra.resumed) t.resumed = extra.resumed;
    if (extra.fileSize) {
      t.fileSize = extra.fileSize;
      // 成品字节数就是最终大小：HLS 没有总大小时，完成后也能显示准确数字
      t.loaded = extra.fileSize;
      t.total = extra.fileSize;
    } else if (ok && !t.loaded && t.total) {
      t.loaded = t.total;
    }
    if (extra.via) t.via = extra.via;
    if (extra.buildMode) t.buildMode = extra.buildMode;
    t.finishedAt = Date.now();
  }
  if (t.tabId) {
    try {
      chrome.tabs.sendMessage(t.tabId, {
        action: 'dlProgress', done: true, ok: ok && !extra.cancelled, cancelled: !!extra.cancelled
      }).catch(function () {});
    } catch (e) {}
  }
  // 节目卡片状态：下载成功 → 金边「已下载」；保存位置被取消 → 金边「待另存」
  // 页面内任务（t.page）的卡片状态由内容脚本的 pageSaveDone 管（source:'page'），
  // 这里不动，避免把「待另存」覆盖成「已下载」。
  if (t.cardKey && !t.page) {
    if (extra.saveCancelled) {
      setCardState(t.tabId, t.cardKey, {
        status: 'unsaved', source: 'queue', taskId: t.id, filename: t.filename || ''
      });
    } else if (ok) {
      setCardState(t.tabId, t.cardKey, {
        status: 'done', source: 'queue', taskId: t.id, filename: t.filename || ''
      });
    }
  }
  // 页面内任务不占 offscreen 的执行位：不能动 dlRunning / 不触发 pumpQueue，
  // 否则会把正在跑的后台队列任务放行成并发两个。
  if (!t.page) {
    dlRunning = false;
    pumpQueue();
  }
  saveQueue();
  broadcastQueue();
}

function loadQueue() {
  try {
    chrome.storage.session.get('mcQueue', function (r) {
      if (r && r.mcQueue && r.mcQueue.length) {
        dlQueue = r.mcQueue;
        // SW 重启前正在跑的任务已经断了（offscreen 可能也一起没了）—— 标失败别卡队列
        dlQueue.forEach(function (t) {
          if (t.status === 'running') { t.status = 'failed'; t.error = '扩展重启，任务已中断'; t.speed = 0; }
          t.cancelling = false;
          t.resave = false;
        });
        broadcastQueue();
        pumpQueue();
      }
    });
  } catch (e) {}
}
try { loadQueue(); } catch (e) {}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  // ---- 页面内任务（B站/抖音）的扩展保存 ----
  // 内容脚本分块把成品传过来：offscreen 写 OPFS 后生成扩展同源 blob URL，再交给
  // 后台 chrome.downloads 保存（等落盘/取消）。页面里 <a download> 大 blob 弹另存为
  // 会把 Chrome 卡死，所以这里不再走页面保存。
  if (msg.action === 'pageSaveBegin') {
    var psTab = sender && sender.tab ? sender.tab.id : -1;
    if (psTab < 0 || !msg.saveId) { sendResponse({ ok: false, error: '缺少页面上下文' }); return; }
    var psNow = Date.now();
    Object.keys(pageSaves).forEach(function (k) {
      if (psNow - pageSaves[k].at > 15 * 60000) delete pageSaves[k];
    });
    pageSaves[msg.saveId] = {
      tabId: psTab, key: msg.key || '', filename: msg.filename || '', at: psNow
    };
    ensureOffscreen().then(function () {
      return chrome.runtime.sendMessage({
        target: 'offscreen', action: 'saveBegin',
        saveId: msg.saveId, filename: msg.filename || ''
      });
    }).then(function () {
      sendResponse({ ok: true });
    }).catch(function (e) {
      delete pageSaves[msg.saveId];
      sendResponse({ ok: false, error: String(e && e.message || e) });
    });
    return true;
  }
  if (msg.action === 'pageSaveChunk') {
    chrome.runtime.sendMessage({
      target: 'offscreen', action: 'saveChunk', saveId: msg.saveId, data: msg.data
    }).then(function () {
      sendResponse({ ok: true });
    }).catch(function (e) {
      sendResponse({ ok: false, error: String(e && e.message || e) });
    });
    return true;
  }
  if (msg.action === 'pageSaveEnd') {
    chrome.runtime.sendMessage({
      target: 'offscreen', action: 'saveEnd', saveId: msg.saveId
    }).then(function () {
      sendResponse({ ok: true });
    }).catch(function (e) {
      sendResponse({ ok: false, error: String(e && e.message || e) });
    });
    return true;
  }
  if (msg.action === 'pageSaveDone') {
    // offscreen 保存完成 / 用户取消另存为：更新卡片状态并通知内容脚本
    var psv = pageSaves[msg.saveId];
    if (psv) {
      delete pageSaves[msg.saveId];
      if (psv.tabId >= 0) {
        if (psv.key) {
          setCardState(psv.tabId, psv.key, {
            status: msg.ok ? 'done' : 'unsaved',
            source: 'page',
            key: psv.key,
            filename: psv.filename || ''
          });
        }
        try {
          chrome.tabs.sendMessage(psv.tabId, {
            action: 'pageSaveDone', saveId: msg.saveId, ok: !!msg.ok,
            cancelled: !!msg.cancelled, error: msg.error || ''
          }).catch(function () {});
          if (psv.key) {
            chrome.tabs.sendMessage(psv.tabId, {
              action: 'saveWatchResult', key: psv.key, ok: !!msg.ok, cancelled: !msg.ok
            }).catch(function () {});
          }
        } catch (e) {}
      }
    }
    sendResponse({ ok: true });
    return;
  }

  // ---- 页面内任务的保存监视 ----
  if (msg.action === 'saveWatch') {
    var wtab = sender && sender.tab ? sender.tab.id : -1;
    var now = Date.now();
    saveWatches = saveWatches.filter(function (x) {
      return x.resolved !== 'done' && now - x.createdAt < 300000;
    });
    if (wtab >= 0 && msg.key) {
      var w = {
        id: ++watchSeq, tabId: wtab, key: msg.key, filename: msg.filename || '',
        createdAt: now, dlId: null, resolved: '', timer: null
      };
      saveWatches.push(w);
      // 1.5 秒内 onCreated 没来 → 多半是另存为窗口被取消了（先标待另存；之后下载
      // 若真的完成，onCreated/onChanged 还能把它升级成「已下载」）
      w.timer = setTimeout(function () {
        w.timer = null;
        if (!w.dlId && !w.resolved) resolveSaveWatch(w, 'unsaved');
      }, 1500);
    }
    sendResponse({ ok: true });
    return;
  }
  if (msg.action === 'internalSaveBegin') {
    internalSaves.push({ base: baseNameOf(msg.filename), at: Date.now() });
    sendResponse({ ok: true });
    return;
  }
  if (msg.action === 'internalSaveEnd') {
    var ib = baseNameOf(msg.filename);
    for (var ii = internalSaves.length - 1; ii >= 0; ii--) {
      if (internalSaves[ii].base === ib) { internalSaves.splice(ii, 1); break; }
    }
    sendResponse({ ok: true });
    return;
  }

  if (msg.action === 'mediaFound') {
    var tabId = sender.tab ? sender.tab.id : -1;
    if (tabId >= 0) {
      if (msg.pageTitle) rememberPageTitle(tabId, msg.pageTitle);
      if (!msg.url || msg.url.startsWith('blob:') || msg.url.startsWith('data:')) return;
      var mSite = classifySite(msg.url, msg.contentType || '');
      if (!mSite) {
        if (!isMediaUrl(msg.url) && !/^(audio|video)\//.test((msg.contentType || '').toLowerCase())) return;
        if (!extAllowed(msg.url)) return;
      }
      var d = detect(msg.url, msg.contentType || '', 0, mSite);
      addMediaItem(tabId, {
        url: msg.url,
        kind: d.kind,
        code: d.code || 0,
        quality: d.quality || '',
        container: d.container || '',
        groupId: d.groupId || '',
        muxed: !!d.muxed,
        live: !!d.live,
        site: d.site || '',
        origin: 'network-intercepted',
        pageUrl: msg.pageUrl || '',
        pageTitle: msg.pageTitle || pageTitleOf(tabId),
        contentType: msg.contentType || '',
        size: 0,
        timestamp: Date.now()
      });
    }
    return;
  }

  if (msg.action === 'pageInfo') {
    var pTabId = sender.tab ? sender.tab.id : -1;
    if (pTabId >= 0) {
      if (msg.since !== undefined) tabPageSince[pTabId] = msg.since;
      // 标题到这一版可能才变真（document_start 那次只能是兜底名），所以：
      //   1. 记下它（换页面上下文就直接替换，同一上下文就升级）
      //   2. 把**这个页面里已经抓到的**条目补上名字 —— 不回填的话，先抓到的分片
      //      会一直冻着 "bilibili"/"douyin"，弹窗取到哪条全看运气，就是「时有时无」。
      if (msg.pageTitle) {
        var how = rememberPageTitle(pTabId, msg.pageTitle, msg.since, msg.titleSource);
        // 抖音（有 awemeId）改名只走 retitleByAweme —— 它只动反查确认过的条目。
        // 时间窗那套（retitleItems）在这里会把"按时间猜错"的条目一起洗掉，
        // 表现就是别的视频的音轨也挂上了当前标题。
        if (msg.awemeId) retitleByAweme(pTabId, msg.awemeId, msg.pageTitle);
        else if (how !== 'kept') retitleItems(pTabId, msg.pageTitle, msg.since, true);
      }
      // '' 是有意义的值（这个页面没有"当前视频"这个锚点），要如实记下来
      if (msg.awemeId !== undefined) {
        var changed = tabAwemeNow[pTabId] !== msg.awemeId;
        tabAwemeNow[pTabId] = msg.awemeId;
        // 换片了：让弹窗立刻重画（它会按新的当前视频重新筛）。
        // 这里**不删记录** —— 理由见 currentTokenOf 上面的注释（预加载）。
        if (changed) notifyPopups();
      }
    }
    return;
  }

  // 排查用：把 popup 依赖的那几样后台状态原样吐出来（配合控制台的 [MC] 日志用）。
  if (msg.action === 'debugSnapshot') {
    var dTab = sender && sender.tab ? sender.tab.id : -1;
    var store = mediaStore[dTab] || {};
    var urls = Object.keys(store);
    sendResponse({
      tabId: dTab,
      mediaCount: urls.length,
      withToken: urls.filter(function (u) { return !!store[u].awemeToken; }).length,
      currentAwemeId: tabAwemeNow[dTab],
      awemeMapSize: Object.keys(tabAwemeMap[dTab] || {}).length
    });
    return; // sync
  }

  // 内容脚本从 feed 接口响应里读出来的 视频id ↔ 媒体 token（见 tabAwemeMap）。
  if (msg.action === 'awemeMap') {
    var aTab = sender.tab ? sender.tab.id : -1;
    if (aTab >= 0 && msg.token && msg.awemeId) {
      if (!tabAwemeMap[aTab]) tabAwemeMap[aTab] = {};
      tabAwemeMap[aTab][msg.token] = msg.awemeId;
      fixItemsByToken(aTab, msg.token, msg.awemeId);
    }
    return;
  }

  if (msg.action === 'addDomMedia') {
    var tId = (sender && sender.tab && sender.tab.id !== undefined) ? sender.tab.id : msg.tabId;
    (msg.items || []).forEach(function (raw) {
      if (!raw.url || /^blob:|^data:|^chrome-extension:/.test(raw.url)) return;
      var dSite = classifySite(raw.url, '');
      var d = detect(raw.url, '', 0, dSite);
      // Element tag is a decent hint when the URL itself is ambiguous
      if (d.kind === 'unknown') {
        if (raw.tag === 'audio') d.kind = 'audio';
        else if (raw.tag === 'video') d.kind = 'video';
      }
      if (!dSite) {
        if (d.kind === 'unknown' && !isMediaUrl(raw.url)) return;
        if (!extAllowed(raw.url)) return;
      }
      addMediaItem(tId, {
        url: raw.url,
        kind: d.kind,
        code: d.code || 0,
        quality: d.quality || '',
        container: d.container || '',
        // The DOM is the only place that knows which note an image belongs to,
        // so its hint overrides the adapter's (empty) value.
        // 内容脚本能给出更准的分组（比如抖音按 aweme_id），优先用它。
        groupId: raw.groupId || (raw.noteId ? ('dy:note:' + raw.noteId) : (d.groupId || '')),
        muxed: !!d.muxed,
        live: !!d.live,
        site: d.site || '',
        origin: raw.origin || 'dom',
        // feed 里的地址自带 aweme_id，比"抓取时屏幕上是谁"更准 —— 直接用它
        awemeAtCapture: raw.awemeAtCapture,
        pageUrl: raw.pageUrl || '',
        pageTitle: raw.pageTitle || pageTitleOf(tId),
        contentType: '',
        // feed 给的准确字节数 —— 下载端靠它判断完整性
        size: raw.size || 0,
        title: raw.title || '',
        timestamp: Date.now()
      });
    });
    sendResponse({ success: true });
    return;
  }

  if (msg.action === 'getMedia') {
    var items = [];
    if (mediaStore[msg.tabId]) {
      Object.keys(mediaStore[msg.tabId]).forEach(function (k) {
        items.push(mediaStore[msg.tabId][k]);
      });
    }
    items.sort(function (a, b) { return b.timestamp - a.timestamp; });
    // 顺带把 视频id↔媒体token 的表、以及**当前**在播视频的 id 给 popup ——
    // 它要靠这两样把节目区收窄到当前视频。currentAwemeId 每次都要给：popup 是
    // 一边轮询一边渲染的，只在打开时取一次会一直停在第一条（见 tabAwemeNow）。
    // 没见过这个字段的 tab 给 undefined，popup 就保留自己扫描时拿到的值。
    sendResponse({
      media: items,
      awemeMap: tabAwemeMap[msg.tabId] || {},
      currentAwemeId: tabAwemeNow[msg.tabId],
      // 当前页面上下文的起点。popup 每次轮询都要刷，否则开着面板换视频时
      // 它一直用打开那一刻的值，上一个视频的资源会一直算在"当前页面"里。
      pageSince: tabPageSince[msg.tabId],
      // 节目卡片状态（已下载 / 待另存），弹窗据此给卡片加金边和「另存」按钮
      cardStates: tabCards[msg.tabId] || {}
    });
    return; // sync
  }

  if (msg.action === 'clearMedia') {
    // 内容脚本发起的（页面内一键重建）没有 msg.tabId —— 用它自己的 tab。
    // sender.tab.id 也比 msg.tabId 可信：后者是消息体里写的，谁都能伪造。
    var cTab = (sender && sender.tab && sender.tab.id !== undefined) ? sender.tab.id : msg.tabId;
    delete mediaStore[cTab];
    // 映射**不清** —— 它是"哪个视频对应哪个地址"，跟"抓到了哪些媒体"无关，
    // 清掉的话再刷回看过的视频又得重新等接口响应。
    schedulePersist();
    sendResponse({ success: true });
    return;
  }

  // ---- 下载队列 ----
  if (msg.action === 'queueEnqueue') {
    var qtask = msg.task || {};
    if (!qtask.id) qtask.id = 'q-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
    if (qtask.page) {
      // 页面内任务（B站/抖音）：执行在内容脚本里，后台只维护队列条目 ——
      // 弹窗「下载队列」区和页面浮层 HUD 复用同一套展示（进度/大小/速度/取消/完成）。
      // 不占 dlRunning、不进 offscreen pumpQueue。
      if (!qtask.tabId && sender && sender.tab && sender.tab.id !== undefined) {
        qtask.tabId = sender.tab.id;
      }
      for (var pe = dlQueue.length - 1; pe >= 0; pe--) {
        if (dlQueue[pe].id === qtask.id) dlQueue.splice(pe, 1);
      }
      qtask.status = 'running';
      qtask.percent = 0;
      qtask.loaded = 0;
      qtask.speed = 0;
      qtask.total = qtask.expectedSize || 0;
      qtask.label = '准备中…';
      qtask.createdAt = Date.now();
      qtask.startedAt = qtask.createdAt;
      dlQueue.push(qtask);
      saveQueue();
      broadcastQueue();
      sendResponse({ ok: true, id: qtask.id });
      return;
    }
    qtask.status = 'queued';
    qtask.percent = 0;
    qtask.loaded = 0;
    qtask.speed = 0;
    qtask.total = qtask.expectedSize || 0;
    qtask.label = '排队中…';
    qtask.createdAt = Date.now();
    dlQueue.push(qtask);
    saveQueue();
    broadcastQueue();
    pumpQueue();
    sendResponse({ ok: true, id: qtask.id });
    return;
  }
  if (msg.action === 'queueList') {
    sendResponse({ queue: dlQueue });
    return;
  }
  if (msg.action === 'queueRemove') {
    for (var qi = dlQueue.length - 1; qi >= 0; qi--) {
      if (dlQueue[qi].id === msg.id && dlQueue[qi].status !== 'running') {
        if (dlQueue[qi].status === 'unsaved') {
          discardTaskFile(dlQueue[qi].id);
          clearUnsavedCardByTask(dlQueue[qi].tabId, dlQueue[qi].id);
        }
        dlQueue.splice(qi, 1);
      }
    }
    saveQueue(); broadcastQueue();
    sendResponse({ ok: true });
    return;
  }
  if (msg.action === 'queueClearDone') {
    dlQueue.forEach(function (t) {
      if (t.status === 'unsaved') {
        discardTaskFile(t.id);
        clearUnsavedCardByTask(t.tabId, t.id);
      }
    });
    dlQueue = dlQueue.filter(function (t) { return t.status === 'queued' || t.status === 'running'; });
    saveQueue(); broadcastQueue();
    sendResponse({ ok: true });
    return;
  }
  if (msg.action === 'queueProgress') {
    var pt = null;
    for (var pi = 0; pi < dlQueue.length; pi++) {
      if (dlQueue[pi].id === msg.taskId) { pt = dlQueue[pi]; break; }
    }
    // 只认还在跑的任务：取消之后迟到的进度不能把「已取消」改回「下载中…」
    if (pt && pt.status === 'running') {
      pt.percent = msg.percent || 0;
      if (!pt.cancelling) pt.label = msg.label || '';
      if (typeof msg.loaded === 'number') pt.loaded = msg.loaded;
      if (typeof msg.total === 'number' && msg.total > 0) pt.total = msg.total;
      if (typeof msg.speed === 'number') pt.speed = msg.speed;
      if (pt.tabId) {
        try {
          chrome.tabs.sendMessage(pt.tabId, {
            action: 'dlProgress', percent: pt.percent, label: pt.label,
            loaded: pt.loaded || 0, total: pt.total || 0, speed: pt.speed || 0
          }).catch(function () {});
        } catch (e) {}
      }
      broadcastQueue();
    }
    return;
  }
  // 重新保存：上次选保存位置时点了取消，成品还在 OPFS —— 重新走一遍保存，不用重下
  if (msg.action === 'queueResave') {
    var rid = msg.id || msg.taskId;
    var rt = null;
    for (var ri = 0; ri < dlQueue.length; ri++) {
      if (dlQueue[ri].id === rid) { rt = dlQueue[ri]; break; }
    }
    if (!rt) { sendResponse({ ok: false, error: '任务不存在' }); return; }
    if (rt.status !== 'unsaved') { sendResponse({ ok: false, error: '当前状态不能重新保存' }); return; }
    rt.resave = true;
    rt.status = 'queued';
    rt.percent = 100;
    rt.label = '等待重新保存…';
    rt.speed = 0;
    rt.error = '';
    saveQueue();
    broadcastQueue();
    pumpQueue();
    sendResponse({ ok: true });
    return;
  }
  // 取消下载：排队中的直接标「已取消」；正在跑的通知 offscreen 停（abort + 删半成品）
  if (msg.action === 'queueCancel') {
    var cid = msg.id || msg.taskId;
    var ct = null;
    for (var ci = 0; ci < dlQueue.length; ci++) {
      if (dlQueue[ci].id === cid) { ct = dlQueue[ci]; break; }
    }
    if (!ct) { sendResponse({ ok: false, error: '任务不存在' }); return; }
    if (ct.status === 'queued') {
      // 排队中的「重新保存」被取消：临时成品也没用了，一起删掉
      if (ct.resave) discardTaskFile(ct.id);
      ct.resave = false;
      ct.status = 'cancelled';
      ct.label = '已取消';
      ct.speed = 0;
      ct.finishedAt = Date.now();
      saveQueue();
      broadcastQueue();
      sendResponse({ ok: true });
      return;
    }
    if (ct.status === 'running' && !ct.cancelling) {
      // 正在等保存对话框的任务：只能直接关掉对话框（会回到「待保存」），不能后台取消
      if (ct.resave) { sendResponse({ ok: false, error: '正在保存，请在保存对话框里取消' }); return; }
      ct.cancelling = true;
      ct.label = '正在取消…';
      saveQueue();
      broadcastQueue();
      if (ct.page) {
        // 页面内任务：通知内容脚本取消（下一次进度回调中止抓取）
        try {
          chrome.tabs.sendMessage(ct.tabId, { action: 'cancelJob', jobId: ct.id }).catch(function () {});
        } catch (e) {}
        cancelTimers[ct.id] = setTimeout(function () {
          delete cancelTimers[ct.id];
          if (ct.status === 'running' && ct.cancelling) {
            finishQueueTask(ct.id, false, '', { cancelled: true });
          }
        }, 5000);
        sendResponse({ ok: true });
        return;
      }
      try {
        chrome.runtime.sendMessage({ target: 'offscreen', action: 'cancel', taskId: ct.id }).catch(function () {});
      } catch (e) {}
      // 兜底：offscreen 没回 queueDone（文档被回收 / 卡死）时 2 秒后强制收尾
      cancelTimers[ct.id] = setTimeout(function () {
        delete cancelTimers[ct.id];
        if (ct.status === 'running' && ct.cancelling) {
          finishQueueTask(ct.id, false, '', { cancelled: true });
        }
      }, 2000);
      sendResponse({ ok: true });
      return;
    }
    sendResponse({ ok: true });
    return;
  }
  if (msg.action === 'queueDone') {
    finishQueueTask(msg.taskId, !!msg.ok, msg.error || '', {
      filename: msg.filename, skipped: msg.skipped, fileSize: msg.fileSize, via: msg.via,
      buildMode: msg.buildMode, cancelled: !!msg.cancelled, saveCancelled: !!msg.saveCancelled,
      resumed: msg.resumed
    });
    return;
  }
  if (msg.action === 'queueSave') {
    // 固定不弹「另存为」窗口（saveAs:false）：Chrome 在保存扩展生成的 blob 文件时，
    // 另存为窗口会出现「未响应」卡死（HLS / B站 / 抖音批量都复现过）。文件直接保存到
    // 默认下载目录（可用设置页的「子文件夹」，或改 Chrome 默认下载目录到目标盘）。
    // 等下载真正完成才回应 —— 完成才 ok，被中断回 cancelled（任务转「待另存」）。
    chrome.storage.local.get('options', function (data) {
      chrome.downloads.download({
        url: msg.url,
        filename: msg.filename || '',
        conflictAction: 'uniquify',
        saveAs: false
      }, function (downloadId) {
        if (chrome.runtime.lastError || downloadId === undefined || downloadId < 0) {
          sendResponse({
            ok: false,
            error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'downloads.download 失败'
          });
          return;
        }
        var started = Date.now();
        function poll() {
          chrome.downloads.search({ id: downloadId }, function (list) {
            var d = list && list[0];
            if (!d) {
              if (Date.now() - started < 30000) { setTimeout(poll, 300); return; }
              sendResponse({ ok: false, error: '下载记录消失' });
              return;
            }
            if (d.state === 'complete') {
              var sz = d.fileSize || d.totalBytes || 0;
              if (!sz) { sendResponse({ ok: false, error: '保存的文件是 0 字节' }); return; }
              sendResponse({ ok: true, via: 'bg-downloads', downloadId: downloadId, fileSize: sz });
              return;
            }
            if (d.state === 'interrupted') {
              var err = String(d.error || '');
              var cancelled = /USER_CANCEL/i.test(err) || /cancel/i.test(err);
              sendResponse({ ok: false, cancelled: cancelled, error: err || '下载中断' });
              return;
            }
            if (Date.now() - started > 10 * 60 * 1000) {
              sendResponse({ ok: false, error: '保存超时（等待另存为窗口）' });
              return;
            }
            setTimeout(poll, 300);
          });
        }
        setTimeout(poll, 300);
      });
    });
    return true;
  }

  // Last-resort direct download (for pages without a content script or simple
  // public file URLs). DASH streams are normally downloaded via the content script.
  if (msg.action === 'downloadDirect') {
    var dlTab = (sender && sender.tab && sender.tab.id !== undefined) ? sender.tab.id : -1;
    chrome.storage.local.get('options', function (data) {
      var o = (data && data.options) || {};
      chrome.downloads.download({
        url: msg.url,
        filename: msg.filename || '',
        conflictAction: 'uniquify',
        saveAs: !!o.askSaveLocation
      }, function (downloadId) {
        if (chrome.runtime.lastError) {
          sendResponse({ success: false, error: chrome.runtime.lastError.message });
        } else {
          if (downloadId >= 0) dlTabs[downloadId] = { tabId: dlTab, at: Date.now() };
          sendResponse({ success: true, downloadId: downloadId });
        }
      });
    });
    return true;
  }
});

// --- 页面内任务的保存结果（anchor 下载）：onCreated 绑定，onChanged 看结果 ---
if (chrome.downloads && chrome.downloads.onCreated) {
  chrome.downloads.onCreated.addListener(function (item) {
    if (!item) return;
    var url = String(item.url || '');
    if (url.indexOf('blob:') !== 0) return;   // 页面 anchor 与 offscreen 保存都是 blob URL
    var now = Date.now();
    var base = baseNameOf(item.filename || '');
    // 先排除扩展自己的保存（offscreen 的 chrome.downloads / anchor 兜底）
    if (base) {
      for (var i = internalSaves.length - 1; i >= 0; i--) {
        if (internalSaves[i].base === base && now - internalSaves[i].at < 15000) {
          internalSaves.splice(i, 1);
          return;
        }
      }
    }
    // 再匹配页面任务的待绑定 watch：优先文件名相同，其次最早未绑定的
    var w = null;
    for (var j = 0; j < saveWatches.length; j++) {
      var c = saveWatches[j];
      if (c.dlId || now - c.createdAt > 300000) continue;
      if (base && c.filename && baseNameOf(c.filename) === base) { w = c; break; }
    }
    if (!w) {
      for (var k = 0; k < saveWatches.length; k++) {
        var c2 = saveWatches[k];
        if (!c2.dlId && now - c2.createdAt < 15000) { w = c2; break; }
      }
    }
    if (!w) return;
    w.dlId = item.id;
    if (w.timer) { clearTimeout(w.timer); w.timer = null; }
    if (item.state === 'complete') resolveSaveWatch(w, 'done');
    else if (item.state === 'interrupted') resolveSaveWatch(w, 'unsaved');
  });
}
if (chrome.downloads && chrome.downloads.onChanged) {
  chrome.downloads.onChanged.addListener(function (delta) {
    if (!delta || delta.id === undefined) return;
    var w = null;
    for (var i = 0; i < saveWatches.length; i++) {
      if (saveWatches[i].dlId === delta.id) { w = saveWatches[i]; break; }
    }
    if (!w) return;
    if (delta.state && delta.state.current === 'complete') resolveSaveWatch(w, 'done');
    else if (delta.state && delta.state.current === 'interrupted') resolveSaveWatch(w, 'unsaved');
  });
}

// --- 浏览器下载的进度回推 ---
//
// 抖音的下载走 chrome.downloads（页面内 fetch 撞 CORS 死结）。这条路没有进度回调，
// 但 chrome.downloads.onChanged 会给 bytesReceived —— 查一次再推给页面，
// 用户关掉弹窗也能看到进度条。
if (chrome.downloads && chrome.downloads.onChanged) {
  chrome.downloads.onChanged.addListener(function (delta) {
    var rec = dlTabs[delta.id];
    if (!rec || rec.tabId < 0) return;
    if (delta.state && (delta.state.current === 'complete' || delta.state.current === 'interrupted')) {
      delete dlTabs[delta.id];
      try {
        chrome.tabs.sendMessage(rec.tabId, {
          action: 'dlProgress',
          done: true,
          ok: delta.state.current === 'complete'
        }).catch(function () {});
      } catch (e) {}
      return;
    }
    if (!delta.bytesReceived) return;
    chrome.downloads.search({ id: delta.id }, function (list) {
      var d = list && list[0];
      if (!d || !d.totalBytes) return;
      var pct = Math.round((d.bytesReceived / d.totalBytes) * 100);
      try {
        chrome.tabs.sendMessage(rec.tabId, {
          action: 'dlProgress',
          percent: pct,
          received: d.bytesReceived,
          total: d.totalBytes
        }).catch(function () {});
      } catch (e) {}
    });
  });
}

// --- 抖音 CDN 的 Referer（动态 DNR 规则）---
// 参考「阿抖」插件的做法：后台启动时用 updateDynamicRules 给 douyinvod 的请求
// 设 Referer: https://www.douyin.com/。页面上下文 fetch 靠它 + 详情接口给的新鲜
// 地址才能拿到视频字节（缺 Referer 会被 CDN 403）。
try {
  if (chrome.declarativeNetRequest && chrome.declarativeNetRequest.updateDynamicRules) {
    chrome.declarativeNetRequest.getDynamicRules(function (rules) {
      void chrome.runtime.lastError;
      var ids = (rules || []).map(function (r) { return r.id; });
      chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: ids,
        addRules: [{
          id: 1,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://www.douyin.com/' }]
          },
          condition: { urlFilter: '*://*.douyinvod.com/*' }
        }]
      }, function () { void chrome.runtime.lastError; });
    });
  }
} catch (e) {}

// --- Cleanup ---
chrome.tabs.onRemoved.addListener(function (tabId) {
  delete mediaStore[tabId];
  delete tabPageTitles[tabId];
  delete tabPageSince[tabId];
  delete tabAwemeMap[tabId];
  if (tabCards[tabId]) { delete tabCards[tabId]; saveCards(); }
  schedulePersist();
});

chrome.tabs.onUpdated.addListener(function (tabId, changeInfo) {
  // A real navigation changes the page — stale captured media no longer belongs to it.
  if (changeInfo.status === 'loading' && changeInfo.url) {
    delete mediaStore[tabId];
    delete tabAwemeMap[tabId];
    // 页面换了，旧卡片的「已下载」状态和页面内存里的成品都对不上了
    if (tabCards[tabId]) { delete tabCards[tabId]; saveCards(); }
    schedulePersist();
  }
});
