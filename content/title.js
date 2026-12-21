// 给下载下来的文件起名字。
//
// 起因：抖音的笔记详情是个弹层 —— 打开它**不会**改 document.title。标题还停在
// 底下那个搜索页的「发现更多精彩视频 - 抖音搜索」上。于是照 document.title 命名，
// 从搜索页点开的每一篇笔记、每一个图集，下出来全叫同一个名字，在下载栏里排成一列。
//
// 所以名字要按可信度一路往下找，而不是逮着 document.title 就用：
//   1. og:title       页面自己声明的，最可信
//   2. 笔记正文        弹层里真正属于这篇笔记的文字（由 content.js 从 DOM 取）
//   3. document.title 剥掉站点名之后如果还剩东西
//   4. 站点名 + 笔记号 都拿不到时的兜底，至少不会重名
//
// 纯字符串逻辑（DOM 从外面喂进来），所以能在 Node 里测。
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PageTitle = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 站点名。出现在标题首尾时是噪声，剥掉。
  //
  // 这张表**只用来剥后缀**，加错一条的代价是"某条标题结尾恰好是这个词被多剥一刀"，
  // 不会把内容认错 —— 所以可以放心加长。判断"这是哪个站"用的是 URL，不是这张表。
  //
  // 长变体必须排在短变体前面：正则的 | 是"先匹配先赢"，'抖音' 写在 '抖音搜索'
  // 前面的话，「… - 抖音搜索」会被剥成一个「搜索」，然后被当成真标题。
  var SITES = [
    '抖音搜索', '抖音精选', '抖音直播', '抖音',
    '哔哩哔哩', 'bilibili', '西瓜视频', 'ixigua', '好看视频',
    '快手', '小红书', '微博视频', '微博', '知乎', '今日头条',
    '腾讯视频', '爱奇艺', '优酷', '芒果tv', '搜狐视频', '乐视视频', '咪咕视频',
    '网易云音乐', '凤凰网', '央视频', 'cctv', '人民网', '新华网',
    'youtube', 'vimeo', 'dailymotion', 'tiktok', 'instagram', 'facebook',
    'twitter', 'twitch', 'netflix'
  ];

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  var SITE_ALT = SITES.map(escapeRe).join('|');
  // 尾巴：「… - 抖音搜索」「…_哔哩哔哩_bilibili」。前置的分隔符可有可无，
  // 因为像「抖音搜索」这种整条标题就是站点名的也要能剥干净。
  var SITE_TAIL = new RegExp('[\\s\\-–—_|｜·]*\\s*(?:' + SITE_ALT + ')\\s*$', 'i');
  // 脑袋：「抖音 - …」
  var SITE_HEAD = new RegExp('^\\s*(?:' + SITE_ALT + ')\\s*[\\-–—_|｜·]\\s*', 'i');

  // 剥完站点名之后仍然等于"这页面没告诉我这是什么内容"的标题。
  var GENERIC = [
    /^发现更多精彩视频/,        // 抖音搜索页
    /^记录美好生活/,            // 抖音首页那句 slogan
    /^抖音精选/,                // 精选页的 og:title 是标语（"抖音精选电脑版 - 抖音旗下优质视频平台"）
    /^你的生活指南/,            // 小红书
    /^搜索(结果)?$/,
    /^(首页|推荐|发现|关注|视频|直播|作品|动态)$/,
    // 反爬/登录拦截页。实测抓 weibo.com 拿到的是 "Sina Visitor System" —— 这种页面
    // 也会被下载按钮抓到（比如带了个 <video>），用它命名就是一条无意义的文件名。
    /^(sina visitor system|just a moment|attention required|access denied|403 forbidden)[\s…\.]*$/i,
    /^(安全验证|人机验证|滑动验证|请稍候|正在加载|页面加载中)[\s…\.。]*$/,
    // 视频站点的"壳"标题：页面上写着"视频详情/视频播放/在线观看"之类，等于没说。
    // 实测（2026-12-20）：某 HLS 站点的 document.title 就是「视频详情」，
    // 不在词表里 → 下载出来的文件叫「视频详情_HLS完整视频.mp4」。
    /^(视频详情|视频详情页|视频播放|视频播放页|视频播放器|视频在线观看|视频在线播放|在线播放|在线观看|高清云在线播放|免费在线观看|播放详情|播放页|视频解析)$/,
    /^(视频详情|视频播放|在线观看|在线播放|高清云在线播放|免费在线观看)[\s…\.。·—\-]*$/,
    /つロ\s*干杯/               // B站首页那句颜文字
  ];

  function tidy(s) {
    return String(s == null ? '' : s)
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // 剥站点名。剥一次可能不够（「…_哔哩哔哩_bilibili」要剥两下），所以循环到不动为止。
  function stripSite(t) {
    var s = tidy(t);
    for (var i = 0; i < 4; i++) {
      var before = s;
      s = s.replace(SITE_TAIL, '').replace(SITE_HEAD, '').trim();
      if (s === before) break;
    }
    return s.replace(/^[\-–—_|｜·\s]+|[\-–—_|｜·\s]+$/g, '').trim();
  }

  function isGeneric(t) {
    // 先剥站点名再比对：模式表针对的是"剥干净之后剩下的话"。
    // 拿原文比会漏 —— 「抖音 - 记录美好生活」的原文不匹配 /^记录美好生活/，
    // 剥完才匹配。
    var s = stripSite(t);
    if (s.length < 2) return true;   // 剥完什么都不剩 = 那条标题就只有站点名
    for (var i = 0; i < GENERIC.length; i++) {
      if (GENERIC[i].test(s)) return true;
    }
    return false;
  }

  // 字体混淆：抖音把正文用自定义字体渲染，私用区码位配上字体，人看着是正常
  // 汉字，但 textContent 拿到手就是一串没意义的字符（用户实测：同一篇笔记放一阵，
  // 正文就"变成一串字符"）。U+FFFD 是解码失败的替换字符，一个道理。
  // 认出来就**丢掉** —— 一串乱码做文件名，比干脆用笔记号还糟。
  //
  // 判的是"整段是不是乱的"，不是"有没有混进一个"。
  // 被混淆的正文几乎全是私用区码位；而正文里混一两个自定义表情（抖音有些表情
  // 就是拿私用区码位编码的）不影响这段字还能读，不该因此整条丢掉。
  // 码位一律写成 \uXXXX 转义 —— 直接贴不可见字符的话，源码里看不出来，
  // diff 里也看不出来，却会真的改变正则的行为。
  function looksGarbled(s) {
    var cps = Array.from(String(s == null ? '' : s));
    if (!cps.length) return false;
    var bad = 0;
    for (var i = 0; i < cps.length; i++) {
      var cp = cps[i].codePointAt(0);
      if ((cp >= 0xE000 && cp <= 0xF8FF) || cp === 0xFFFD) bad++;
    }
    return bad / cps.length >= 0.3;   // 三成以上是私用区/替换字符 = 被混淆了
  }

  // ---------- JSON-LD ----------
  //
  // 大量站点（新闻、影视、电商、几乎所有 CMS）会在
  //   <script type="application/ld+json">{"@type":"VideoObject","name":"…"}</script>
  // 里声明内容本身。这是**结构化数据**：比 og:title 更规范，而且它属于"给搜索引擎看
  // 的契约"，站点改版时最不容易被顺手删掉 —— 拿它当一路来源，性价比远高于逐站写选择器。
  //
  // 这里只做"已解析的 JS 对象 → 标题字符串"的纯逻辑，读 <script> 的部分在 content.js，
  // 所以这段能在 Node 里测。
  //
  // 只认**内容类** @type。WebPage 故意不收：它的 name 经常就是站点名或"首页"，
  // 收进来会用一个比 document.title 更糟的值把后面的真来源压住。
  var LD_CONTENT_TYPES = {
    VideoObject: 1, Movie: 1, TVEpisode: 1, TVSeries: 1, TVSeason: 1, Clip: 1,
    MusicVideoObject: 1, PodcastEpisode: 1, CreativeWork: 1,
    NewsArticle: 1, Article: 1, BlogPosting: 1, ScholarlyArticle: 1,
    SocialMediaPosting: 1, Recipe: 1
  };

  function ldString(v) {
    return (typeof v === 'string' && v.trim()) ? v.trim() : '';
  }

  // 深度上限 4 层：@graph 套 ItemList 套 VideoObject 就到头了，再深是递归陷阱。
  function titleFromJsonLd(node, depth) {
    var d = depth || 0;
    if (!node || d > 4) return '';

    if (Object.prototype.toString.call(node) === '[object Array]') {
      for (var i = 0; i < node.length; i++) {
        var r = titleFromJsonLd(node[i], d + 1);
        if (r) return r;
      }
      return '';
    }
    if (typeof node !== 'object') return '';

    // @graph 是 schema.org 的容器写法，一堆站点这么套
    var g = titleFromJsonLd(node['@graph'], d + 1);
    if (g) return g;

    var type = node['@type'];
    var types = Object.prototype.toString.call(type) === '[object Array]' ? type : [type];
    var content = false;
    for (var t = 0; t < types.length; t++) {
      if (LD_CONTENT_TYPES[types[t]]) content = true;
    }

    if (content) {
      var name = ldString(node.name);
      if (name) return name;
      var head = ldString(node.headline);
      if (head) return head;
    }
    // 没写 @type 但有 headline 的也认 —— headline 只会出现在"一篇文章"上，
    // 不会出现在站点级节点里，所以不看 @type 也是安全的。
    var h = ldString(node.headline);
    if (h) return h;

    return '';
  }

  // 找不到具体标题时的默认名：时间戳（2026-12-20_16-43-48）。
  // 比"站点名/视频详情"这种壳名字有意义 —— 至少能按时间区分是哪个视频。
  function stampName(d) {
    function p(n) { return (n < 10 ? '0' : '') + n; }
    var y, mo, da, h, mi, se;
    try {
      var dt = d || new Date();
      y = dt.getFullYear(); mo = dt.getMonth() + 1; da = dt.getDate();
      h = dt.getHours(); mi = dt.getMinutes(); se = dt.getSeconds();
    } catch (e) {
      // 测试沙箱里 Date 不是构造函数 —— 用 Date.now() 按 UTC 手工拆
      var ms = Date.now();
      var days = Math.floor(ms / 86400000);
      var rem = ms - days * 86400000;
      h = Math.floor(rem / 3600000); rem -= h * 3600000;
      mi = Math.floor(rem / 60000); se = Math.floor((rem - mi * 60000) / 1000);
      var z = days + 719468;
      var era = Math.floor(z / 146097);
      var doe = z - era * 146097;
      var yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
      y = yoe + era * 400;
      var doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
      var mp = Math.floor((5 * doy + 2) / 153);
      da = doy - Math.floor((153 * mp + 2) / 5) + 1;
      mo = mp + (mp < 10 ? 3 : -9);
      if (mo <= 2) y += 1;
    }
    return y + '-' + p(mo) + '-' + p(da) + '_' + p(h) + '-' + p(mi) + '-' + p(se);
  }

  // 兜底名的形状：站点名 + 笔记号（douyin_7628139160406176229）。
  // 用来认出"这个名字是没拿到标题时拼出来的"，好让后来的真标题顶掉它。
  var FALLBACK_SHAPE = /^[a-z0-9-]+_\d{6,}$/i;

  function isFallbackName(t) {
    return FALLBACK_SHAPE.test(tidy(t));
  }

  // 名字的成色：0 没有 · 1 兜底名 / 等于没说的标题 / 乱码 · 2 真标题。
  function rank(t) {
    var s = tidy(t);
    if (!s) return 0;
    if (isFallbackName(s) || isGeneric(s) || looksGarbled(s)) return 1;
    return 2;
  }

  // 两个名字取更好的那个；**同档保持先到的**，免得每扫描一次就换一个名字。
  //
  // 存在的意义：标题是会升级的。第一次扫描常赶在弹层正文渲染出来之前，拿到兜底
  // 名，之后扫描才拿到真正文 —— 后台若按先到先得存，后来的真标题就永远进不来。
  function better(prev, next) {
    return rank(next) > rank(prev) ? next : prev;
  }

  // 按码点截断 —— 直接用 slice 会把 emoji 劈成半个，落进文件名就是乱码方块。
  function clip(s, max) {
    var limit = max || 60;
    var cps = Array.from(s);
    if (cps.length <= limit) return s;
    return cps.slice(0, limit).join('').trim();
  }

  // candidates: [{ text, source }]，按可信度从高到低给。
  // 返回 { name, source }：第一个通过检查的；全不行就给兜底名。
  // candidates 里的 text 可以是**函数**：只有轮到它时才算。
  // 取正文要在页面上扫几百个元素（算 textContent 是遍历整棵子树），而绝大多数页面
  // 在 og:title / 页面自报的数据那一步就有结果了 —— 提前算等于白扫。
  function pick(candidates, fallback) {
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (!c) continue;
      var text = (typeof c.text === 'function') ? c.text() : c.text;
      if (!text) continue;
      c = { text: text, source: c.source };
      // 字体混淆的正文不能要，得往下试别的来源 —— 不过滤的话，一串乱码会
      // 直接当成标题用，比没有还糟。
      if (looksGarbled(c.text)) continue;
      var s = stripSite(c.text);
      if (isGeneric(s)) continue;
      return { name: clip(s), source: c.source };
    }
    // 兜底名**不能再剥一次站点名**：它就是 fallbackName() 拼出来的，而
    // fallbackName('www.bilibili.com', '') 正好等于 "bilibili" —— 再剥一遍就空了，
    // 于是文件名变成一个字面量 "media"（用户实测：B站卡片标题就是 "media · 44…"）。
    // 没有笔记号时兜底名本来就只是站点名，那是它该有的样子。
    return { name: clip(tidy(fallback)) || 'media', source: 'fallback' };
  }

  // 一条标题都拿不到时的兜底：站点名 + 笔记号。
  // 丑，但保证两篇笔记不会撞名 —— 而撞名正是要修的那个毛病。
  function fallbackName(host, id) {
    var h = tidy(host).replace(/^www\./i, '').split('.')[0] || 'media';
    return id ? h + '_' + String(id) : h;
  }

  return {
    pick: pick,
    stripSite: stripSite,
    isGeneric: isGeneric,
    isFallbackName: isFallbackName,
    rank: rank,
    better: better,
    looksGarbled: looksGarbled,
    titleFromJsonLd: titleFromJsonLd,
    clip: clip,
    fallbackName: fallbackName,
    stampName: stampName,
    SITES: SITES
  };
});
