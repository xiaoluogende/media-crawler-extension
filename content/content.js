// Media Crawler — content script (ISOLATED world)
// Loaded after vendor/mp4box.min.js and content/muxer.js.
//  - DOM scan for <audio>/<video>/<source>/media links
//  - relay MAIN-world media interceptions to the background
//  - execute download jobs: raw save, single-stream remux, audio+video merge
(function () {
  'use strict';

  var MEDIA_EXT = /\.(mp4|webm|mkv|avi|mov|flv|wmv|m4v|m4s|mp4s|mp3|wav|ogg|flac|aac|wma|m4a|opus|mid|midi|oga|weba|3gp|ts|m3u8|mpd|ism|f4v|f4a)(\?.*)?$/i;

  function isMediaUrl(url) {
    if (!url) return false;
    try { return MEDIA_EXT.test(new URL(url, location.href).pathname); }
    catch (e) { return MEDIA_EXT.test(url); }
  }
  function fullUrl(raw) {
    try { return new URL(raw, location.href).href; } catch (e) { return raw; }
  }

  // 当前正在查看的那篇笔记。抖音的详情弹层靠 URL 参数维持（一刷新就回落到
  // 搜索页），所以只能从地址栏读，不能靠重新导航去拿。
  function activeNoteId() {
    try {
      var u = new URL(location.href);
      var modal = u.searchParams.get('modal_id');
      if (modal) return modal;
      var m = u.pathname.match(/\/(?:note|video)\/(\d+)/);
      if (m) return m[1];
    } catch (e) { /* about:blank 之类 */ }
    return '';
  }

  // 一张图属于哪篇笔记：抖音的搜索/推荐卡片外面套着指向该笔记的 <a>。
  // 找不到就返回空（弹层里的大图就没有这层包裹），由调用方回落到当前笔记。
  function ancestorNoteId(el) {
    var node = el;
    var hops = 0;
    while (node && hops++ < 15) {
      var href = node.getAttribute && node.getAttribute('href');
      if (href) {
        var m = String(href).match(/\/(?:note|video)\/(\d+)/);
        if (m) return m[1];
      }
      node = node.parentElement;
    }
    return '';
  }

  // NoteGroup 只做判断，DOM 从这里注入 —— 换成假链就能在 Node 里测。
  var DOM_ADAPTER = {
    ancestors: function (el) {
      var out = [];
      for (var n = el; n; n = n.parentElement) out.push(n);
      return out;
    }
  };

  // ---------- 文件名 ----------
  //
  // 抖音笔记详情是弹层，打开它不改 document.title —— 标题还停在底下那个搜索页的
  // 「发现更多精彩视频 - 抖音搜索」上。照它命名，从搜索页点开的每篇笔记都同名。
  // 所以得从弹层里把这篇笔记的正文捞出来。见 content/title.js 的注释。

  // 抖音给可测元素挂了 data-e2e 标记，但**实测正文不是那一套**。2026-09-19 用户
  // 给的 outerHTML：
  //   <span data-cur="pointer">跟《牛来》一样，"回报率"逆天的国产片，有的好上天…</span>
  // 所以锚点是 data-cur="pointer"。之前猜的四个 data-e2e 选择器保留在前，万一
  // 别的页面版本用的是那套还能命中 —— 命不中就往下走，没有代价。
  var CAPTION_SELECTORS = [
    '[data-e2e="detail-desc"]',
    '[data-e2e="video-desc"]',
    '[data-e2e="note-desc"]',
    '[data-e2e="note-detail-desc"]'
  ];
  // data-cur 是通用属性（多半只是标了个 cursor:pointer），页面上不止一处，
  // 所以不能取第一个 —— 得在一堆里挑最像正文的那个。
  var CAPTION_MARKED = '[data-cur="pointer"]';

  function textOf(el) {
    return (el && el.textContent || '').trim();
  }

  // 「…展开」是抖音给截断正文挂的展开按钮，不是正文的一部分，得先摘掉。
  function trimAffordance(t) {
    return String(t || '').replace(/\s*(展开|收起|全文|查看更多)\s*$/, '').trim();
  }

  // 正文候选：data-cur 那批叶子块 + 全页扫出来的话题块，**合在一起打分挑**。
  //
  // 以前是"先试 data-cur，不中再试话题"—— 实测栽在这上面：data-cur 是通用属性，
  // 页面上什么都有，一条 13 字的 UI 文本（"…展开"）抢在 40 多字的真正文前面胜出，
  // 四条卡片于是全叫那个名字。分开试就没有比较，谁先谁赢；合起来比才有得挑。
  function captionCandidates() {
    var pool = [];
    var marked = captionScope().querySelectorAll(CAPTION_MARKED);
    for (var i = 0; i < marked.length; i++) {
      var el = marked[i];
      if (el.children && el.children.length) continue;   // 包装层，不是一段正文
      var t = trimAffordance(textOf(el));
      if (t.length >= 4 && t.length <= 400) pool.push(t);
    }
    // 带话题标签的文本几乎只可能是用户写的正文，是最强的一条信号。
    //
    // **不能因为 pool 非空就跳过它**：带话题的正文里 <a> 是子元素，落不进上面那批
    // "叶子块"，只能靠全页扫描捞出来（实测：13 字的 UI 文本会因此压过 40 字的正文）。
    // 开销由 hashtagBlock 内部的 600 元素预算兜住。
    var tagged = hashtagBlock();
    if (tagged) pool.push(tagged);
    return pool;
  }

  // 打分：带 # 的一票压过所有不带的 —— 抖音正文基本都以话题标签收尾。
  // 都不带时就比长度，正文总比 UI 标签长。
  function captionScore(t) {
    return (t.indexOf('#') !== -1 ? 1000 : 0) + Math.min(t.length, 300);
  }

  // 取文案的搜索范围。
  //
  // 推荐流是**虚拟列表**：页面上同时挂着好几条视频的 DOM，每条的文案都在。
  // document.querySelector 拿到的是 DOM 里**第一个**匹配 —— 也就是最早渲染那条，
  // 无论你滑到第几条都返回同一个。表现就是"内容变了、名称永远不更新"。
  // 所以有"当前这条"的容器时，必须只在它里面找。
  function captionScope() {
    try {
      var el = document.querySelector('[data-e2e="feed-active-video"]');
      // 锚点必须真的能当容器用才收窄范围（有些页面上它只是个带 id 的空壳）
      if (el && el.querySelector && el.querySelectorAll) return el;
    } catch (e) { /* 没有就退回整页 */ }
    return document;
  }

  function captionText() {
    var scope = captionScope();
    for (var i = 0; i < CAPTION_SELECTORS.length; i++) {
      var t = textOf(scope.querySelector(CAPTION_SELECTORS[i]));
      if (t) return t;
    }
    var pool = captionCandidates();
    var best = '';
    for (var j = 0; j < pool.length; j++) {
      if (captionScore(pool[j]) > captionScore(best)) best = pool[j];
    }
    return best;
  }

  // 全页扫一遍，挑最长的、带话题标签的叶子文本块。
  // 要**求**含 # —— 抖音正文几乎都以话题标签收尾，而评论、推荐位、侧栏一般不带。
  // 什么锚点都没有时，宁可空手而归退回笔记号，也别把随便一段文字当标题。
  // （不是所有正文都带 #，用户给的那条就没有 —— 所以它只是候选之一，
  //   跟 data-cur 那批一起打分，见 captionCandidates。）
  function hashtagBlock() {
    var best = '';
    var els = captionScope().querySelectorAll('div, span, p, h1, h2');
    var budget = 600;
    for (var i = 0; i < els.length && budget > 0; i++, budget--) {
      var el = els[i];
      if (el.children.length > 3) continue;   // 只要叶子块，别把整页文字也算上
      var t = (el.textContent || '').trim();
      if (t.length < 4 || t.length > 400) continue;
      if (t.indexOf('#') === -1) continue;
      if (t.length > best.length) best = t;
    }
    return best;
  }

  // 名字跟"当前是哪一篇"绑在一起，所以缓存也得按这个来键。
  // 抖音是 SPA：换一篇笔记只是改 URL 里的 modal_id，页面不重载，内容脚本也不
  // 重跑 —— 按值缓存的话会把上一篇的标题一直发下去。用户实测过这个现象：
  // 同一篇的标题过一阵就"变了"，其实是页面早就换了一篇。
  var nameCache = { key: '', value: '', source: '', at: 0 };
  // 最近一次算出来的名字来自哪一路（caption / og / jsonld / title / fallback…）。
  // 后台要靠它区分「页面自己改口了」和「正文重新渲染了一下」——见 rememberPageTitle。
  var lastNameSource = '';

  // 兜底名只认两秒。
  // 不肯长期缓存，是因为弹层里的正文是后渲染的，第一遍很可能还没有 —— 得给
  // 它机会重算。但也不能每来一条媒体消息就重算：没有 data-cur 锚点时兜底那段
  // 要扫 600 个元素，而抖音一个页面能迸出几百条媒体消息，那就卡了。
  var FALLBACK_TTL = 2000;

  // 键里必须带上"现在在播哪条"。推荐流是无限下滑，URL 一直是 douyin.com/，
  // 换一条视频 URL 都不带变的 —— 只按 URL 键的话，滑到下一条名字还是上一条的。
  //
  // 标题本身也要进键：文档标题变真了（document_start 时它还是空的）缓存必须失效，
  // 否则下面的 500ms 轮询会算出和上次一模一样的旧名字，白转一圈。
  function nameKey() {
    var playing = playingUrls();
    return activeNoteId() + '|' + location.pathname + '|' + (playing[0] || '') +
      '|' + (document.title || '') +
      // 页面自报的 bvid 也要进键：__INITIAL_STATE__ 是晚一步读到的，
      // 不带上它的话，读到之后算出来的名字会被上一次的缓存顶掉。
      '|' + ((pageVideoData && pageVideoData.bvid) || '') +
      // 抖音推荐流地址栏恒定，靠 DOM 锚点上的 aweme id 区分是哪一条；
      // 它一变名字就必须重算，否则会一直用上一条的文案。
      '|' + (activeAwemeId() || '');
  }

  // ---------- 标题的各个来源 ----------
  //
  // 只有抖音那种"标题根本不在 document.title 里"的 SPA 才需要逐站适配。常规站点
  // （新闻、影视、博客、绝大多数 CMS）靠 og:title / JSON-LD 就够 —— 这两样是**标准**，
  // 不是站点特征，所以不用一个个去实测、也不会因为改版失效。
  //
  // 顺序即可信度：正文（抖音）→ 站点选择器 → og → JSON-LD → twitter → meta name
  // → document.title。每一路拿不到就返回空串，调用方接着往下试。

  function metaContent(selector) {
    try {
      var el = document.querySelector(selector);
      return el ? (el.getAttribute('content') || '') : '';
    } catch (e) { return ''; }
  }

  // JSON-LD 只扫前 8 段、总量 256KB —— 电商/资讯站的 ld+json 能到几 MB（整页商品列表），
  // 而标题一定在前几段里。超了就不扫，反正还有 document.title 兜着。
  var LD_MAX_SCRIPTS = 8;
  var LD_MAX_CHARS = 262144;

  function jsonLdTitle() {
    var nodes;
    try {
      nodes = document.querySelectorAll('script[type="application/ld+json"]');
    } catch (e) { return ''; }
    if (!nodes || !nodes.length) return '';
    if (!window.PageTitle || !window.PageTitle.titleFromJsonLd) return '';
    var chars = 0;
    for (var i = 0; i < nodes.length && i < LD_MAX_SCRIPTS; i++) {
      var raw = nodes[i].textContent || '';
      if (!raw) continue;
      chars += raw.length;
      if (chars > LD_MAX_CHARS) break;
      var data;
      // 有的站把注释/多个对象塞进同一个 script，JSON.parse 会抛 —— 跳过这段就行
      try { data = JSON.parse(raw); } catch (e) { continue; }
      var t = window.PageTitle.titleFromJsonLd(data);
      if (t) return t;
    }
    return '';
  }

  // 站点专属选择器。**目前没有一家需要** —— 常规站点的 og / JSON-LD 都够用，
  // 抖音走上面的正文。真遇到"document.title 只有站点名、标题在某个 div 里"的站，
  // 再按实测的 DOM 加一张表（PROJECT_RULES：禁止凭印象编站点特征）。
  // 加的时候只查一次 querySelector，命不中返回空串，不影响后面的来源。

  // 三路合并：DOM 里能直接看到的 + 页面自己加载过的 + feed 给的 play_addr。
  // 弹窗的「重新扫描」和页面内浮层的「重建」共用这一份。
  function collectMedia() {
    return scanWhenReady().then(function (media) {
      return scanPageMedia().then(function (extra) {
        var seen = {};
        var merged = [];
        // 第三路：feed 里的 play_addr。抖音清空之后既没有新请求、performance
        // 又看不见媒体（Worker 里拉），只有这一路能重建。
        (media || []).concat(extra || []).concat(awemeItems()).forEach(function (it) {
          if (!it || !it.url || seen[it.url]) return;
          seen[it.url] = 1;
          merged.push(it);
        });
        return merged;
      });
    });
  }

  // ---------- 页面内浮层 ----------
  //
  // 两件事放这里，因为它们都要在**弹窗关掉之后**还能用：
  //   1. 「重建」按钮 —— 等于弹窗里的「清空 + 重新扫描」，一次点击
  //   2. 下载进度面板 —— 几百 MB 的文件要下好几分钟，关掉弹窗就再也看不到进度了
  //
  // 只在页面真的抓到媒体之后才出现（后台推 mediaSeen），不给无关页面添乱。
  //
  // 面板用 Shadow DOM 承载：页面自己的 `* { }` / `button { }` / `div { }` 全局样式
  // 进不来，动画、hover、过渡也能正常写（内联 style 写不了 @keyframes 和 :hover）。
  var hud = null;
  var hudBusy = false;
  var hudQueue = [];      // 最近一次拿到的下载队列（后台推 queueState）
  var hudSig = '';        // 当前卡片结构签名（id|status）；没变就只原地刷新数字
  var hudExpanded = {};   // 展开了详情的任务 id（刷新时保留展开状态）
  var hudPosKey = '__mcHudPos';
  var stampFallback = '';   // 找不到标题时的默认名（本页生成一次，别每次重算变来变去）

  function hudSavePos(box) {
    try {
      var r = box.getBoundingClientRect();
      localStorage.setItem(hudPosKey, JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) }));
    } catch (e) {}
  }

  function hudEsc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // 大小 / 速率 / 剩余时间的展示格式（卡片和头部共用，别各写各的）
  function hudSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }
  function hudSpeed(bps) {
    bps = Number(bps) || 0;
    if (bps < 1024) return bps > 0 ? Math.round(bps) + ' B/s' : '0 B/s';
    if (bps < 1048576) return (bps / 1024).toFixed(0) + ' KB/s';
    return (bps / 1048576).toFixed(1) + ' MB/s';
  }
  function hudEta(sec) {
    if (!isFinite(sec) || sec < 0) return '';
    sec = Math.round(sec);
    if (sec < 60) return sec + ' 秒';
    if (sec < 3600) return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒';
    return Math.floor(sec / 3600) + ' 小时 ' + Math.floor((sec % 3600) / 60) + ' 分';
  }

  // 面板样式：深色玻璃卡片 + 渐变进度条 + 指标胶囊。
  // 全部挂在 shadow root 里，不影响页面，也不被页面影响。
  var HUD_CSS = [
    '.box{position:relative;color:#f4f4f5;font:12px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;',
    'background:linear-gradient(165deg,rgba(32,32,38,.96),rgba(18,18,22,.97));border:1px solid rgba(255,255,255,.09);',
    'border-radius:14px;box-shadow:0 14px 40px rgba(0,0,0,.5),0 2px 8px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.06);',
    'backdrop-filter:blur(16px) saturate(140%);-webkit-backdrop-filter:blur(16px) saturate(140%);user-select:none;overflow:hidden;max-width:380px;}',
    '.head{display:flex;align-items:center;gap:8px;padding:9px 12px;cursor:move;white-space:nowrap;transition:background .15s ease;}',
    '.head:hover{background:rgba(255,255,255,.03);}',
    '.dot{width:8px;height:8px;border-radius:50%;background:#34d399;flex:none;box-shadow:0 0 8px rgba(52,211,153,.7);}',
    '.dot.pulse{animation:mc-pulse 1.5s ease-in-out infinite;}',
    '@keyframes mc-pulse{0%,100%{box-shadow:0 0 0 0 rgba(52,211,153,.55),0 0 8px rgba(52,211,153,.7);}50%{box-shadow:0 0 0 5px rgba(52,211,153,0),0 0 8px rgba(52,211,153,.7);}}',
    '.title{font-size:13px;font-weight:650;letter-spacing:.2px;flex:none;}',
    '.mini{display:none;width:76px;height:5px;border-radius:99px;background:rgba(255,255,255,.1);overflow:hidden;flex:none;}',
    '.mini-fill{height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#3b82f6,#22d3ee);transition:width .3s cubic-bezier(.22,.61,.36,1);}',
    '.mini-pct{min-width:34px;text-align:right;font-weight:600;font-variant-numeric:tabular-nums;flex:none;}',
    '.mini-speed{color:#7dd3fc;font-size:11px;font-variant-numeric:tabular-nums;flex:none;}',
    '.arrow{opacity:.65;font-size:10px;flex:none;transition:transform .2s ease;}',
    '.arrow.open{transform:rotate(180deg);}',
    '.body{display:none;width:356px;padding:0 12px 12px;max-height:420px;overflow-y:auto;overscroll-behavior:contain;}',
    '.body::-webkit-scrollbar{width:6px;}',
    '.body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14);border-radius:99px;}',
    '.body::-webkit-scrollbar-track{background:transparent;}',
    '.toolbar{display:flex;align-items:center;gap:8px;padding:2px 0 10px;}',
    '.rebuild{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:4px;padding:4px 11px;border-radius:999px;',
    'background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.1);color:#f4f4f5;font-size:12px;font-weight:500;line-height:1.5;',
    'transition:background .15s ease,border-color .15s ease,transform .1s ease;}',
    '.rebuild:hover{background:rgba(255,255,255,.14);border-color:rgba(255,255,255,.18);}',
    '.rebuild:active{transform:scale(.97);}',
    '.rebuild[disabled]{opacity:.55;cursor:default;}',
    '.rebuild-hint{color:rgba(255,255,255,.45);font-size:11px;}',
    '.sec-head{display:flex;align-items:center;gap:6px;color:rgba(255,255,255,.55);font-size:11px;font-weight:600;letter-spacing:.4px;padding:0 2px 6px;}',
    '.count{display:inline-block;min-width:18px;padding:0 6px;border-radius:999px;background:rgba(255,255,255,.1);color:#e4e4e7;font-size:10px;line-height:16px;text-align:center;font-variant-numeric:tabular-nums;}',
    '.sec-running{margin-left:auto;color:#7dd3fc;font-weight:500;letter-spacing:0;}',
    '.task{position:relative;padding:10px 11px 9px;border-radius:11px;background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.07);margin-bottom:7px;cursor:pointer;transition:background .15s ease,border-color .15s ease;}',
    '.task:last-child{margin-bottom:0;}',
    '.task:hover{background:rgba(255,255,255,.07);border-color:rgba(255,255,255,.11);}',
    '.task.running{background:linear-gradient(160deg,rgba(59,130,246,.14),rgba(34,211,238,.05) 60%,rgba(255,255,255,.03));border-color:rgba(96,165,250,.32);}',
    '.task.done{border-color:rgba(52,211,153,.28);}',
    '.task.failed{border-color:rgba(248,113,113,.32);background:rgba(248,113,113,.07);}',
    '.task.cancelled{border-color:rgba(255,255,255,.16);}',
    '.task.unsaved{border-color:rgba(252,211,77,.42);}',
    '.t-top{display:flex;align-items:center;gap:7px;}',
    '.t-cancel,.t-save,.t-remove{flex:none;padding:1px 7px;border-radius:6px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:rgba(255,255,255,.8);font-family:inherit;font-size:10px;font-weight:600;line-height:16px;cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease;}',
    '.t-cancel:hover:not(:disabled){background:rgba(248,113,113,.22);border-color:rgba(248,113,113,.55);color:#fecaca;}',
    '.t-save{background:rgba(252,211,77,.16);border-color:rgba(252,211,77,.45);color:#fde68a;}',
    '.t-save:hover:not(:disabled){background:rgba(252,211,77,.28);border-color:rgba(252,211,77,.7);color:#fff;}',
    '.t-remove:hover:not(:disabled){background:rgba(255,255,255,.16);border-color:rgba(255,255,255,.45);color:#fff;}',
    '.t-cancel:disabled,.t-save:disabled,.t-remove:disabled{opacity:.45;cursor:default;}',
    '.t-idx{flex:none;width:18px;height:18px;border-radius:50%;background:rgba(255,255,255,.1);color:#d4d4d8;font-size:10px;font-weight:600;line-height:18px;text-align:center;font-variant-numeric:tabular-nums;}',
    '.task.running .t-idx{background:linear-gradient(135deg,#3b82f6,#22d3ee);color:#fff;}',
    '.task.done .t-idx{background:rgba(52,211,153,.22);color:#6ee7b7;}',
    '.task.failed .t-idx{background:rgba(248,113,113,.22);color:#fca5a5;}',
    '.t-title{flex:1;min-width:0;font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.t-pct{flex:none;font-size:13px;font-weight:700;color:#e4e4e7;font-variant-numeric:tabular-nums;letter-spacing:-.2px;}',
    '.task.running .t-pct{color:#93c5fd;}',
    '.task.done .t-pct{color:#6ee7b7;}',
    '.task.failed .t-pct{color:#fca5a5;}',
    '.t-bar{height:6px;border-radius:99px;background:rgba(255,255,255,.08);margin:8px 0 7px;overflow:hidden;}',
    '.t-fill{height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,#3b82f6,#60a5fa,#22d3ee);background-size:200% 100%;transition:width .35s cubic-bezier(.22,.61,.36,1);}',
    '.task.running .t-fill{animation:mc-flow 1.6s linear infinite;}',
    '.task.queued .t-fill{background:#52525b;}',
    '.task.done .t-fill{background:linear-gradient(90deg,#10b981,#34d399);animation:none;}',
    '.task.failed .t-fill{background:linear-gradient(90deg,#ef4444,#f87171);animation:none;}',
    '.task.cancelled .t-fill{background:#52525b;animation:none;}',
    '.task.cancelled .t-pct{color:rgba(255,255,255,.55);}',
    '.task.cancelled .t-idx{background:rgba(255,255,255,.12);color:rgba(255,255,255,.6);}',
    '.task.unsaved .t-fill{background:linear-gradient(90deg,#f59e0b,#fcd34d);animation:none;}',
    '.task.unsaved .t-pct{color:#fde68a;}',
    '.task.unsaved .t-idx{background:rgba(252,211,77,.2);color:#fde68a;}',
    '@keyframes mc-flow{0%{background-position:200% 0;}100%{background-position:-200% 0;}}',
    '.t-meta{display:flex;flex-wrap:wrap;gap:5px;}',
    '.chip{display:inline-flex;align-items:center;gap:3px;padding:1px 7px;border-radius:6px;background:rgba(255,255,255,.06);font-size:11px;line-height:17px;color:rgba(255,255,255,.78);font-variant-numeric:tabular-nums;}',
    '.chip-speed{color:#7dd3fc;background:rgba(56,189,248,.12);font-weight:600;}',
    '.chip-eta{color:rgba(255,255,255,.55);}',
    '.t-sub{margin-top:5px;font-size:11px;color:rgba(255,255,255,.55);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.t-sub.sub-run{color:#93c5fd;}',
    '.t-sub.sub-done{color:#6ee7b7;}',
    '.t-sub.sub-fail{color:#fca5a5;white-space:normal;word-break:break-all;}',
    '.t-sub.sub-cancel{color:rgba(255,255,255,.55);}',
    '.t-sub.sub-unsaved{color:#fde68a;white-space:normal;}',
    '.t-detail{display:none;margin-top:7px;padding-top:7px;border-top:1px dashed rgba(255,255,255,.14);font-size:11px;line-height:1.7;color:rgba(255,255,255,.62);word-break:break-all;cursor:text;user-select:text;}',
    '.t-detail.open{display:block;}',
    '.empty{text-align:center;padding:14px 0 10px;color:rgba(255,255,255,.45);}',
    '.empty-icon{width:34px;height:34px;margin:0 auto 8px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:rgba(255,255,255,.05);border:1px dashed rgba(255,255,255,.16);font-size:15px;color:rgba(255,255,255,.5);}',
    '.empty-title{font-size:12px;font-weight:500;color:rgba(255,255,255,.6);}',
    '.empty-hint{font-size:11px;margin-top:3px;color:rgba(255,255,255,.35);}'
  ].join('');

  function ensureHud() {
    if (hud) return hud;
    if (!document.body && !document.documentElement) return null;

    // 外层 host 只负责定位（fixed + 层级），样式全在 shadow root 里
    var host = document.createElement('div');
    host.id = 'mc-hud';
    host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483646;';
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    root.innerHTML = '<style>' + HUD_CSS + '</style>' +
      '<div class="box">' +
        '<div class="head" id="head">' +
          '<span class="dot" id="dot"></span>' +
          '<span class="title">下载</span>' +
          '<div class="mini" id="mini"><div class="mini-fill" id="miniFill"></div></div>' +
          '<span class="mini-pct" id="miniPct"></span>' +
          '<span class="mini-speed" id="miniSpeed"></span>' +
          '<span class="arrow" id="arrow">▾</span>' +
        '</div>' +
        '<div class="body" id="body">' +
          '<div class="toolbar">' +
            '<button class="rebuild" id="mc-hud-rebuild" type="button">↻ 重建当前视频</button>' +
            '<span class="rebuild-hint">= 清空 + 重新扫描</span>' +
          '</div>' +
          '<div id="queueWrap"></div>' +
        '</div>' +
      '</div>';
    (document.body || document.documentElement).appendChild(host);

    var q = function (sel) { return root.querySelector(sel); };
    hud = {
      host: host, root: root,
      head: q('#head'), body: q('#body'), dot: q('#dot'),
      mini: q('#mini'), miniFill: q('#miniFill'), miniPct: q('#miniPct'), miniSpeed: q('#miniSpeed'),
      arrow: q('#arrow'), rebuildBtn: q('#mc-hud-rebuild'), queueWrap: q('#queueWrap'),
      open: false
    };

    // 恢复上次拖动的位置
    try {
      var saved = JSON.parse(localStorage.getItem(hudPosKey) || 'null');
      if (saved && typeof saved.left === 'number') {
        host.style.left = Math.max(0, Math.min(window.innerWidth - 60, saved.left)) + 'px';
        host.style.top = Math.max(0, Math.min(window.innerHeight - 30, saved.top)) + 'px';
        host.style.right = 'auto';
        host.style.bottom = 'auto';
      }
    } catch (e) {}

    // 重建按钮（在 shadow root 里，创建时绑一次即可）
    hud.rebuildBtn.addEventListener('click', function (e) { e.stopPropagation(); rebuild(); });

    // 点任务卡片展开/收起详情（事件委托：卡片会随队列重建）
    hud.queueWrap.addEventListener('click', function (e) {
      // 任务卡上的操作按钮优先：点了它们就不能再触发卡片展开/收起
      var cbtn = e.target && e.target.closest ? e.target.closest('.t-cancel,.t-save,.t-remove') : null;
      if (cbtn) {
        e.stopPropagation();
        var cqid = cbtn.getAttribute('data-qid');
        if (cqid && !cbtn.disabled) {
          var act = cbtn.classList.contains('t-save') ? 'queueResave'
            : cbtn.classList.contains('t-remove') ? 'queueRemove' : 'queueCancel';
          try { chrome.runtime.sendMessage({ action: act, id: cqid }).catch(function () {}); } catch (err) {}
        }
        return;
      }
      var node = e.target;
      while (node && node !== hud.queueWrap && !(node.classList && node.classList.contains('task'))) {
        node = node.parentNode;
      }
      if (!node || node === hud.queueWrap) return;
      // 正在划选文字（比如复制报错信息）时不切换，免得手一松详情就收起来
      try { if (window.getSelection && String(window.getSelection())) return; } catch (err) {}
      var qid = node.getAttribute('data-qid');
      var d = node.querySelector('.t-detail');
      if (!qid || !d) return;
      var open = !d.classList.contains('open');
      d.classList.toggle('open', open);
      if (open) hudExpanded[qid] = 1; else delete hudExpanded[qid];
    });

    // ---- 拖动 + 点击展开/收起 ----
    (function () {
      var sx = 0, sy = 0, ox = 0, oy = 0, dragging = false, moved = false;
      hud.head.addEventListener('mousedown', function (e) {
        if (e.button !== 0) return;
        dragging = true; moved = false;
        var r = host.getBoundingClientRect();
        sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
        e.preventDefault();
      });
      document.addEventListener('mousemove', function (e) {
        if (!dragging) return;
        var dx = e.clientX - sx, dy = e.clientY - sy;
        if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
        host.style.left = Math.max(0, Math.min(window.innerWidth - 40, ox + dx)) + 'px';
        host.style.top = Math.max(0, Math.min(window.innerHeight - 24, oy + dy)) + 'px';
        host.style.right = 'auto';
        host.style.bottom = 'auto';
      });
      document.addEventListener('mouseup', function () {
        if (!dragging) return;
        dragging = false;
        if (moved) hudSavePos(host);
        else toggleHud();
      });
    })();

    return hud;
  }

  function toggleHud() {
    var h = ensureHud();
    if (!h) return;
    h.open = !h.open;
    h.body.style.display = h.open ? 'block' : 'none';
    h.arrow.classList.toggle('open', h.open);
    if (h.open) {
      renderHudBody();
      // 打开时拉一次最新队列（后台可能刚好没推）
      try {
        chrome.runtime.sendMessage({ action: 'queueList' }).then(function (r) {
          if (r && r.queue) { hudQueue = r.queue; updateHud(); }
        }).catch(function () {});
      } catch (e) {}
    }
  }

  // 头部：当前正在跑的任务的进度（百分比 + 速率）
  function updateHud() {
    var h = hud;
    if (!h) return;
    var running = null;
    for (var i = 0; i < hudQueue.length; i++) {
      if (hudQueue[i].status === 'running') { running = hudQueue[i]; break; }
    }
    if (running) {
      var pct = Math.max(0, Math.min(100, Math.round(running.percent || 0)));
      h.mini.style.display = 'block';
      h.miniFill.style.width = pct + '%';
      h.miniPct.textContent = pct + '%';
      h.miniSpeed.textContent = hudSpeed(running.speed || 0);
      h.dot.classList.add('pulse');
    } else if (!hudBusy) {
      h.mini.style.display = 'none';
      h.miniPct.textContent = '';
      h.miniSpeed.textContent = '';
      h.dot.classList.remove('pulse');
    }
    if (h.open) renderHudBody();
  }

  // 一个任务要展示的所有动态值（重建卡片和原地刷新共用，避免两处算得不一样）
  function hudTaskView(t) {
    var done = t.status === 'done';
    var pct = done ? 100 : Math.max(0, Math.min(100, Math.round(t.percent || 0)));
    var loaded = typeof t.loaded === 'number' ? t.loaded : 0;
    var total = typeof t.total === 'number' ? t.total : 0;
    var speed = typeof t.speed === 'number' ? t.speed : 0;
    var v = { pct: pct, size: '', speed: '', eta: '', sub: '', subCls: '' };
    if (t.status === 'running') {
      if (total > 0) v.size = hudSize(Math.min(loaded, total)) + ' / ' + hudSize(total);
      else if (loaded > 0) v.size = '已下载 ' + hudSize(loaded);
      else v.size = '计算大小…';
      v.speed = '↓ ' + hudSpeed(speed);
      if (total > loaded && speed > 0) v.eta = '剩余 ' + hudEta((total - loaded) / speed);
      v.sub = t.label || '下载中…';
      v.subCls = 'sub-run';
    } else if (t.status === 'queued') {
      v.size = total > 0 ? hudSize(total) : '等待开始';
      v.sub = '排队中…';
      v.subCls = 'sub-queued';
    } else if (done) {
      v.size = hudSize(t.fileSize || loaded || total);
      v.sub = '完成' + (t.skipped ? '（缺 ' + t.skipped + ' 个分片）' : '');
      v.subCls = 'sub-done';
    } else if (t.status === 'unsaved') {
      var kept = t.fileSize || loaded || total;
      if (kept) v.size = '已下载 ' + hudSize(kept);
      v.sub = '已取消保存 · 可重新保存';
      v.subCls = 'sub-unsaved';
    } else if (t.status === 'cancelled') {
      if (loaded > 0) v.size = '已下载 ' + hudSize(loaded);
      v.sub = '已取消';
      v.subCls = 'sub-cancel';
    } else {
      if (loaded > 0) v.size = '已下载 ' + hudSize(loaded);
      v.sub = '失败：' + (t.error || '未知错误');
      v.subCls = 'sub-fail';
    }
    return v;
  }

  function hudDetailHtml(t) {
    return '<div>文件：' + hudEsc(t.filename || ((t.base || t.title || 'media') + '.mp4')) + '</div>' +
      '<div>来源：' + hudEsc(hudHost(t.url || '')) + '</div>' +
      '<div>类型：' + hudEsc(t.kind || '') +
        (t.total ? ' · 总大小 ' + hudSize(t.total) : '') +
        (t.fileSize ? ' · 文件 ' + hudSize(t.fileSize) : '') +
        (t.via ? ' · 保存方式 ' + hudEsc(t.via) : '') +
        (t.buildMode ? ' · 封装 ' + hudEsc(t.buildMode) : '') + '</div>' +
      (t.error ? '<div class="sub-fail">' + hudEsc(t.error) + '</div>' : '');
  }

  function hudCardHtml(t, i) {
    var cls = t.status === 'running' ? 'running' : t.status === 'done' ? 'done'
      : t.status === 'failed' ? 'failed' : t.status === 'cancelled' ? 'cancelled'
      : t.status === 'unsaved' ? 'unsaved' : 'queued';
    var v = hudTaskView(t);
    var open = !!hudExpanded[t.id];
    var active = (t.status === 'running' && !t.resave) || t.status === 'queued';
    var btns = '';
    if (active) {
      btns = '<button class="t-cancel" type="button" data-qid="' + hudEsc(t.id) + '"' +
        (t.cancelling ? ' disabled' : '') + '>' + (t.cancelling ? '取消中…' : '取消') + '</button>';
    } else if (t.status === 'unsaved') {
      btns = '<button class="t-save" type="button" data-qid="' + hudEsc(t.id) + '">保存</button>' +
        '<button class="t-remove" type="button" data-qid="' + hudEsc(t.id) + '">移除</button>';
    }
    return '<div class="task ' + cls + '" data-qid="' + hudEsc(t.id) + '">' +
      '<div class="t-top">' +
        '<span class="t-idx">' + (i + 1) + '</span>' +
        '<span class="t-title">' + hudEsc(t.title || '下载任务') + '</span>' +
        '<span class="t-pct">' + v.pct + '%</span>' +
        btns +
      '</div>' +
      '<div class="t-bar"><div class="t-fill" style="width:' + v.pct + '%"></div></div>' +
      '<div class="t-meta">' +
        '<span class="chip chip-size"' + (v.size ? '' : ' style="display:none"') + '>' + hudEsc(v.size) + '</span>' +
        '<span class="chip chip-speed"' + (v.speed ? '' : ' style="display:none"') + '>' + hudEsc(v.speed) + '</span>' +
        '<span class="chip chip-eta"' + (v.eta ? '' : ' style="display:none"') + '>' + hudEsc(v.eta) + '</span>' +
      '</div>' +
      '<div class="t-sub ' + v.subCls + '">' + hudEsc(v.sub) + '</div>' +
      '<div class="t-detail' + (open ? ' open' : '') + '">' + hudDetailHtml(t) + '</div>' +
    '</div>';
  }

  // 原地刷新卡片里的动态数字（不重建 DOM → 进度条过渡不断、滚动不跳）
  function hudSyncCards() {
    var h = hud;
    if (!h) return;
    var nodes = h.queueWrap.querySelectorAll('.task');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var qid = node.getAttribute('data-qid');
      var t = null;
      for (var j = 0; j < hudQueue.length; j++) {
        if (hudQueue[j].id === qid) { t = hudQueue[j]; break; }
      }
      if (!t) continue;
      var v = hudTaskView(t);
      var el = node.querySelector('.t-pct');
      if (el) el.textContent = v.pct + '%';
      el = node.querySelector('.t-fill');
      if (el) el.style.width = v.pct + '%';
      el = node.querySelector('.chip-size');
      if (el) { el.textContent = v.size; el.style.display = v.size ? '' : 'none'; }
      el = node.querySelector('.chip-speed');
      if (el) { el.textContent = v.speed; el.style.display = v.speed ? '' : 'none'; }
      el = node.querySelector('.chip-eta');
      if (el) { el.textContent = v.eta; el.style.display = v.eta ? '' : 'none'; }
      el = node.querySelector('.t-sub');
      if (el) { el.textContent = v.sub; el.className = 't-sub ' + v.subCls; }
      el = node.querySelector('.t-cancel');
      if (el && (t.status === 'running' || t.status === 'queued')) {
        el.disabled = !!t.cancelling;
        el.textContent = t.cancelling ? '取消中…' : '取消';
      }
    }
  }

  function renderHudBody() {
    var h = hud;
    if (!h) return;
    if (h.rebuildBtn) {
      h.rebuildBtn.disabled = !!hudBusy;
      h.rebuildBtn.textContent = hudBusy ? '重建中…' : '↻ 重建当前视频';
    }
    var wrap = h.queueWrap;
    if (!hudQueue.length) {
      hudSig = '';
      wrap.innerHTML = '<div class="empty">' +
        '<div class="empty-icon">↓</div>' +
        '<div class="empty-title">暂无下载任务</div>' +
        '<div class="empty-hint">在扩展弹窗里点击下载，任务会出现在这里</div>' +
      '</div>';
      return;
    }
    var running = 0;
    var sigParts = [];
    for (var i = 0; i < hudQueue.length; i++) {
      if (hudQueue[i].status === 'running') running++;
      sigParts.push(hudQueue[i].id + '|' + (hudQueue[i].status || 'queued'));
    }
    var sig = sigParts.join(',');
    if (sig !== hudSig) {
      hudSig = sig;
      var html = '<div class="sec-head"><span>下载队列</span><span class="count">' + hudQueue.length + '</span>' +
        (running ? '<span class="sec-running">' + running + ' 个进行中</span>' : '') + '</div>';
      for (var k = 0; k < hudQueue.length; k++) html += hudCardHtml(hudQueue[k], k);
      wrap.innerHTML = html;
    } else {
      hudSyncCards();
    }
  }

  function hudHost(u) {
    try { return new URL(u).host; } catch (e) { return ''; }
  }

  // pct 为 null 表示收起进度条（只剩「下载」胶囊）
  function hudProgress(pct, label, speed) {
    var h = ensureHud();
    if (!h) return;
    if (pct === null || pct === undefined) {
      h.mini.style.display = 'none';
      h.miniPct.textContent = '';
      h.miniSpeed.textContent = '';
      h.miniFill.style.width = '0%';
      h.dot.classList.remove('pulse');
      return;
    }
    var v = Math.max(0, Math.min(100, Math.round(pct)));
    h.mini.style.display = 'block';
    h.miniFill.style.width = v + '%';
    h.miniPct.textContent = v + '%';
    h.miniSpeed.textContent = (typeof speed === 'number' && speed > 0) ? hudSpeed(speed) : '';
    h.dot.classList.add('pulse');
  }

  // 一键重建 = 清空 + 重新扫描（弹窗里那两个按钮的合并版）
  function rebuild() {
    if (hudBusy) return;
    hudBusy = true;
    hudProgress(3, '重建中…');
    if (hud && hud.open) renderHudBody();
    var p = chrome.runtime.sendMessage({ action: 'clearMedia' });
    Promise.resolve(p).then(function () {
      return collectMedia();
    }).then(function (items) {
      return chrome.runtime.sendMessage({ action: 'addDomMedia', items: items });
    }).then(function () {
      hudBusy = false;
      hudProgress(null);
      if (hud && hud.open) renderHudBody();
    }).catch(function () {
      hudBusy = false;
      hudProgress(null);
      if (hud && hud.open) renderHudBody();
    });
  }

  // ---------- 页面自报的当前视频 ----------
  //
  // MAIN world 清点页面资源时顺带把 __INITIAL_STATE__.videoData 带回来（B站 视频页
  // 实测有 title / bvid / cid）。这比 document.title 强两点：不带 "_哔哩哔哩_bilibili"
  // 这种尾巴，而且**跟 bvid 绑在一起**，不会晚一拍。
  //
  // 但它是服务端渲染的初始状态，SPA 换视频后可能不更新 —— 所以下面必须拿 bvid 和
  // 地址栏核对，对不上就当作过期，退回去用 document.title。
  var pageVideoData = null;

  function stateTitle() {
    var vd = pageVideoData;
    if (!vd || !vd.title || !vd.bvid) return '';
    var m = /\/video\/(BV[0-9A-Za-z]+)/.exec(location.pathname);
    if (!m || m[1] !== vd.bvid) return '';
    return vd.title;
  }

  // 让 MAIN world 清点这个文档加载过的所有资源，返回可直接喂给 addDomMedia 的条目。
  // 这是「清空之后重新扫描」唯一能拿到东西的途径：那一刻没有任何新请求，DOM 里也
  // 没有地址（B站 走 MSE，<video> 的 src 是 blob:）。
  function scanPageMedia() {
    return mainRequest({ __MC_TYPE__: 'MC_SCAN_PAGE' }, 'pageMedia', 2500)
      .then(function (d) {
        if (!d) return [];
        var before = pageVideoData;
        pageVideoData = { title: d.title || '', bvid: d.bvid || '', cid: d.cid || 0 };
        // 身份变了就重报一次 —— 名字的候选里多了一路，缓存得跟着失效
        if (!before || before.bvid !== pageVideoData.bvid ||
            before.title !== pageVideoData.title) {
          sendPageInfo();
        }
        return (d.items || []).map(function (x) {
          return { url: x.url, tag: '', origin: 'page-scan', title: '' };
        });
      })
      .catch(function () { return []; });
  }

  // 抖音：aweme_id -> 文案。来自 feed 响应里同一个对象的 desc 字段。
  //
  // 这比从 DOM 里捞正文准得多：正文会被"展开"截断、会被自定义字体混淆、
  // 弹层里还可能同时挂着上一条。而 desc 和 aweme_id 是同一个对象里的两个字段，
  // 配上 DOM 锚点给的"当前在放哪条"，标题就不可能是上一条的。
  var awemeDesc = {};
  // aweme_id -> { desc, urls }。urls 是 feed 响应里的 play_addr，跟 desc / id 出自
  // 同一个对象 —— 归属和标题都不可能对不上，而且清空之后还能靠它重建资源。
  var awemeRecs = {};

  function awemeTitle() {
    var id = activeAwemeId();
    return (id && awemeDesc[id]) || '';
  }

  // 当前这条视频的地址。只发当前这一条：既够用，又不会把存储撑大。
  function awemeItems() {
    var id = activeAwemeId();
    var rec = id && awemeRecs[id];
    if (!rec || !rec.urls || !rec.urls.length) return [];
    // 只上报像媒体的地址。混进跳转接口的话，下载会存下一个网页。
    var MEDIA_LIKE = /\/video\/tos\/|\.mp4(\?|$)|\.m4s(\?|$)|\.webm(\?|$)/i;
    return rec.urls.filter(function (u) { return MEDIA_LIKE.test(String(u)); }).map(function (u) {
      return {
        url: u,
        tag: 'video',
        origin: 'aweme',
        groupId: 'dy:' + id,
        pageTitle: rec.desc || '',
        size: rec.size || 0,
        awemeAtCapture: id
      };
    });
  }

  // 拿到真标题就长期记住；拿到兜底名只记两秒，回头再试。
  function pageName() {
    var key = nameKey();
    if (nameCache.value && nameCache.key === key &&
        (nameCache.source !== 'fallback' || Date.now() - nameCache.at < FALLBACK_TTL)) {
      lastNameSource = nameCache.source;
      return nameCache.value;
    }
    var noteId = activeNoteId();
    var cands = [];
    // 顺序：页面自报（抖音 desc / B站 __INITIAL_STATE__）→ 正文 → og → JSON-LD
    //       → twitter → meta name → document.title。
    //
    // 正文要排在 og 之前：原先是 og 优先 —— "页面自己声明的，最可信"。实测在抖音上
    // 是反的：精选/笔记页的 og:title 是站点标语（"抖音精选电脑版 - 抖音旗下优质视频
    // 平台"），真正的标题是正文。那个标语不在通用词表里，isGeneric 拦不住。
    //
    // og 之后补的三路是给**常规站点**的：JSON-LD（结构化数据，站点改版最不容易动它）、
    // twitter:title、meta[name=title]。每一路都可能为空，空的会被 pick 跳过。
    // 正文（抖音弹层里的文案）。推荐流上没有 noteId、<video>.currentSrc 又是 blob:
    // （playingUrls 会把它滤掉），两个条件都不成立 —— 于是推荐页从来没取过正文，
    // 标题一直退到兜底名 "douyin"。补一个 aweme 锚点：它存在就说明页面上有明确主角。
    // 顺序按**代价**排，不按"看起来最像"排：
    //   awemeTitle / stateTitle 是内存查表（feed 的 desc、__INITIAL_STATE__），零成本；
    //   caption 要扫 DOM（最多几百个元素，textContent 是遍历整棵子树），最贵。
    // 内容上两者等价（抖音的 desc 就是那段文案），所以先查表，查到就不扫 DOM ——
    // 配合 title.js 里的惰性求值，命中时这次扫描根本不会发生。
    // 抖音 feed 里的 desc：跟 aweme_id 同一个对象，比从 DOM 里捞正文准。
    cands.push({ text: awemeTitle, source: 'aweme' });
    // 页面自报的当前视频标题（B站 __INITIAL_STATE__）：最干净、且跟 bvid 绑定。
    cands.push({ text: stateTitle, source: 'state' });
    if (noteId || playingUrls().length || activeAwemeId()) {
      cands.push({ text: captionText, source: 'caption' });
    }
    cands.push({ text: metaContent('meta[property="og:title"]'), source: 'og' });
    cands.push({ text: jsonLdTitle(), source: 'jsonld' });
    cands.push({ text: metaContent('meta[name="twitter:title"]'), source: 'twitter' });
    cands.push({ text: metaContent('meta[name="title"]'), source: 'meta' });
    cands.push({ text: document.title, source: 'title' });

    var r = window.PageTitle
      ? window.PageTitle.pick(cands, window.PageTitle.fallbackName(location.hostname, noteId))
      : { name: document.title, source: 'raw' };
    // 找不到具体标题（只剩站点名兜底）→ 用时间戳当默认名（2026-12-20_16-43-48）。
    // 带笔记号的（douyin_7628…）保留 —— 那是为了两篇笔记不重名。
    if (r.source === 'fallback' && !noteId && window.PageTitle && window.PageTitle.stampName) {
      if (!stampFallback) stampFallback = window.PageTitle.stampName();
      r = { name: stampFallback, source: 'fallback' };
    }
    nameCache = { key: key, value: r.name, source: r.source, at: Date.now() };
    lastNameSource = r.source;
    return r.name;
  }

  // 排查入口。__mcPageName() 直接给当前会用的名字（走真实缓存路径），
  // __mcPageNameDebug() 再把每一路各拿到了什么打出来。
  // DevTools 控制台要把上下文切到本扩展才看得到 —— 内容是隔离世界，不在页面里。
  window.__mcPageName = pageName;
  window.__mcPlaying = playingUrls;

  // 前 n 个字符的码位，写成 U+XXXX。字体混淆只有看码位才认得出来。
  function codePoints(s, n) {
    var out = [];
    var cps = Array.from(String(s || ''));
    for (var i = 0; i < cps.length && i < n; i++) {
      out.push('U+' + cps[i].codePointAt(0).toString(16).toUpperCase().padStart(4, '0'));
    }
    return out.join(' ') + (cps.length > n ? ' …' : '');
  }

  // 顺带把 data-cur 的候选全列出来：万一正文换了形状，这张表直接说明白该改哪儿，
  // 不用再来回猜一轮。
  window.__mcPageNameDebug = function () {
    nameCache = { key: '', value: '', source: '', at: 0 };   // 强制重算，别吃缓存
    var out = [];
    // 每一路来源各拿到了什么 —— 某个站名字不对时，把这张表贴回来就能定位是哪一路
    // 出的问题，不用再来回猜。空字符串表示那一路在这个页面上根本没有。
    out.push({ source: 'og', text: metaContent('meta[property="og:title"]') });
    out.push({ source: 'jsonld', text: jsonLdTitle() });
    out.push({ source: 'twitter', text: metaContent('meta[name="twitter:title"]') });
    out.push({ source: 'meta name', text: metaContent('meta[name="title"]') });
    out.push({ source: 'title 原文', text: document.title });
    if (window.PageTitle) {
      out.push({ source: 'title 剥站点名', text: window.PageTitle.stripSite(document.title) });
      out.push({ source: 'title 是否通用词', text: window.PageTitle.isGeneric(document.title) ? '是 ← 不可用' : '否' });
    }
    var noteId = activeNoteId();
    out.push({ source: 'noteId', text: noteId });
    out.push({ source: 'data-cur 候选', text: document.querySelectorAll(CAPTION_MARKED).length + ' 个' });
    if (noteId) out.push({ source: 'caption 取到', text: captionText() });
    out.push({ source: '=> 采用', text: pageName() });

    var rows = [];
    var marked = document.querySelectorAll(CAPTION_MARKED);
    for (var i = 0; i < marked.length; i++) {
      var t = textOf(marked[i]);
      rows.push({
        source: '候选 ' + i + ' <' + String(marked[i].tagName || '?').toLowerCase() + '>',
        text: t.length + ' 字 / ' + (marked[i].children || []).length + ' 子元素：' + t.slice(0, 50)
      });
    }
    // 码位。字体混淆的正文看着是汉字、textContent 却是私用区码位，
    // 光看文本看不出来，得看码位 —— U+E000..U+F8FF 就是被混淆了。
    var cap = noteId ? textOf(marked.length ? marked[0] : null) : '';
    if (cap) {
      rows.push({ source: '首字符码位', text: codePoints(cap, 12) });
      rows.push({ source: '是否混淆', text: window.PageTitle.looksGarbled(cap) ? '是 ← 正文不可用' : '否' });
    }
    var table = out.concat(rows);
    if (console.table) console.table(table); else console.log(table);
    return nameCache.value;
  };

  // ---------- 正在播的那条 ----------
  //
  // 抖音推荐流会把后面几条一起预加载，抓到的流里因此有好几条视频（实测一屏 4 条），
  // 但用户要的是屏幕上正在放的那一条。用 <video>/<audio> 的 src 认它最直接。
  //
  // 认不出来就返回空数组，调用方退化成"全都显示"。**绝不能因为认不出来就把东西
  // 藏起来** —— 走 MSE 的站点（B站的 DASH）currentSrc 是 blob:，天生认不出。
  function playingUrls() {
    var out = [];
    var els = document.querySelectorAll('video, audio');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el.readyState) continue;                       // 压根没开始加载
      if (el.paused && !(el.currentTime > 0)) continue;   // 没在播；播过后暂停的仍算相关
      var src = el.currentSrc || el.src;
      if (!src || /^blob:|^data:/.test(src)) continue;
      var u = fullUrl(src);
      if (out.indexOf(u) === -1) out.push(u);
    }
    return out;
  }

  // 推荐流当前在播的那一条 —— 抖音把视频 id 直接写在容器上，换片时它跟着换。
  //
  // 这是实测出来的，页面上唯一一处确定性的"当前视频"标记。我曾经用 <video> 的
  // currentSrc 当身份令牌，**那是错的**：抖音走 `video.srcObject = MediaSource`，
  // 页面上 4 个 <video> 的 currentSrc 全是空字符串，令牌恒为空，一次都没触发过。
  // ---------- 抖音精选页（/jingxuan 网格） ----------
  //
  // 推荐流是一屏一条：DOM 上有唯一的 [data-e2e="feed-active-video"][data-e2e-vid]。
  // 精选页是**网格**：一屏十几张卡片、每张都是独立视频，没有那个锚点，地址栏也不带
  // id（点开某张卡片后才会有 ?modal_id=… 或 /video/<id>）。所以"当前视频"从卡片认：
  //   - 鼠标停在卡片上（卡片预览会自动播放；hoverCard 是粘性的，鼠标移开去点扩展图标
  //     不会把身份丢掉）；
  //   - 卡片里正在播的预览 <video> 所在的卡片；
  //   - 地址里的 modal_id / /video/<id> / /note/<id>。
  // 认出 id 之后下载走的仍是详情接口（dyDetail），标题/地址同源，不需要 feed 映射。
  var hoverCard = { id: '', el: null };

  function isDouyinHost() {
    try { return /(?:^|\.)douyin\.com$/i.test(location.hostname); } catch (e) { return false; }
  }

  function isJingxuanPage() {
    try { return isDouyinHost() && /^\/jingxuan(?:\/|$)/i.test(location.pathname); } catch (e) { return false; }
  }

  function awemeIdFromHref(href) {
    var s = String(href || '');
    var m = s.match(/\/(?:video|note)\/(\d{15,25})/);
    if (m) return m[1];
    m = s.match(/[?&]modal_id=(\d{15,25})/);
    return m ? m[1] : '';
  }

  // 从卡片里的某个节点往上，找到"只包含这一张卡片"的容器（含正文）
  function cardRootOf(hit) {
    var node = hit;
    var hops = 0;
    while (node && node.parentElement && hops++ < 4) {
      var p = node.parentElement;
      if (!p.querySelectorAll) break;
      var links = p.querySelectorAll('a[href*="/video/"]');
      if (!links || links.length !== 1) break;
      node = p;
    }
    return node;
  }

  // 从鼠标所在元素往上认它属于哪张视频卡片
  function cardInfoOf(node) {
    var el = node;
    var hops = 0;
    while (el && hops++ < 12) {
      if (el.getAttribute) {
        var vid = el.getAttribute('data-e2e-vid') || el.getAttribute('data-aweme-id') || '';
        if (/^\d{15,25}$/.test(vid)) return { id: vid, el: cardRootOf(el) };
        var href = el.getAttribute('href') || el.href || '';
        var id = awemeIdFromHref(href);
        if (id) return { id: id, el: cardRootOf(el) };
      }
      el = el.parentElement;
    }
    // 卡片外层是 <div>（链接只是它里面的一个 <a>）：只有"里面只有一个视频链接"
    // 的祖先才算这张卡片的 —— 否则会爬到整个列表容器，认成别的卡片。
    el = node;
    hops = 0;
    while (el && hops++ < 8) {
      if (el.querySelectorAll) {
        var links = el.querySelectorAll('a[href*="/video/"]');
        if (links && links.length === 1) {
          var l = links[0];
          var id2 = awemeIdFromHref((l && l.getAttribute && l.getAttribute('href')) || (l && l.href) || '');
          if (id2) return { id: id2, el: el };
        }
        // 没有 /video/ 链接、只有内嵌的 data-e2e-vid：容器里恰好一个才算
        if (!links || !links.length) {
          var marked = el.querySelectorAll('[data-e2e-vid],[data-aweme-id]');
          if (marked && marked.length === 1 && marked[0].getAttribute) {
            var id3 = marked[0].getAttribute('data-e2e-vid') || marked[0].getAttribute('data-aweme-id') || '';
            if (/^\d{15,25}$/.test(id3)) return { id: id3, el: el };
          }
        }
      }
      el = el.parentElement;
    }
    return null;
  }

  function activeCardAwemeId() {
    // 1) 正在播的预览卡片
    try {
      var vids = document.querySelectorAll('video');
      for (var i = 0; i < vids.length; i++) {
        var v = vids[i];
        if (!v || v.paused || !(v.readyState > 0)) continue;
        var c = cardInfoOf(v);
        if (c && c.id) return c.id;
      }
    } catch (e) {}
    // 2) 鼠标停留过的卡片（粘性）
    return hoverCard.id || '';
  }

  try {
    document.addEventListener('mouseover', function (e) {
      if (!isJingxuanPage()) return;
      var c = cardInfoOf(e && e.target);
      if (!c || !c.id) return;
      if (hoverCard.id !== c.id) hoverCard = { id: c.id, el: c.el || null };
      else if (c.el && c.el !== hoverCard.el) hoverCard.el = c.el;
    }, true);
  } catch (e) {}

  function activeAwemeId() {
    if (isDouyinHost()) {
      try {
        var u = new URL(location.href);
        var mm = u.pathname.match(/\/(?:video|note)\/(\d{15,25})/);
        if (mm) return mm[1];
        var modal = u.searchParams.get('modal_id');
        if (modal && /^\d{15,25}$/.test(modal)) return modal;
      } catch (e) {}
    }
    if (isJingxuanPage()) return activeCardAwemeId();
    try {
      var el = document.querySelector('[data-e2e="feed-active-video"]');
      return (el && el.getAttribute('data-e2e-vid')) || '';
    } catch (e) { return ''; }
  }

  // 兜底：不用 srcObject 的站点（渐进式播放）currentSrc 是有值的，换片时它会变。
  // 抖音上这个恒为空，所以只是别的站点的补充信号。
  function playingToken() {
    var els = document.querySelectorAll('video, audio');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el.readyState) continue;
      if (el.paused && !(el.currentTime > 0)) continue;
      var src = el.currentSrc || el.src || '';
      if (src) return src;
    }
    return '';
  }

  // ---------- DOM scan ----------
  function scanDOM() {
    var found = [];
    var dedup = {};
    function push(item) {
      if (!item.url || dedup[item.url]) return;
      if (/^blob:|^data:|^chrome-extension:/.test(item.url)) return;
      dedup[item.url] = true;
      found.push(item);
    }

    var mediaEls = document.querySelectorAll('audio, video');
    for (var i = 0; i < mediaEls.length; i++) {
      var el = mediaEls[i];
      var tag = el.tagName.toLowerCase();
      var label = el.getAttribute('title') || el.getAttribute('aria-label') || '';
      if (el.src) push({ url: fullUrl(el.src), tag: tag, origin: 'dom-src', title: label });
      if (el.currentSrc && el.currentSrc !== el.src) {
        push({ url: fullUrl(el.currentSrc), tag: tag, origin: 'dom-currentSrc', title: label });
      }
      var srcs = el.querySelectorAll('source[src]');
      for (var s = 0; s < srcs.length; s++) {
        push({ url: fullUrl(srcs[s].src), tag: tag, origin: 'dom-source', title: label });
      }
    }

    var orphans = document.querySelectorAll('source[src]');
    for (var j = 0; j < orphans.length; j++) {
      var o = orphans[j];
      if (!o.closest('audio, video')) {
        push({ url: fullUrl(o.src), tag: 'unknown', origin: 'dom-source', title: '' });
      }
    }

    var links = document.querySelectorAll('a[href]');
    for (var k = 0; k < links.length; k++) {
      if (isMediaUrl(links[k].href)) {
        push({
          url: fullUrl(links[k].href),
          tag: 'unknown',
          origin: 'dom-link',
          title: (links[k].textContent || '').trim().substring(0, 100)
        });
      }
    }

    // <img>：抖音图文笔记的图片。
    // webRequest 看不到内存缓存命中的请求（Chrome 的已知限制），所以 DOM 才是
    // 图片的主要来源。归属判断交给 NoteGroup（纯逻辑、可测），见那个文件的注释。
    var active = activeNoteId();
    var imgs = document.querySelectorAll('img[src]');
    var imgBudget = 120;
    var candidates = [];
    for (var q = 0; q < imgs.length && imgBudget > 0; q++) {
      var el = imgs[q];
      var rawSrc = el.currentSrc || el.src;
      if (!rawSrc || /^data:|^blob:/.test(rawSrc)) continue;
      imgBudget--;
      candidates.push({
        node: el,
        url: fullUrl(rawSrc),   // NoteGroup 用它算图片身份，给两遍渲染去重
        title: el.alt || '',
        owner: ancestorNoteId(el)
      });
    }

    var noteIds = (window.NoteGroup && active)
      ? window.NoteGroup.assign(candidates, active, DOM_ADAPTER)
      : candidates.map(function () { return ''; });

    candidates.forEach(function (c, i) {
      push({ url: c.url, tag: 'img', origin: 'dom-img', title: c.title, noteId: noteIds[i] });
    });

    var objs = document.querySelectorAll('object[data], embed[src]');
    for (var m = 0; m < objs.length; m++) {
      var src = objs[m].tagName === 'OBJECT' ? objs[m].data : objs[m].src;
      if (src && isMediaUrl(src)) {
        push({ url: fullUrl(src), tag: objs[m].tagName.toLowerCase(), origin: 'dom-embed', title: '' });
      }
    }

    try {
      var iframes = document.querySelectorAll('iframe');
      for (var n = 0; n < iframes.length; n++) {
        try {
          var doc = iframes[n].contentDocument || iframes[n].contentWindow.document;
          if (!doc) continue;
          var im = doc.querySelectorAll('audio, video');
          for (var p = 0; p < im.length; p++) {
            if (im[p].src) push({ url: fullUrl(im[p].src), tag: im[p].tagName.toLowerCase(), origin: 'iframe', title: '' });
          }
        } catch (e) { /* cross-origin iframe */ }
      }
    } catch (e) { /* skip */ }

    var name = pageName();
    found.forEach(function (f) {
      f.pageUrl = location.href;
      f.pageTitle = name;
    });
    return found;
  }

  function scanWhenReady() {
    return new Promise(function (resolve) {
      if (document.readyState === 'complete' || document.readyState === 'interactive') {
        resolve(scanDOM());
      } else {
        document.addEventListener('DOMContentLoaded', function () { resolve(scanDOM()); });
        setTimeout(function () { resolve(scanDOM()); }, 3000);
      }
    });
  }

  // ---------- 当前页面的上下文 ----------
  //
  // popup 判定"哪些媒体属于当前这个页面"用的是**时间**：切换笔记那一刻之后才被
  // 请求过的，就属于当前页面。这比拍一个"最近 N 秒"的窗口有依据 —— 窗口多宽是猜的，
  // 而"这次切换之后"是事实。
  var pageCtx = { href: location.href, noteId: activeNoteId(), awemeId: activeAwemeId(), since: Date.now() };

  function sendPageInfo(fresh) {
    // fresh=true：强制重算名字。抖音换条之后正文是**后渲染**的，切换那一刻算出来的
    // 还是上一条的文案 —— 必须过一会儿再算一次，而且不能吃缓存。
    if (fresh) nameCache = { key: '', value: '', source: '', at: 0 };
    chrome.runtime.sendMessage({
      action: 'pageInfo',
      pageTitle: pageName(),
      // 名字是从哪一路来的。后台靠它判断"页面自己改口了"要不要采信 ——
      // 正文（caption）不算，抖音正文会重复渲染。
      titleSource: lastNameSource,
      pageUrl: location.href,
      noteId: pageCtx.noteId,
      awemeId: pageCtx.awemeId,
      since: pageCtx.since
    }).catch(function () {});
  }

  sendPageInfo();

  // 抖音切笔记/换片是 history 推一个 modal_id，地址栏变了但页面没重新加载。内容脚本
  // 在隔离世界里够不到页面的 pushState（页面调的是它自己那个函数），所以只能轮询比对
  // —— 500ms 一次的字符串比较，代价可以忽略。轮询最多晚 500ms 才发现切换。
  //
  // 但**推荐流的地址栏是恒定的**，一条条刷下去 URL 一个字都不变，所以还看第二个信号：
  // 当前视频的 id 换了（见 activeAwemeId）。
  // ---------- 排查通道 ----------
  //
  // 扩展的弹窗和 service worker 是 chrome-extension:// 页面，DevTools 协议默认碰不到
  // （要 --categoryExtensions，而它跟 autoConnect 冲突，实测直接卡死）。所以把排查
  // 需要的那几样主动打到**页面控制台**上 —— 页面控制台是能读的。
  //
  // 开关：在页面控制台执行 localStorage.__mcDebug = '1'。
  // 手动催一次：localStorage.__mcDebugPing = Date.now()。
  function debugOn() {
    try { return localStorage.getItem('__mcDebug') === '1'; } catch (e) { return false; }
  }
  var lastPing = null;
  function debugPing() {
    try { return localStorage.getItem('__mcDebugPing'); } catch (e) { return null; }
  }

  // 这一行同时含"页面侧看到的"(href/awemeId/noteId)和"后台存下来的"(mediaCount/
  // awemeMapSize/...)，排查时不用再猜是哪一段没接上。
  function debugLog(tag, extra) {
    if (!debugOn()) return;
    chrome.runtime.sendMessage({ action: 'debugSnapshot' }, function (bg) {
      var row = {
        href: location.href,
        awemeId: pageCtx.awemeId,
        noteId: pageCtx.noteId,
        bg: bg || { error: '后台没回' }
      };
      if (extra) { for (var k in extra) row[k] = extra[k]; }
      try { console.log('[MC] ' + tag + ' ' + JSON.stringify(row)); } catch (e) {}
    });
  }

  var lastAweme = pageCtx.awemeId;
  var lastToken = playingToken();
  // document_start 时 <title> 还没被解析出来，所以这里先记空串 —— 等它出现时
  // 会当成一次变化补报上去。不补报的话，后台拿到的永远是兜底名。
  var lastTitle = document.title || '';

  setInterval(function () {
    if (debugOn()) {
      var ping = debugPing();
      if (ping !== lastPing) { lastPing = ping; debugLog('ping'); }
    }

    var hrefChanged = location.href !== pageCtx.href;
    var aweme = activeAwemeId();
    // '' → 有值 也算换片：document_start 时锚点还没渲染，lastAweme 是 ''。
    // 旧写法要求 lastAweme 非空，第一条视频的 id 永远报不上去（拿不到详情接口要用的 id）。
    var awemeChanged = !!aweme && aweme !== lastAweme;
    if (aweme) lastAweme = aweme;
    var token = playingToken();
    var tokenChanged = !!token && !!lastToken && token !== lastToken;
    if (token) lastToken = token;
    // 标题也会晚到：B站/抖音都是先给一个骨架标题、渲染完再换成真的。
    // 不看这一路的话，早抓到的那批分片就永远冻在兜底名上（见 background.js 的
    // tabPageTitles 注释）—— 这就是「标题时有时无」。
    var titleNow = document.title || '';
    var titleChanged = titleNow !== lastTitle && titleNow !== '';
    if (titleChanged) lastTitle = titleNow;

    if (!hrefChanged && !awemeChanged && !tokenChanged && !titleChanged) return;

    if (hrefChanged || awemeChanged || tokenChanged) {
      // 只有**真的换了页面上下文**才推进 since：它是 popup 用来划分"这条媒体属于
      // 当前这个视频"的时间边界，标题变一下不能把它冲掉，否则页面上早先抓到的
      // 媒体会被当成上一个视频的。
      pageCtx = { href: location.href, noteId: activeNoteId(), awemeId: aweme, since: Date.now() };
      debugLog('switch', { from: hrefChanged ? 'href' : (awemeChanged ? 'awemeId' : 'currentSrc') });
      // 抖音换条那一下，页面上的文案还是上一条的（DOM 后渲染），document.title 又
      // 根本不变 —— 所以 500ms 的轮询永远发现不了"标题该换了"。这里补一次延迟重算。
      setTimeout(function () { sendPageInfo(true); }, 1200);
    } else {
      debugLog('title', { title: titleNow });
    }
    sendPageInfo();
  }, 500);

  // ---------- MAIN world bridge ----------
  var reqSeq = 0;
  var pending = {};

  function mainRequest(data, responseType, timeoutMs) {
    var id = ++reqSeq;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          reject(new Error('页面无响应（可能是页面脚本受限）'));
        }
      }, timeoutMs || 300000);
      pending[id] = { resolve: resolve, reject: reject, type: responseType, timer: timer };
      data.requestId = id;
      // Hand the bytes over rather than cloning them — a 300MB merged video
      // would otherwise be duplicated for the trip into the page context, and
      // the caller is done with the buffer either way.
      var transfer = (data.buffer instanceof ArrayBuffer) ? [data.buffer] : [];
      window.postMessage(data, '*', transfer);
    });
  }

  // Liveness probe of the MAIN-world bridge (2s budget)
  function mainPing() {
    var nonce = 'p' + (++reqSeq) + '-' + Date.now();
    return new Promise(function (resolve) {
      var done = false;
      function onMsg(e) {
        if (e.source !== window || !e.data || e.data.__MC_TYPE__ !== 'MC_PONG' || e.data.nonce !== nonce) return;
        done = true;
        window.removeEventListener('message', onMsg);
        resolve(true);
      }
      window.addEventListener('message', onMsg);
      setTimeout(function () { if (!done) { window.removeEventListener('message', onMsg); resolve(false); } }, 2000);
      window.postMessage({ __MC_TYPE__: 'MC_PING', nonce: nonce }, '*');
    });
  }

  // Fetch through the MAIN world. credentials: 'include' (default) or 'omit'.
  // The stall watchdog is reset on every stage/progress event, so a live
  // transfer never times out while a hung connection is aborted after 30s.
  function mainFetch(url, onProgress, opts) {
    opts = opts || {};
    var id = ++reqSeq;
    return new Promise(function (resolve, reject) {
      var entry = {
        resolve: resolve, reject: reject, type: 'fetch',
        onProgress: onProgress || null, timer: null
      };
      pending[id] = entry;
      function arm() {
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(function () {
          if (pending[id]) {
            delete pending[id];
            reject(new Error('抓取超时（30 秒无数据）'));
          }
        }, 30000);
      }
      entry.arm = arm;
      arm();
      window.postMessage({
        __MC_TYPE__: 'MC_FETCH',
        requestId: id,
        url: url,
        credentials: opts.credentials || 'include',
        range: opts.range || null
      }, '*');
    });
  }

  // Fetch from the ISOLATED world. With <all_urls> host permissions the
  // extension context bypasses CORS, and this channel carries the page's
  // Referer automatically — which most CDN anti-leech checks need.
  function isolatedFetch(url, onProgress, opts) {
    opts = opts || {};
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var headers = null;
    if (opts.range) {
      headers = new Headers();
      headers.set('Range', opts.range);
    }
    var watchdog = null;
    function arm() {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(function () { if (controller) controller.abort(); }, 30000);
    }
    arm();
    var init = { credentials: 'include', mode: 'cors' };
    if (controller) init.signal = controller.signal;
    if (headers) init.headers = headers;

    return fetch(url, init).then(function (resp) {
      if (!resp.ok && resp.status !== 0 && resp.status !== 206) throw new Error('HTTP ' + resp.status);
      var total = 0;
      try { total = parseInt(resp.headers.get('content-length') || '0', 10) || 0; } catch (e) {}
      var ct = '';
      try { ct = resp.headers.get('content-type') || ''; } catch (e) {}
      var sink = new ChunkSink(total);
      if (resp.body && resp.body.getReader) {
        var reader = resp.body.getReader();
        function pump() {
          return reader.read().then(function (r) {
            if (r.done) {
              var ab = sink.result();
              return { buffer: ab, size: ab.byteLength, contentType: ct };
            }
            sink.push(r.value);
            arm();
            if (onProgress) onProgress({ loaded: sink.length, total: total, stage: 'downloading' });
            return pump();
          });
        }
        return pump();
      }
      return resp.arrayBuffer().then(function (ab) {
        if (onProgress) onProgress({ loaded: ab.byteLength, total: ab.byteLength, stage: 'downloading' });
        return { buffer: ab, size: ab.byteLength, contentType: ct };
      });
    }).finally(function () { if (watchdog) clearTimeout(watchdog); });
  }

  // Collect stream chunks into one ArrayBuffer. When the server declared a
  // content-length we write straight into the final buffer and drop each chunk
  // as it lands: a 300MB DASH stream would otherwise hold the chunk list AND
  // the concatenated copy at the same time (~600MB peak) before muxing even
  // starts. Falls back to a chunk list when the length is unknown (chunked).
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

  // Unified byte fetch with a four-stage fallback chain:
  // isolated fetch (extension CORS bypass) → MAIN fetch w/ cookies
  // → MAIN fetch w/o cookies → (caller decides terminal browser download)
  function fetchBytes(url, onProgress, opts) {
    opts = opts || {};
    var attempts = [];
    attempts.push({ name: 'isolated', run: function () { return isolatedFetch(url, onProgress, opts); } });
    attempts.push({ name: 'main-include', run: function () {
      return mainPing().then(function (alive) {
        if (!alive) throw new Error('页面脚本无响应');
        return mainFetch(url, onProgress, { credentials: 'include', range: opts.range });
      });
    } });
    attempts.push({ name: 'main-omit', run: function () {
      return mainFetch(url, onProgress, { credentials: 'omit', range: opts.range });
    } });

    var errors = [];
    function next(i) {
      if (i >= attempts.length) {
        return Promise.reject(new Error('所有抓取通道均失败：' + errors.join('；')));
      }
      return attempts[i].run().catch(function (err) {
        if (err && err.cancelled) throw err;   // 用户取消：不再换通道重试
        errors.push(attempts[i].name + ': ' + (err && err.message || err));
        return next(i + 1);
      });
    }
    return next(0);
  }

  // Fetch a whole stream and make sure we really got all of it.
  // A Range-served url (Bilibili/Douyin DASH) normally answers an unranged GET
  // with the complete file, but a CDN that only ever replays fragments would
  // silently hand us 66KB of a 178MB video. When the real total is known, verify
  // and re-request the exact byte range as a second attempt.
  function fetchFull(url, expectedSize, onProgress) {
    // 有些 CDN 不接受裸 GET，必须带 Range —— 抖音就是这类。裸 GET 失败时先重试一次，
    // 别急着走"浏览器直接下载"那条路（跨域时它只会存下一个网页）。
    return fetchBytes(url, onProgress, {}).catch(function (e) {
      if (e && e.cancelled) throw e;   // 用户取消：不再换 Range 重试
      return fetchBytes(url, onProgress, { range: 'bytes=0-' });
    }).then(function (r) {
      r.expectedSize = expectedSize || 0;
      if (!expectedSize || r.size >= expectedSize * 0.999) {
        r.complete = true;
        return r;
      }
      if (onProgress) onProgress({ loaded: 0, total: expectedSize, stage: 'connecting' });
      return fetchBytes(url, onProgress, { range: 'bytes=0-' + (expectedSize - 1) })
        .then(function (r2) {
          r2.expectedSize = expectedSize;
          r2.complete = r2.size >= expectedSize * 0.999;
          return r2.size > r.size ? r2 : Object.assign(r, { complete: false });
        })
        .catch(function () {
          r.complete = false;
          return r;
        });
    });
  }

  // Human-readable note when a stream came back short of its advertised size.
  function shortNote(r) {
    if (r.complete || !r.expectedSize) return '';
    return '（实际 ' + fmtBytes(r.size) + ' / 应为 ' + fmtBytes(r.expectedSize) + '，可能不完整）';
  }

  function fetchText(url) {
    return fetchBytes(url, null, {}).then(function (r) {
      try {
        return new TextDecoder('utf-8').decode(new Uint8Array(r.buffer));
      } catch (e) {
        return String.fromCharCode.apply(null, new Uint8Array(r.buffer));
      }
    });
  }

  // ---- 大文件输出：写进 OPFS（源私有文件系统），不在内存里拼整块 ----
  //
  // 大视频的成品是几百 MB~几 GB：`new Uint8Array(total)` 会
  // RangeError: Array buffer allocation failed（实测：超过 200MB 就开始失败）。
  // 这里把成品按 4MB 一块写进 OPFS（落盘），内存里永远只有一块缓冲 —— 视频多大
  // 都不影响。写完拿 File 生成 blob URL 交给浏览器下载，过一会儿再删掉临时文件。
  function opfsSink(name) {
    try {
      if (!navigator.storage || !navigator.storage.getDirectory) return Promise.resolve(null);
    } catch (e) { return Promise.resolve(null); }
    return navigator.storage.getDirectory().then(function (root) {
      // 顺手清掉上次没删掉的临时文件（超过 1 天的）
      try {
        if (root.entries) {
          root.entries().then(function (it) {
            var step = function () {
              return it.next().then(function (r) {
                if (r.done) return;
                var n = r.value[0];
                if (n && n.indexOf('mc-dl-') === 0) {
                  root.getFileHandle(n).then(function (fh) { return fh.getFile(); }).then(function (f) {
                    if (Date.now() - f.lastModified > 86400000) return root.removeEntry(n);
                  }).catch(function () {});
                }
                return step();
              });
            };
            return step();
          }).catch(function () {});
        }
      } catch (e) {}
      return root.getFileHandle(name, { create: true });
    }).then(function (fh) {
      return fh.createWritable();
    }).then(function (w) {
      var chain = Promise.resolve();
      var total = 0;
      return {
        write: function (u8) {
          total += u8.length;
          chain = chain.then(function () { return w.write(u8); });
        },
        close: function () {
          return chain.then(function () { return w.close(); }).then(function () { return total; });
        },
        file: function () {
          return root_getFile(name);
        },
        remove: function () {
          try { root_remove(name); } catch (e) {}
        }
      };
    }).catch(function () { return null; });
  }

  function root_getFile(name) {
    return navigator.storage.getDirectory().then(function (root) {
      return root.getFileHandle(name);
    }).then(function (fh) { return fh.getFile(); });
  }

  function root_remove(name) {
    navigator.storage.getDirectory().then(function (root) { return root.removeEntry(name); }).catch(function () {});
  }

  // 用 File（OPFS 落盘）生成 blob URL 触发下载
  function saveFromFile(file, filename) {
    return new Promise(function (resolve, reject) {
      try {
        var url = URL.createObjectURL(file);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename || 'media';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () {
          try { document.body.removeChild(a); } catch (e) {}
          try { URL.revokeObjectURL(url); } catch (e) {}
        }, 180000);
        resolve({ ok: true });
      } catch (e) { reject(e); }
    });
  }

  function mainSave(filename, buffer, mime) {
    return mainRequest({
      __MC_TYPE__: 'MC_SAVE',
      filename: filename,
      buffer: buffer,
      mime: mime
    }, 'save');
  }

  // ---- 页面内任务（B站/抖音）的保存 + 可另存 ----
  // 成品 buffer 在内容脚本里。保存不再走页面上下文 <a download>（大文件 100MB+ 的
  // 页面 blob 弹另存为会把 Chrome 主进程卡死 —— B站实测「Google Chrome 未响应」），
  // 而是分块发给后台 → offscreen 写 OPFS → 后台 chrome.downloads 保存（与队列
  // 同一条已验证的保存路径，等真正落盘/取消才回结果）：
  //   - 成功 → 后台发 saveWatchResult(ok) → 删掉 keptSaves，释放内存
  //   - 用户取消另存为 → 后台发 saveWatchResult(cancelled) → 保留 buffer；
  //     弹窗卡片显示「另存」，点它通过 resaveKept 重新保存，不用重新下载
  // 扩展保存通道不可用（offscreen 创建失败等）时才回退原来的页面保存。
  var keptSaves = {};
  var KEPT_MAX = 2;
  var pendingPageSaves = {};

  function trimKeptSaves() {
    var keys = Object.keys(keptSaves);
    while (keys.length > KEPT_MAX) {
      delete keptSaves[keys.shift()];
    }
  }

  // chrome.runtime.sendMessage 的 Promise 包装（兼容 callback / Promise 两种桩）
  function sendBgMsg(msg) {
    return new Promise(function (resolve) {
      var done = false;
      function fin(r) { if (!done) { done = true; resolve(r); } }
      try {
        var ret = chrome.runtime.sendMessage(msg, function (resp) {
          var err = chrome.runtime.lastError;
          if (err) { fin({ ok: false, error: err.message }); return; }
          fin(resp || { ok: true });
        });
        if (ret && typeof ret.then === 'function') {
          ret.then(function (r) {
            if (r !== undefined) fin(r);
          }, function (e) {
            fin({ ok: false, error: String(e && e.message || e) });
          });
        }
      } catch (e) {
        fin({ ok: false, error: String(e && e.message || e) });
      }
    });
  }

  // Uint8Array 切片 → base64（分 32KB 子块，避免 apply 参数过多爆栈）
  function bytesToB64(u8, start, end) {
    var STEP = 0x8000;
    var parts = [];
    for (var i = start; i < end; i += STEP) {
      var sub = u8.subarray(i, Math.min(end, i + STEP));
      parts.push(String.fromCharCode.apply(null, sub));
    }
    return btoa(parts.join(''));
  }

  // 把成品交给后台/offscreen 保存。resolve({ok:true}) 或 {ok:false, cancelled:true}；
  // 通道不可用时 reject（err.noChannel=true，调用方回退页面保存）。
  function saveViaExtension(filename, buffer, mime, key) {
    var saveId = 'ps-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
    var u8 = (buffer && typeof buffer.subarray === 'function') ? buffer : new Uint8Array(buffer);
    var total = u8.length;
    var CHUNK = 1024 * 1024;   // 每块 1MB 原始字节 → base64 约 1.4MB 一条消息

    var waiter = new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (pendingPageSaves[saveId]) {
          delete pendingPageSaves[saveId];
          reject(new Error('保存超时（等待保存位置选择）'));
        }
      }, 12 * 60 * 1000);
      pendingPageSaves[saveId] = {
        resolve: function (r) { clearTimeout(timer); resolve(r); },
        reject: function (e) { clearTimeout(timer); reject(e); }
      };
    });
    waiter.catch(function () {});   // 通道失败提前退出时，避免未处理拒绝

    function sendChunks() {
      var pos = 0;
      function next() {
        if (pos >= total) return Promise.resolve();
        var end = Math.min(total, pos + CHUNK);
        var data = bytesToB64(u8, pos, end);
        pos = end;
        return sendBgMsg({ action: 'pageSaveChunk', saveId: saveId, data: data }).then(function (r) {
          if (r && r.ok === false) throw new Error((r && r.error) || '保存数据发送失败');
          // 每块之间让出主线程：B站页面很重，别让编码卡住页面
          return new Promise(function (res) { setTimeout(res, 0); });
        }).then(next);
      }
      return next();
    }

    return sendBgMsg({
      action: 'pageSaveBegin', saveId: saveId,
      filename: filename, size: total, key: key || ''
    }).then(function (r) {
      if (!r || r.ok === false) {
        var e = new Error((r && r.error) || '扩展保存通道不可用');
        e.noChannel = true;
        throw e;
      }
      return sendChunks();
    }).then(function () {
      return sendBgMsg({ action: 'pageSaveEnd', saveId: saveId });
    }).then(function (r) {
      if (!r || r.ok === false) throw new Error((r && r.error) || '保存数据发送失败');
      return waiter;
    }).catch(function (e) {
      var p = pendingPageSaves[saveId];
      if (p) { delete pendingPageSaves[saveId]; p.reject(e); }
      throw e;
    });
  }
  window.__mcSaveViaExtension = saveViaExtension;

  function pageSave(job, filename, buffer, mime) {
    var key = (job && job.cardKey) || '';
    if (key) {
      keptSaves[key] = { buffer: buffer, mime: mime, filename: filename, at: Date.now() };
      trimKeptSaves();
    }
    return saveViaExtension(filename, buffer, mime, key).then(function (r) {
      return r;   // ok:true 或 cancelled:true（取消另存为：任务完成，卡片待另存）
    }).catch(function (err) {
      if (!err || !err.noChannel) throw err;
      // 扩展保存通道不可用 → 回退页面保存（旧行为，仍用 saveWatch 跟踪）
      if (key) {
        try {
          chrome.runtime.sendMessage({ action: 'saveWatch', key: key, filename: filename }).catch(function () {});
        } catch (e) {}
      }
      return mainSave(filename, buffer, mime);
    });
  }

  function mainNavigate(url, filename) {
    return mainRequest({ __MC_TYPE__: 'MC_NAVIGATE', url: url, filename: filename }, 'navigate');
  }

  // Background chrome.downloads — no page navigation, no popup blocking.
  function bgDownload(url, filename) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage({ action: 'downloadDirect', url: url, filename: filename }, function (resp) {
          if (chrome.runtime.lastError || !resp || !resp.success) {
            reject(new Error((resp && resp.error) || '后台下载失败'));
          } else resolve();
        });
      } catch (e) { reject(e); }
    });
  }

  // Best-effort fallback chain when in-page fetch/mux cannot complete:
  // background download first, then in-page navigation as the last resort.
  function fallbackDownload(url, filename) {
    return bgDownload(url, filename).catch(function () {
      return mainNavigate(url, filename);
    });
  }

  window.addEventListener('message', function (e) {
    if (e.source !== window || !e.data || !e.data.__MC_TYPE__) return;
    var d = e.data;

    // feed 接口里读出来的 视频id ↔ 媒体 token，转给后台存起来（见 content_main.js）
    if (d.__MC_TYPE__ === 'MC_AWEME') {
      if (d.awemeId) {
        if (d.desc) {
          awemeDesc[d.awemeId] = d.desc;
          // feed 响应永远是**后到**的：名字早就按"没有 desc"算过一遍并缓存了。
          // 不失效的话，这条文案要等到下次换片才会用上（甚至一直用不上）。
          if (d.awemeId === activeAwemeId()) sendPageInfo(true);
        }
        if (d.urls && d.urls.length) {
          awemeRecs[d.awemeId] = { desc: d.desc || '', urls: d.urls, size: d.size || 0 };
        }
      }
      chrome.runtime.sendMessage({
        action: 'awemeMap',
        awemeId: d.awemeId,
        token: d.token
      }).catch(function () {});
      return;
    }

    if (d.__MC_TYPE__ === 'MC_MEDIA') {
      chrome.runtime.sendMessage({
        action: 'mediaFound',
        url: d.url,
        method: d.method,
        contentType: d.contentType || '',
        pageUrl: location.href,
        pageTitle: pageName()
      }).catch(function () {});
      return;
    }

    if (d.__MC_TYPE__ === 'MC_FETCH_STAGE') {
      var ps0 = pending[d.requestId];
      if (ps0 && ps0.type === 'fetch') {
        if (ps0.arm) ps0.arm();
        if (ps0.onProgress && d.stage) ps0.onProgress({ loaded: 0, total: d.total || 0, stage: d.stage });
      }
      return;
    }

    if (d.__MC_TYPE__ === 'MC_FETCH_PROGRESS') {
      var pf0 = pending[d.requestId];
      if (pf0 && pf0.type === 'fetch') {
        if (pf0.arm) pf0.arm();
        if (pf0.onProgress) {
          try {
            pf0.onProgress({ loaded: d.loaded, total: d.total, stage: 'downloading' });
          } catch (e) {
            // 用户取消：进度回调里抛的取消错误要 reject 这个 fetch，并通知页面中止
            if (e && e.cancelled) {
              delete pending[d.requestId];
              if (pf0.timer) clearTimeout(pf0.timer);
              pf0.reject(e);
              try { window.postMessage({ __MC_TYPE__: 'MC_FETCH_ABORT', requestId: d.requestId }, '*'); } catch (x) {}
            }
          }
        }
      }
      return;
    }

    if (d.__MC_TYPE__ === 'MC_PAGE_MEDIA') {
      var pm = pending[d.requestId];
      if (pm && pm.type === 'pageMedia') {
        if (pm.timer) clearTimeout(pm.timer);
        delete pending[d.requestId];
        pm.resolve(d);
      }
      return;
    }

    if (d.__MC_TYPE__ === 'MC_POST_LIST') {
      var pl = pending[d.requestId];
      if (pl && pl.type === 'postList') {
        if (pl.timer) clearTimeout(pl.timer);
        delete pending[d.requestId];
        if (d.ok) pl.resolve(d.data);
        else pl.reject(new Error(d.error || '作品列表接口失败'));
      }
      return;
    }

    if (d.__MC_TYPE__ === 'MC_DETAIL_RESULT') {
      var pd = pending[d.requestId];
      if (pd && pd.type === 'detail') {
        if (pd.timer) clearTimeout(pd.timer);
        delete pending[d.requestId];
        if (d.ok) pd.resolve(d.data);
        else pd.reject(new Error(d.error || '详情接口失败'));
      }
      return;
    }

    if (d.__MC_TYPE__ === 'MC_FETCH_RESULT') {
      var pf = pending[d.requestId];
      if (pf && pf.type === 'fetch') {
        if (pf.timer) clearTimeout(pf.timer);
        delete pending[d.requestId];
        if (d.ok) pf.resolve({ buffer: d.buffer, size: d.size, contentType: d.contentType });
        else pf.reject(new Error(d.error || '抓取失败'));
      }
      return;
    }

    if (d.__MC_TYPE__ === 'MC_SAVE_RESULT' || d.__MC_TYPE__ === 'MC_NAVIGATE_RESULT') {
      var ps = pending[d.requestId];
      if (ps) {
        if (ps.timer) clearTimeout(ps.timer);
        delete pending[d.requestId];
        if (d.ok) ps.resolve(d);
        else ps.reject(new Error(d.error || '保存失败'));
      }
    }
  });

  // ---------- Progress reporting to popup ----------
  // 页面内任务（B站/抖音）也登记在后台下载队列里（page 任务）：进度同时发给
  // 弹窗（jobProgress，更新卡片按钮进度）和后台队列（queueProgress，驱动弹窗
  // 「下载队列」区与页面浮层 HUD 的任务卡片 / 头部进度 / 速率）。
  var cancelledJobs = {};
  var jobMeters = {};

  function jobSpeedOf(jobId, loaded) {
    var m = jobMeters[jobId];
    if (!m) m = jobMeters[jobId] = { samples: [], lastBytes: 0, lastMoveAt: 0, rate: 0 };
    var now = Date.now();
    if (typeof loaded !== 'number' || loaded < 0) return m.rate || 0;
    if (loaded < m.lastBytes) loaded = m.lastBytes;
    if (loaded > m.lastBytes) { m.lastBytes = loaded; m.lastMoveAt = now; }
    m.samples.push({ t: now, b: loaded });
    while (m.samples.length > 2 && now - m.samples[0].t > 3000) m.samples.shift();
    if (!m.lastMoveAt || now - m.lastMoveAt > 1500) { m.rate = 0; return 0; }
    if (m.samples.length < 2) { m.rate = 0; return 0; }
    var a = m.samples[0], b = m.samples[m.samples.length - 1];
    var dt = (b.t - a.t) / 1000;
    m.rate = dt > 0.05 ? Math.max(0, Math.round((b.b - a.b) / dt)) : 0;
    return m.rate;
  }

  function report(jobId, percent, label, stats) {
    if (jobId && cancelledJobs[jobId]) {
      var ce = new Error('已取消');
      ce.cancelled = true;
      throw ce;
    }
    var pct = Math.max(0, Math.min(100, Math.round(percent)));
    var loaded = stats && typeof stats.loaded === 'number' ? stats.loaded : -1;
    var total = stats && typeof stats.total === 'number' ? stats.total : 0;
    var speed = loaded >= 0 ? jobSpeedOf(jobId, loaded) : 0;
    // 弹窗卡片按钮上的进度
    chrome.runtime.sendMessage({
      action: 'jobProgress',
      jobId: jobId,
      percent: pct,
      label: label || ''
    }).catch(function () {});
    // 后台队列条目（弹窗「下载队列」+ 页面浮层 HUD）
    var qm = {
      action: 'queueProgress',
      taskId: jobId,
      percent: pct,
      label: label || '',
      speed: speed
    };
    if (loaded >= 0) qm.loaded = loaded;
    if (total > 0) qm.total = total;
    chrome.runtime.sendMessage(qm).catch(function () {});
  }

  window.__mcReport = report;
  window.__mcCancelJob = function (id) { cancelledJobs[id] = true; };

  // ---------- 抖音批量下载（参考「阿抖」：我喜欢的视频 / 博主所有视频） ----------
  //
  // 列表来源：
  //   - 博主主页：MAIN world 调 /aweme/v1/web/aweme/post/ 分页拉全（has_more + max_cursor），
  //     接口不可用时退回 DOM 滚动抓取；
  //   - 喜欢页（/user/...?showTab=like）：页面 DOM 滚动抓取（阿抖在 /user/ 页就是这么做的）。
  // 下载：逐条复用详情接口链路（jobDyDetail：标题与可用地址同源），每条一个队列条目，
  // 队列 / 页面浮层里能看到每条进度，可单独取消；「停止」取消当前条并停止后续。
  function fetchPostPage(secUid, cursor, count) {
    var id = ++reqSeq;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (pending[id]) { delete pending[id]; reject(new Error('作品列表接口无响应')); }
      }, 20000);
      pending[id] = { resolve: resolve, reject: reject, type: 'postList', timer: timer };
      window.postMessage({
        __MC_TYPE__: 'MC_POST_LIST', requestId: id,
        secUid: String(secUid || ''), cursor: cursor || 0, count: count || 20
      }, '*');
    });
  }

  function dyListTitle(t) {
    return String(t || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  }

  // ---------- 批量遍历进度（到此为止 / 继续遍历） ----------
  // 网页版一行 6 个视频：深度按「已遍历的卡片数」记录，展示为行数 = ceil(N/6)。
  // 记录存在 chrome.storage.local 的 mcCollectDepth[pageKey]；下次一键下载时从记录
  // 深度继续遍历（跳过已遍历过的前 N 个），如此往复。
  var collectRun = null;
  var stopCollectPending = false;

  function collectKey(kind, secUid) {
    return (kind === 'post' ? 'post:' : 'like:') + (secUid || 'self');
  }
  function rowOf(n) { return Math.ceil((Number(n) || 0) / 6); }

  function readCollectDepths() {
    return new Promise(function (resolve) {
      try {
        if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
          resolve({}); return;
        }
        chrome.storage.local.get('mcCollectDepth', function (d) {
          resolve((d && d.mcCollectDepth) || {});
        });
      } catch (e) { resolve({}); }
    });
  }

  function writeCollectDepth(key, rec) {
    return readCollectDepths().then(function (all) {
      if (rec) all[key] = rec; else delete all[key];
      return new Promise(function (resolve) {
        try {
          if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) { resolve(); return; }
          chrome.storage.local.set({ mcCollectDepth: all }, function () { resolve(); });
        } catch (e) { resolve(); }
      });
    });
  }

  function collectProgressMsg(kind, key, loaded, collected) {
    try {
      chrome.runtime.sendMessage({
        action: 'collectProgress', kind: kind, key: key,
        loaded: loaded, collected: collected, rows: rowOf(loaded)
      }).catch(function () {});
    } catch (e) {}
  }

  // DOM 滚动抓取：用户页（作品 / 喜欢）的卡片网格。
  // 阿抖的选择器：[data-e2e="scroll-list"] > li > div > a（href 里 /video/<id> 或 /note/<id>）
  // resumeDepth：上次已遍历的卡片数（本次只返回它后面的新卡片）；stopCollect 可中途停止。
  function collectDomUserList(kind, key, resumeDepth) {
    resumeDepth = Math.max(0, Number(resumeDepth) || 0);
    return new Promise(function (resolve) {
      var seen = {};
      var ids = [];
      var cards = {};
      var finished = false;
      var run = {
        stopped: false,
        finish: function () { finish(true); }
      };
      collectRun = run;
      function finish(stopped) {
        if (finished) return;
        finished = true;
        if (collectRun === run) collectRun = null;
        var total = Math.max(resumeDepth, ids.length);
        var newItems = [];
        for (var i = resumeDepth; i < ids.length; i++) newItems.push(cards[ids[i]]);
        var rec = { depth: total, rows: rowOf(total), mode: 'dom', updatedAt: Date.now() };
        writeCollectDepth(key, rec);
        collectProgressMsg(kind, key, total, newItems.length);
        resolve({
          items: newItems, depth: total, rows: rowOf(total),
          stopped: !!stopped, atEnd: newItems.length === 0 && !stopped
        });
      }
      function scan() {
        var links = [];
        try {
          links = document.querySelectorAll('[data-e2e="scroll-list"] a[href*="/video/"], [data-e2e="scroll-list"] a[href*="/note/"]');
          if (!links || !links.length) {
            links = document.querySelectorAll('[data-e2e="scroll-list"] > li > div > a');
          }
          if (!links || !links.length) {
            links = document.querySelectorAll('a[href*="/video/"], a[href*="/note/"]');
          }
        } catch (e) { links = []; }
        for (var i = 0; i < links.length; i++) {
          var el = links[i];
          var href = (el && el.getAttribute && el.getAttribute('href')) || (el && el.href) || '';
          var m = String(href).match(/\/(video|note)\/(\d{15,25})/);
          if (!m || seen[m[2]]) continue;
          seen[m[2]] = 1;
          ids.push(m[2]);
          var title = '';
          try {
            var card = (el.closest && el.closest('li')) || el.parentElement || el;
            title = dyListTitle(
              (card && card.getAttribute && card.getAttribute('title')) ||
              (el.getAttribute && (el.getAttribute('title') || el.getAttribute('aria-label'))) ||
              (card && card.textContent) || ''
            );
          } catch (e) {}
          cards[m[2]] = { id: m[2], title: title, type: m[1] === 'note' ? 'note' : 'video' };
        }
        return ids.length;
      }
      function scrollBottom() {
        try {
          var list = document.querySelector('[data-e2e="scroll-list"]');
          var last = list && list.lastElementChild;
          if (last && last.scrollIntoView) last.scrollIntoView({ block: 'end' });
          else {
            var de = document.documentElement || document.body;
            window.scrollTo(0, (de && de.scrollHeight) || 0);
          }
        } catch (e) {}
      }
      scan();
      if (stopCollectPending) { stopCollectPending = false; finish(true); return; }
      collectProgressMsg(kind, key, Math.max(resumeDepth, ids.length), Math.max(0, ids.length - resumeDepth));
      var stable = 0, rounds = 0;
      function step() {
        if (finished) return;
        if (run.stopped || stopCollectPending) { stopCollectPending = false; finish(true); return; }
        if (rounds >= 120 || ids.length >= 2000) { finish(false); return; }
        var before = ids.length;
        scrollBottom();
        setTimeout(function () {
          if (finished) return;
          if (run.stopped || stopCollectPending) { stopCollectPending = false; finish(true); return; }
          scan();
          rounds++;
          collectProgressMsg(kind, key, Math.max(resumeDepth, ids.length), Math.max(0, ids.length - resumeDepth));
          if (ids.length > before) stable = 0; else stable++;
          if (stable >= 3) { finish(false); return; }
          step();
        }, 900);
      }
      step();
    });
  }

  // 博主作品：接口分页（最多 100 页 / 2000 条），支持停止 / 记录深度（cursor）继续；
  // 接口失败或为空时退回 DOM 抓取
  function collectPostList(secUid, key, resume) {
    var useResume = !!(resume && resume.mode === 'api');
    var resumeDepth = useResume ? (Number(resume.depth) || 0) : 0;
    var items = [], seen = {}, pages = 0;
    var cursor = useResume ? (Number(resume.cursor) || 0) : 0;
    var finished = false;
    var run = { stopped: false, finish: function () { run.stopped = true; } };
    collectRun = run;
    function done(stopped, atEnd) {
      if (finished) return null;
      finished = true;
      if (collectRun === run) collectRun = null;
      var total = resumeDepth + items.length;
      var rec = { depth: total, rows: rowOf(total), cursor: cursor, mode: 'api', updatedAt: Date.now() };
      writeCollectDepth(key, rec);
      collectProgressMsg('post', key, total, items.length);
      return { items: items, depth: total, rows: rowOf(total), stopped: !!stopped, atEnd: !!atEnd };
    }
    function step() {
      if (stopCollectPending) { stopCollectPending = false; run.stopped = true; }
      if (run.stopped) return Promise.resolve(done(true, false));
      return fetchPostPage(secUid, cursor, 20).then(function (data) {
        if (!data || (data.status_code && data.status_code !== 0)) {
          throw new Error((data && (data.status_msg || data.status_code)) || '作品列表接口返回异常');
        }
        var list = data.aweme_list || [];
        for (var i = 0; i < list.length; i++) {
          var a = list[i] || {};
          var id = String(a.aweme_id || '');
          if (!id || seen[id]) continue;
          seen[id] = 1;
          items.push({
            id: id,
            title: dyListTitle(a.desc || a.preview_title || ''),
            type: (a.images && a.images.length) ? 'note' : 'video'
          });
        }
        pages++;
        var nextCursor = data.max_cursor || data.cursor || 0;
        if (run.stopped) { cursor = nextCursor; return done(true, false); }
        if (data.has_more && list.length && pages < 100 && items.length < 2000) {
          cursor = nextCursor;
          return new Promise(function (r) { setTimeout(r, 800); }).then(step);
        }
        cursor = nextCursor;
        return done(false, items.length === 0);
      });
    }
    return step().catch(function () {
      if (collectRun === run) collectRun = null;
      if (finished) {
        return { items: items, depth: resumeDepth + items.length, rows: rowOf(resumeDepth + items.length), stopped: !!run.stopped, atEnd: false };
      }
      return collectDomUserList('post', key, 0);
    });
  }

  function collectUserList(kind, secUid, opts) {
    opts = opts || {};
    var key = collectKey(kind, secUid);
    return readCollectDepths().then(function (all) {
      var rec = opts.fromStart ? null : (all[key] || null);
      if (kind === 'post' && secUid) {
        return collectPostList(secUid, key, rec).then(function (r) {
          if (r && (r.stopped || r.items.length || r.atEnd)) return r;
          // 接口没拉到内容（不是到底）→ 退回 DOM 滚动抓取
          return collectDomUserList('post', key, (rec && rec.mode === 'dom') ? (rec.depth || 0) : 0);
        });
      }
      return collectDomUserList(kind, key, (rec && rec.mode === 'dom') ? (rec.depth || 0) : 0);
    });
  }
  window.__mcCollectDomUserList = collectDomUserList;

  // ---- 批量下载执行：逐条复用 dyDetail（每条一个队列条目，可单独取消） ----
  var batchRun = null;

  function batchFinish() {
    if (!batchRun) return;
    var b = batchRun;
    batchRun = null;
    chrome.runtime.sendMessage({
      action: 'batchDone', batchId: b.batchId, kind: b.kind,
      total: b.total, done: b.done, failed: b.failed, skippedNotes: b.skippedNotes || 0
    }).catch(function () {});
  }

  function runBatch(batchId, items, kind, opts) {
    opts = opts || {};
    if (batchRun && batchRun.active) {
      return { ok: false, error: '已有批量下载在进行中，请等它结束或先停止' };
    }
    var includeNotes = !!opts.includeNotes;
    var skippedNotes = 0;
    var todo = [];
    for (var bi = 0; bi < items.length; bi++) {
      var bit = items[bi] || {};
      if (bit.type === 'note' && !includeNotes) { skippedNotes++; continue; }
      todo.push(bit);
    }
    if (!todo.length) {
      return {
        ok: false, skippedNotes: skippedNotes,
        error: '列表里全是图文笔记（' + skippedNotes + ' 条），已跳过 —— 勾选「包含图文」可把图片打包下载'
      };
    }
    batchRun = {
      active: true, batchId: batchId, kind: kind || 'batch',
      items: todo, index: 0, done: 0, failed: 0, total: todo.length,
      skippedNotes: skippedNotes, currentJobId: ''
    };
    function next() {
      if (!batchRun || !batchRun.active) { batchFinish(); return; }
      if (batchRun.index >= batchRun.items.length) { batchFinish(); return; }
      var idx = batchRun.index++;
      var it = batchRun.items[idx] || {};
      var jobId = batchId + '-' + idx;
      var base = dySafeName(it.title) || ('douyin-' + it.id);
      var job = { id: jobId, awemeId: it.id, base: base, title: it.title || base, includeNotes: includeNotes };
      batchRun.currentJobId = jobId;
      chrome.runtime.sendMessage({
        action: 'queueEnqueue',
        task: {
          id: jobId, page: true, batchId: batchId, batchTotal: items.length, batchIndex: idx,
          kind: 'dyDetail', title: it.title || ('视频 ' + (idx + 1)), url: '',
          base: base, filename: base + '.mp4', tabId: 0
        }
      }).catch(function () {});
      runningJobs[jobId] = job;
      var p;
      try { p = jobDyDetail(job); } catch (e) { p = Promise.reject(e); }
      p.then(function (result) {
        delete runningJobs[jobId];
        delete cancelledJobs[jobId];
        delete jobMeters[jobId];
        var ok = !!(result && result.ok);
        if (ok) batchRun.done++; else batchRun.failed++;
        chrome.runtime.sendMessage({
          action: 'queueDone', taskId: jobId, ok: ok,
          cancelled: !!(result && result.cancelled),
          error: (result && result.error) || '',
          filename: (result && result.filename) || ''
        }).catch(function () {});
        next();
      }).catch(function (e) {
        delete runningJobs[jobId];
        delete cancelledJobs[jobId];
        delete jobMeters[jobId];
        batchRun.failed++;
        chrome.runtime.sendMessage({
          action: 'queueDone', taskId: jobId, ok: false,
          cancelled: !!(e && e.cancelled),
          error: (e && e.message) || '下载失败'
        }).catch(function () {});
        next();
      });
    }
    next();
    return { ok: true, total: items.length };
  }

  function stopBatch() {
    if (!batchRun || !batchRun.active) return { ok: false, error: '没有正在进行的批量下载' };
    batchRun.active = false;
    var cur = batchRun.currentJobId;
    if (cur) cancelledJobs[cur] = true;
    return { ok: true };
  }

  // ---------- Download jobs ----------
  var runningJobs = {};

  function mimeFor(ext, contentType) {
    if (contentType) return contentType.split(';')[0];
    var map = {
      mp4: 'video/mp4', m4a: 'audio/mp4', mp3: 'audio/mpeg',
      aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg',
      wav: 'audio/wav', flac: 'audio/flac', webm: 'video/webm', ts: 'video/mp2t'
    };
    return map[ext] || 'application/octet-stream';
  }

  function extOf(url, fallback) {
    var m = String(url).split('?')[0].match(/\.([a-z0-9]+)$/i);
    return m ? m[1].toLowerCase() : fallback;
  }

  function progressLabel(stage, loaded, total) {
    if (stage === 'connecting') return '正在连接资源服务器…';
    if (!total) return '正在下载数据… ' + fmtBytes(loaded);
    return '正在下载… ' + fmtBytes(loaded) + '/' + fmtBytes(total);
  }

  // 抓回来的不是媒体（403 页、登录页、跳转页）就别存 —— 存下去就是一个名叫
  // 「标题.mp4」的网页，比直接报错更让人摸不着头脑。
  function looksLikeMarkup(buf) {
    if (!buf || !buf.byteLength) return false;
    var u8 = new Uint8Array(buf);
    var n = Math.min(64, u8.length);
    var head = '';
    for (var i = 0; i < n; i++) head += String.fromCharCode(u8[i]);
    return /^\s*<(!doctype|html|head|body|script|\?xml)/i.test(head);
  }

  function hostOf(u) {
    try { return new URL(u).host; } catch (e) { return String(u || '').slice(0, 40); }
  }

  // 媒体 CDN 的主机。对这些地址不能用页面内 fetch，见 jobRaw 里的注释。
  // 只针对抖音的 CDN：B站 的页面内 fetch 是通的，别把它一起改了。
  var CDN_HOST = /(?:^|\.)(?:douyinvod\.com|douyinpic\.com|byteimg\.com)$/i;

  // ---------- 抖音：按 aweme_id 现取详情（权威数据）----------
  //
  // 为什么不直接用 feed 列表里的 play_addr：实测那个地址直接 GET 会 403（三个通道
  // 全 403），它不是当前可用的地址。detail 接口（页面同源、带 cookie）返回的
  // aweme_detail 里，标题（preview_title/desc）和可用播放地址出自同一个对象 ——
  // 标题和内容在源头就绑定，不会再出现"标题对、内容是后面几条"。
  function douyinDetail(awemeId) {
    if (!awemeId) return Promise.reject(new Error('缺少视频 id'));
    var id = ++reqSeq;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (pending[id]) { delete pending[id]; reject(new Error('详情接口无响应')); }
      }, 15000);
      pending[id] = { resolve: resolve, reject: reject, type: 'detail', timer: timer };
      window.postMessage({ __MC_TYPE__: 'MC_DETAIL', requestId: id, awemeId: String(awemeId) }, '*');
    });
  }

  // 从 detail 响应里取出：标题、候选视频地址（按兼容性排序）、音乐地址（可选）
  function dyDetailInfo(data) {
    var detail = data && (data.aweme_detail || data.detail || null);
    if (!detail) return null;
    var title = String(detail.preview_title || detail.desc || '').replace(/\s+/g, ' ').trim();
    var v = detail.video || {};
    var urls = [];
    var seen = {};
    function addAddr(addr) {
      var list = (addr && (addr.url_list || addr.urlList)) || [];
      for (var i = 0; i < list.length; i++) {
        var u = String(list[i] || '');
        if (!u || seen[u]) continue;
        if (!/^https?:\/\//i.test(u)) continue;
        if (/\/aweme\/v\d+\/(?:play|web)\b/i.test(u)) continue;
        seen[u] = 1;
        urls.push(u);
      }
    }
    // 顺序：h264（兼容性最好）→ auto（play_addr）→ 265 → 各清晰度档
    addAddr(v.play_addr_h264); addAddr(v.play_addr); addAddr(v.play_addr_265);
    var br = v.bit_rate || [];
    for (var bi = 0; bi < br.length && bi < 4; bi++) addAddr(br[bi] && (br[bi].play_addr || br[bi].playAddr));
    var audio = [];
    var aSeen = {};
    try {
      var al = (detail.music && detail.music.play_url && (detail.music.play_url.url_list || [])) || [];
      for (var ai = 0; ai < al.length; ai++) {
        if (al[ai] && !aSeen[al[ai]]) { aSeen[al[ai]] = 1; audio.push(al[ai]); }
      }
    } catch (e) {}
    // 图文笔记：detail.images 非空。此时 detail.video 里是 BGM/音频（不是内容画面），
    // 绝不能把 video 地址当视频下载 —— 以前批量下载图文时下到的就是 BGM。
    var images = [];
    var imSeen = {};
    try {
      var imList = detail.images || [];
      for (var im = 0; im < imList.length; im++) {
        var one = imList[im] || {};
        var iu = one.url_list || one.urlList || [];
        for (var ij = 0; ij < iu.length; ij++) {
          var u2 = String(iu[ij] || '');
          if (!u2 || !/^https?:\/\//i.test(u2) || imSeen[u2]) continue;
          imSeen[u2] = 1;
          images.push(u2);
          break;   // 每张图取第一个可用地址
        }
      }
    } catch (e) {}
    return {
      id: String(detail.aweme_id || ''),
      title: title,
      urls: urls,
      audio: audio,
      isNote: images.length > 0,
      images: images
    };
  }

  // 抓回来的字节是不是媒体（网页/文本/缺文件头一律拒绝，绝不保存成 标题.txt）
  function dyLooksLikeMedia(buf, contentType) {
    var ct = String(contentType || '').toLowerCase();
    if (/^text\/|application\/(?:json|xml|javascript|xhtml)/.test(ct)) return false;
    if (!buf || buf.byteLength < 8) return false;
    if (looksLikeMarkup(buf)) return false;
    var u8 = new Uint8Array(buf);
    function asc(off, str) {
      if (off + str.length > u8.length) return false;
      for (var i = 0; i < str.length; i++) if (u8[off + i] !== str.charCodeAt(i)) return false;
      return true;
    }
    if (asc(4, 'ftyp') || asc(4, 'moof') || asc(4, 'styp') || asc(4, 'sidx') || asc(4, 'mdat') || asc(4, 'moov') || asc(4, 'free')) return true;
    if (asc(0, 'ID3') || asc(0, 'RIFF') || asc(0, 'OggS') || asc(0, 'FLV') || asc(0, 'fLaC')) return true;
    if (u8[0] === 0x1A && u8[1] === 0x45 && u8[2] === 0xDF && u8[3] === 0xA3) return true;
    if (u8[0] === 0xFF && (u8[1] & 0xE0) === 0xE0) return true;
    return false;
  }

  window.__mcDyDetailInfo = dyDetailInfo;
  window.__mcDyLooksMedia = dyLooksLikeMedia;

  function dySafeName(s) {
    return String(s || '').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  }

  // 像「阿抖」那样在页面上下文里拉字节：plain fetch（不带 cookie）失败再试带 cookie。
  // 不走 isolated 通道（它是扩展上下文，和网页请求的头不一样）。
  function dyFetchPage(url, onProgress) {
    function viaMain(cred) {
      return mainPing().then(function (alive) {
        if (!alive) throw new Error('页面脚本无响应');
        return mainFetch(url, onProgress, { credentials: cred });
      });
    }
    return viaMain('omit').catch(function (e1) {
      if (e1 && e1.cancelled) throw e1;
      return viaMain('include').catch(function (e2) {
        if (e2 && e2.cancelled) throw e2;
        throw new Error('页面内抓取失败：' + (e2 && e2.message || e1 && e1.message || '未知错误'));
      });
    });
  }

  function jobDyDetail(job) {
    var wantId = String(job.awemeId || '');
    report(job.id, 3, '正在获取视频信息…');
    return douyinDetail(wantId).then(function (data) {
      var info = dyDetailInfo(data);
      if (!info) throw new Error('详情接口没有返回内容（可能需要登录，或接口被限制）');
      // 详情接口返回的必须是请求的那个视频（防止接口/参数错位拿到别的视频）
      if (info.id && wantId && info.id !== wantId) {
        throw new Error('详情接口返回的视频 id（' + info.id + '）与请求的不一致（' + wantId + '）');
      }
      // 图文笔记（detail.images 非空）：detail.video 里是 BGM/音频，不是内容画面。
      // 批量下载默认跳过（job.includeNotes === false）；勾选「包含图文」或单条下载时
      // 把图片逐张下载并打包成 zip（复用 jobGallery）。
      if (info.isNote) {
        if (job.includeNotes === false) {
          return { ok: false, skipped: true, error: '图文笔记，已跳过' };
        }
        var baseN = dySafeName(info.title) || dySafeName(job.base) || dySafeName(job.title) || 'douyin';
        report(job.id, 5, '图文笔记：正在下载 ' + info.images.length + ' 张图片…');
        return jobGallery(Object.assign({}, job, {
          files: info.images.map(function (u) { return { url: u, size: 0 }; }),
          base: baseN
        }));
      }
      if (!info.urls.length) {
        throw new Error('详情接口没有返回可用的视频地址（可能需要登录，或接口被限制）');
      }
      var base = dySafeName(info.title) || dySafeName(job.base) || dySafeName(job.title) || 'douyin';
      var filename = base + '.mp4';
      var idx = 0;
      function tryNext(lastErr) {
        if (idx >= info.urls.length) {
          return { ok: false, error: '所有候选地址都下载失败：' + (lastErr || '未知原因') };
        }
        var url = info.urls[idx++];
        report(job.id, 8, '正在下载（候选 ' + idx + '/' + info.urls.length + '）…');
        return dyFetchPage(url, function (p) {
          var pctv = p.total ? 10 + Math.min(78, (p.loaded / p.total) * 78) : (p.stage === 'connecting' ? 10 : 40);
          report(job.id, pctv, progressLabel(p.stage, p.loaded, p.total), { loaded: p.loaded, total: p.total });
        }).then(function (r) {
          if (!dyLooksLikeMedia(r.buffer, r.contentType)) {
            throw new Error('返回的不是媒体（像是网页/文本）');
          }
          if (!r.size) throw new Error('下载到 0 字节');
          report(job.id, 92, '正在保存文件…');
          return pageSave(job, filename, r.buffer, 'video/mp4').then(function () {
            return { ok: true, mode: 'raw', filename: filename };
          });
        }).catch(function (err) {
          if (err && err.cancelled) return { ok: false, cancelled: true, error: '已取消' };
          return tryNext((err && err.message) || String(err));
        });
      }
      return tryNext('');
    });
  }

  function jobRaw(job) {
    // 把主机名写进进度文案：下载失败时一眼就能看出用的是哪条地址 ——
    // 是 CDN 直链（douyinvod.com）还是页面地址（www.douyin.com），修法完全不同。
    report(job.id, 3, '正在连接 ' + hostOf(job.url) + '…');

    // 媒体 CDN 一律走**浏览器下载层**（chrome.downloads），不走页面内 fetch。
    //
    // 实测（2026-12-04）三条通道全堵死：
    //   不带 cookie → HTTP 403（地址的签名跟会话绑定）
    //   带 cookie   → Failed to fetch（CDN 没回 Access-Control-Allow-Credentials）
    // 这是死结：要 cookie 就必须带凭证，带凭证就被 CORS 拦。chrome.downloads 是
    // 浏览器层的下载，不受 CORS 约束、cookie 照带，是唯一能通的路。
    if (CDN_HOST.test(hostOf(job.url))) {
      return bgDownload(job.url, job.filename).then(function () {
        return { ok: true, mode: 'download' };
      });
    }
    return fetchFull(job.url, job.expectedSize, function (p) {
      var pctv = p.total ? 5 + Math.min(85, (p.loaded / p.total) * 85) : (p.stage === 'connecting' ? 5 : 30);
      report(job.id, pctv, progressLabel(p.stage, p.loaded, p.total), { loaded: p.loaded, total: p.total });
    }).then(function (r) {
      if (looksLikeMarkup(r.buffer)) {
        return {
          ok: false,
          error: '下载到的不是媒体（像是网页或错误页）—— 链接可能已过期，或该地址需要页面 Referer'
        };
      }
      // 字节数对不上就**别存**。以前 expectedSize 是 0 的时候，这里会把第一个分片
      // 当成整个文件存下来 —— 表现就是"无论多大的视频都 1 秒下好"，打开是残片。
      if (r.complete === false) {
        return {
          ok: false,
          error: '下载不完整：应有 ' + r.expectedSize + ' 字节，实际只拿到 ' + r.size +
            '（服务器可能不支持断点续传，或链接已过期）'
        };
      }
      if (!r.size) {
        return { ok: false, error: '下载到 0 字节 —— 链接可能已过期，请重新扫描后再试' };
      }
      report(job.id, 92, '正在保存文件…');
      var ext = extOf(job.url, 'mp4');
      return pageSave(job, job.filename, r.buffer, mimeFor(ext, r.contentType)).then(function () {
        return { ok: true, mode: 'raw', warning: shortNote(r) };
      });
    }).catch(function (err) {
      if (err && err.cancelled) return { ok: false, cancelled: true, error: '已取消' };
      // 媒体 CDN 不走"浏览器直接下载"：跨域时 download 属性会被忽略，浏览器按
      // 服务器给的名字存文件（实测存成 www.douyin.com.txt），Chrome 还会弹一句
      // "无法从网站上提取文件"。这条路对媒体从来没用，只会掩盖真实原因。
      if (/douyinvod|douyinpic|bilivideo|byteimg|hdslb/i.test(job.url)) {
        return {
          ok: false,
          error: '页面内抓取失败（' + hostOf(job.url) + '）：' + (err.message || err)
        };
      }
      return fallbackDownload(job.url, job.filename).then(function () {
        return { ok: true, mode: 'navigate', warning: '页面内抓取失败（' + (err.message || err) + '），已改用浏览器直接下载' };
      }).catch(function () {
        return { ok: false, error: err.message || '下载失败' };
      });
    });
  }

  function jobRemux(job) {
    var kind = job.mode; // 'video' | 'audio'
    report(job.id, 4, kind === 'video' ? '正在连接视频流…' : '正在连接音频流…');
    return fetchFull(job.url, job.expectedSize, function (p) {
      var pctv = p.total ? 6 + Math.min(70, (p.loaded / p.total) * 70) : (p.stage === 'connecting' ? 6 : 25);
      report(job.id, pctv, (kind === 'video' ? '视频流：' : '音频流：') + progressLabel(p.stage, p.loaded, p.total), { loaded: p.loaded, total: p.total });
    }).then(function (r) {
      if (!window.MediaMuxer || !window.MediaMuxer.isSupported()) {
        throw new Error('合成模块未加载');
      }
      // Remuxing a truncated fMP4 would produce a file that plays only the
      // first few seconds — surface it instead of saving a broken result.
      if (!r.complete) return { ok: false, error: '下载不完整' + shortNote(r) + '，已中止封装' };
      report(job.id, 82, '正在封装为标准文件…');
      return window.MediaMuxer.remux(r.buffer).then(function (out) {
        report(job.id, 94, '正在保存…');
        var filename = job.base + '.' + out.ext;
        return pageSave(job, filename, out.buffer, out.mime).then(function () {
          return { ok: true, mode: kind, filename: filename };
        });
      });
    }).catch(function (err) {
      if (err && err.cancelled) return { ok: false, cancelled: true, error: '已取消' };
      // Fallback: save the untouched bytes (keep .m4s for DASH fragments)
      var rawExt = /\.m4s(?:\?|$)/i.test(job.url) ? 'm4s' : (kind === 'audio' ? 'm4a' : 'mp4');
      return fallbackDownload(job.url, job.base + '.' + rawExt).then(function () {
        return { ok: true, mode: 'navigate', warning: '封装失败，已改为下载原始流（' + (err.message || '') + '）' };
      }).catch(function () {
        return { ok: false, error: err.message || '处理失败' };
      });
    });
  }

  function jobMerge(job) {
    report(job.id, 3, '正在同时连接视频流与音频流…');
    var vLoaded = 0, vTotal = 0, aLoaded = 0, aTotal = 0;
    function tick(stage, loaded, total) {
      if (stage === 'video') { vLoaded = loaded; vTotal = total; }
      else { aLoaded = loaded; aTotal = total; }
      // Each stream contributes up to 42% of the bar
      var vp = vTotal ? vLoaded / vTotal : (vLoaded ? 0.5 : 0);
      var ap = aTotal ? aLoaded / aTotal : (aLoaded ? 0.5 : 0);
      report(job.id, 4 + (vp + ap) * 41, '下载中… 视频 ' + fmtBytes(vLoaded) + (vTotal ? '/' + fmtBytes(vTotal) : '') +
        '，音频 ' + fmtBytes(aLoaded) + (aTotal ? '/' + fmtBytes(aTotal) : ''),
        { loaded: vLoaded + aLoaded, total: (vTotal || 0) + (aTotal || 0) });
    }

    var vPromise = fetchFull(job.videoUrl, job.videoSize, function (p) { tick('video', p.loaded, p.total); });
    var aPromise = fetchFull(job.audioUrl, job.audioSize, function (p) { tick('audio', p.loaded, p.total); });

    return Promise.all([vPromise, aPromise]).then(function (results) {
      if (!window.MediaMuxer || !window.MediaMuxer.isSupported()) {
        throw new Error('合成模块未加载');
      }
      // Muxing a half-downloaded stream yields a file that plays a few seconds
      // and then freezes — refuse rather than hand over a broken result.
      var shorts = [];
      if (!results[0].complete) shorts.push('视频流' + shortNote(results[0]));
      if (!results[1].complete) shorts.push('音频流' + shortNote(results[1]));
      if (shorts.length) {
        return { ok: false, error: '下载不完整，已中止合并：' + shorts.join('；') };
      }
      report(job.id, 88, '正在合并音视频（不重新编码）…');
      return window.MediaMuxer.merge(results[0].buffer, results[1].buffer).then(function (out) {
        report(job.id, 95, '正在保存完整视频…');
        var filename = job.base + '.' + out.ext;
        return pageSave(job, filename, out.buffer, out.mime).then(function () {
          return { ok: true, mode: 'merge', filename: filename };
        });
      });
    }).catch(function (err) {
      if (err && err.cancelled) return { ok: false, cancelled: true, error: '已取消' };
      // Fallback: deliver the two raw streams separately (background downloads
      // first, which neither navigates the page nor triggers popup blockers).
      var delay = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      return bgDownload(job.videoUrl, job.base + '_视频流.m4s').catch(function () {
        return mainNavigate(job.videoUrl, job.base + '_视频流.m4s');
      }).then(function () {
        return delay(400);
      }).then(function () {
        return bgDownload(job.audioUrl, job.base + '_音频流.m4s').catch(function () {
          return mainNavigate(job.audioUrl, job.base + '_音频流.m4s');
        });
      }).then(function () {
        return {
          ok: false,
          error: '自动合并失败（' + (err.message || '未知错误') + '），已分别下载视频流和音频流',
          fallback: true
        };
      }).catch(function () {
        return { ok: false, error: '合并失败且原始流下载失败：' + (err.message || '未知错误') };
      });
    });
  }

  // HLS (.m3u8): parse playlist, download every segment, decrypt AES-128,
  // transmux/assemble and mux into one complete MP4.
  function jobHls(job) {
    if (!window.HlsHandler) return Promise.resolve({ ok: false, error: 'HLS 模块未加载，请刷新页面后重试' });
    report(job.id, 2, '正在读取 HLS 播放清单…');
    var opfsName = 'mc-dl-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) + '.bin';
    return opfsSink(opfsName).then(function (sink) {
      var deps = {
        fetchText: fetchText,
        fetchBuffer: function (u, opts) {
          return fetchBytes(u, function (p) {
            // Per-segment progress is driven by HlsHandler's own percent callback;
            // keep this quiet to avoid fighting over the bar.
          }, { range: opts && opts.range }).then(function (r) { return r.buffer; });
        },
        sink: sink || undefined
      };
      return window.HlsHandler.processPlaylist(job.url, deps, function (p, label) {
        report(job.id, p, label);
      }).then(function (out) {
        var filename = job.base + '.' + out.ext;
        report(job.id, 96, '正在保存完整视频…');
        if (sink && out.buffer == null) {
          return sink.close().then(function () { return sink.file(); }).then(function (file) {
            return saveFromFile(file, filename);
          }).then(function () {
            setTimeout(function () { sink.remove(); }, 180000);
            return {
              ok: true, mode: 'hls', filename: filename,
              warning: out.skipped ? ('有 ' + out.skipped + ' 个分片源站缺失，已跳过') : ''
            };
          });
        }
        // 兜底：没有 OPFS 就照旧在内存里拼一块
        return pageSave(job, filename, out.buffer, out.mime).then(function () {
          return {
            ok: true, mode: 'hls', filename: filename,
            warning: out.skipped ? ('有 ' + out.skipped + ' 个分片源站缺失，已跳过') : ''
          };
        });
      });
    }).then(null, function (err) {
      if (err && err.cancelled) return { ok: false, cancelled: true, error: '已取消' };
      return { ok: false, error: 'HLS 下载失败：' + (err.message || err) };
    });
  }

  function jobMerge(job) {
    report(job.id, 3, '正在同时连接视频流与音频流…');
    var vLoaded = 0, vTotal = 0, aLoaded = 0, aTotal = 0;
    function tick(stage, loaded, total) {
      if (stage === 'video') { vLoaded = loaded; vTotal = total; }
      else { aLoaded = loaded; aTotal = total; }
      // Each stream contributes up to 42% of the bar
      var vp = vTotal ? vLoaded / vTotal : (vLoaded ? 0.5 : 0);
      var ap = aTotal ? aLoaded / aTotal : (aLoaded ? 0.5 : 0);
      report(job.id, 4 + (vp + ap) * 41, '下载中… 视频 ' + fmtBytes(vLoaded) + (vTotal ? '/' + fmtBytes(vTotal) : '') +
        '，音频 ' + fmtBytes(aLoaded) + (aTotal ? '/' + fmtBytes(aTotal) : ''),
        { loaded: vLoaded + aLoaded, total: (vTotal || 0) + (aTotal || 0) });
    }

    var vPromise = fetchFull(job.videoUrl, job.videoSize, function (p) { tick('video', p.loaded, p.total); });
    var aPromise = fetchFull(job.audioUrl, job.audioSize, function (p) { tick('audio', p.loaded, p.total); });

    return Promise.all([vPromise, aPromise]).then(function (results) {
      if (!window.MediaMuxer || !window.MediaMuxer.isSupported()) {
        throw new Error('合成模块未加载');
      }
      // Muxing a half-downloaded stream yields a file that plays a few seconds
      // and then freezes — refuse rather than hand over a broken result.
      var shorts = [];
      if (!results[0].complete) shorts.push('视频流' + shortNote(results[0]));
      if (!results[1].complete) shorts.push('音频流' + shortNote(results[1]));
      if (shorts.length) {
        return { ok: false, error: '下载不完整，已中止合并：' + shorts.join('；') };
      }
      report(job.id, 88, '正在合并音视频（不重新编码）…');
      return window.MediaMuxer.merge(results[0].buffer, results[1].buffer).then(function (out) {
        report(job.id, 95, '正在保存完整视频…');
        var filename = job.base + '.' + out.ext;
        return pageSave(job, filename, out.buffer, out.mime).then(function () {
          return { ok: true, mode: 'merge', filename: filename };
        });
      });
    }).catch(function (err) {
      if (err && err.cancelled) return { ok: false, cancelled: true, error: '已取消' };
      // Fallback: deliver the two raw streams separately (background downloads
      // first, which neither navigates the page nor triggers popup blockers).
      var delay = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      return bgDownload(job.videoUrl, job.base + '_视频流.m4s').catch(function () {
        return mainNavigate(job.videoUrl, job.base + '_视频流.m4s');
      }).then(function () {
        return delay(400);
      }).then(function () {
        return bgDownload(job.audioUrl, job.base + '_音频流.m4s').catch(function () {
          return mainNavigate(job.audioUrl, job.base + '_音频流.m4s');
        });
      }).then(function () {
        return {
          ok: false,
          error: '自动合并失败（' + (err.message || '未知错误') + '），已分别下载视频流和音频流',
          fallback: true
        };
      }).catch(function () {
        return { ok: false, error: '合并失败且原始流下载失败：' + (err.message || '未知错误') };
      });
    });
  }

  // HLS (.m3u8): parse playlist, download every segment, decrypt AES-128,
  // transmux/assemble and mux into one complete MP4.
  function jobHls(job) {
    if (!window.HlsHandler) return Promise.resolve({ ok: false, error: 'HLS 模块未加载，请刷新页面后重试' });
    report(job.id, 2, '正在读取 HLS 播放清单…');
    var deps = {
      fetchText: fetchText,
      fetchBuffer: function (u, opts) {
        return fetchBytes(u, function (p) {
          // Per-segment progress is driven by HlsHandler's own percent callback;
          // keep this quiet to avoid fighting over the bar.
        }, { range: opts && opts.range }).then(function (r) { return r.buffer; });
      }
    };
    return window.HlsHandler.processPlaylist(job.url, deps, function (p, label) {
      report(job.id, p, label);
    }).then(function (out) {
      report(job.id, 96, '正在保存完整视频…');
      var filename = job.base + '.' + out.ext;
      return pageSave(job, filename, out.buffer, out.mime).then(function () {
        return { ok: true, mode: 'hls', filename: filename };
      });
    }).then(null, function (err) {
      if (err && err.cancelled) return { ok: false, cancelled: true, error: '已取消' };
      return { ok: false, error: 'HLS 下载失败：' + (err.message || err) };
    });
  }

  // Single standalone .ts file -> MP4/M4A
  function jobTs(job) {
    report(job.id, 4, '正在连接 TS 视频流…');
    return fetchBytes(job.url, function (p) {
      var pctv = p.total ? 6 + Math.min(72, (p.loaded / p.total) * 72) : (p.stage === 'connecting' ? 6 : 25);
      report(job.id, pctv, progressLabel(p.stage, p.loaded, p.total), { loaded: p.loaded, total: p.total });
    }).then(function (r) {
      if (!window.HlsHandler) throw new Error('TS 转封装模块未加载');
      report(job.id, 84, '正在转封装为 MP4…');
      return window.HlsHandler.processTsSegments([r.buffer]).then(function (out) {
        report(job.id, 94, '正在保存…');
        var filename = job.base + '.' + out.ext;
        return pageSave(job, filename, out.buffer, out.mime).then(function () {
          return { ok: true, mode: 'ts', filename: filename };
        });
      });
    }).catch(function (err) {
      if (err && err.cancelled) return { ok: false, cancelled: true, error: '已取消' };
      return fallbackDownload(job.url, job.base + '.ts').then(function () {
        return { ok: true, mode: 'navigate', warning: '转封装失败，已改为下载原始 TS 文件（' + (err.message || '') + '）' };
      }).catch(function () {
        return { ok: false, error: err.message || '处理失败' };
      });
    });
  }

  // 抖音图集：逐张下载后打成一个 zip。
  // 串行下载既对 CDN 友好，也让进度数字有意义；打包成 zip 则是因为 Chrome
  // 会限制短时间内的大量自动下载 —— 一篇笔记十几张图逐个存会被拦下来。
  function jobGallery(job) {
    var files = job.files || [];
    if (!files.length) return Promise.resolve({ ok: false, error: '图集为空' });
    if (!window.ZipWriter) return Promise.resolve({ ok: false, error: '打包模块未加载，请刷新页面后重试' });

    var results = [];
    function next(i) {
      if (i >= files.length) return Promise.resolve();
      var f = files[i];
      return fetchFull(f.url, f.size || 0, null).then(function (r) {
        results.push({ name: galleryName(job.base, i, f.url), buffer: r.buffer });
        report(job.id, 3 + ((i + 1) / files.length) * 79,
          '正在下载图片 ' + (i + 1) + '/' + files.length + '…');
        return next(i + 1);
      });
    }

    return next(0).then(function () {
      report(job.id, 88, '正在打包 ' + results.length + ' 张图片…');
      var zip = window.ZipWriter.create(results);
      report(job.id, 94, '正在保存…');
      var filename = job.base + '.zip';
      return pageSave(job, filename, zip, 'application/zip').then(function () {
        return { ok: true, mode: 'gallery', filename: filename };
      });
    }).catch(function (err) {
      if (err && err.cancelled) return { ok: false, cancelled: true, error: '已取消' };
      return { ok: false, error: '图集下载失败：' + (err.message || err) };
    });
  }

  function galleryName(base, index, url) {
    var n = String(index + 1);
    if (n.length < 2) n = '0' + n;
    return base + '_' + n + '.' + extOf(url, 'jpg');
  }

  function fmtBytes(n) {
    if (!n) return '0B';
    if (n < 1048576) return (n / 1024).toFixed(0) + 'KB';
    return (n / 1048576).toFixed(1) + 'MB';
  }

  // ---------- Popup message handlers ----------
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg.action === 'ping') {
      sendResponse({
        ok: true,
        ready: document.readyState,
        hasMuxer: !!(window.MediaMuxer && window.MediaMuxer.isSupported()),
        hasHls: !!window.HlsHandler
      });
      return;
    }

    if (msg.action === 'mediaSeen') {
      ensureHud();
      // 浮层出现时顺手拉一次队列（可能已有在跑的任务）
      try {
        chrome.runtime.sendMessage({ action: 'queueList' }).then(function (r) {
          if (r && r.queue) { hudQueue = r.queue; if (hud) updateHud(); }
        }).catch(function () {});
      } catch (e) {}
      return;
    }

    if (msg.action === 'queueState' && msg.queue) {
      hudQueue = msg.queue;
      if (hud) updateHud();
      return;
    }

    if (msg.action === 'dlProgress') {
      // 抖音走 chrome.downloads，没有页面内进度事件 —— 由后台从
      // chrome.downloads.onChanged 捞出来推过来；队列任务也会带 loaded/total/speed。
      if (msg.done) hudProgress(null);
      else hudProgress(msg.percent || 0, (msg.percent || 0) + '%', msg.speed);
      return;
    }

    if (msg.action === 'cancelJob') {
      // 后台队列的「取消」：给页面内任务打标记，下一次进度回调就中止。
      // 任务还没开始（job 消息未到）也先记下，分发时立刻以取消收尾。
      if (msg.jobId) cancelledJobs[msg.jobId] = true;
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === 'pageSaveDone') {
      // 后台/offscreen 保存结束：成功 / 用户取消另存为 / 失败
      var psp = pendingPageSaves[msg.saveId];
      if (psp) {
        delete pendingPageSaves[msg.saveId];
        if (msg.ok) psp.resolve({ ok: true, cancelled: false });
        else if (msg.cancelled) psp.resolve({ ok: false, cancelled: true });
        else psp.reject(new Error(msg.error || '保存失败'));
      }
      return;
    }

    if (msg.action === 'saveWatchResult') {
      // 后台确认保存成功 → 释放 buffer；取消/失败 → 留着等「另存」
      if (msg.ok && msg.key) delete keptSaves[msg.key];
      return;
    }

    if (msg.action === 'resaveKept') {
      // 卡片上的「另存」：用内存里保留的成品重新走一次保存（不重新下载）
      var ks = keptSaves[msg.key];
      if (!ks) {
        sendResponse({ ok: false, error: '下载内容已失效（页面刷新或内存已释放），请重新下载' });
        return;
      }
      saveViaExtension(ks.filename, ks.buffer, ks.mime, msg.key).then(function (r) {
        sendResponse({ ok: true, cancelled: !!(r && r.cancelled) });
      }, function (e) {
        if (e && e.noChannel) {
          try {
            chrome.runtime.sendMessage({ action: 'saveWatch', key: msg.key, filename: ks.filename }).catch(function () {});
          } catch (x) {}
          mainSave(ks.filename, ks.buffer, ks.mime).then(function () {
            sendResponse({ ok: true });
          }, function (e2) {
            sendResponse({ ok: false, error: (e2 && e2.message) || '保存失败' });
          });
          return;
        }
        sendResponse({ ok: false, error: (e && e.message) || '保存失败' });
      });
      return true;
    }

    if (msg.action === 'scan') {
      // DOM 扫一遍 + 让页面自报一遍它加载过的资源。
      //
      // 后者是「重新扫描」真正起作用的那一半：B站 走 MSE，<video> 的 src 是 blob:，
      // DOM 里根本没有地址；而浏览器命中缓存时 webRequest 也不派发。只剩 performance
      // 的 resource 缓冲区还记得那些 .m4s —— 清空之后也只有它能救回来。
      collectMedia()
        .then(function (media) {
          sendResponse({
            media: media,
            playing: playingUrls(),
            context: {
              noteId: pageCtx.noteId,
              awemeId: activeAwemeId() || pageCtx.awemeId,
              since: pageCtx.since
            }
          });
        })
        .catch(function (e) {
          sendResponse({ media: [], playing: [], error: e.message });
        });
      return true;
    }

    // ---------- 抖音批量下载（参考「阿抖」：我喜欢的视频 / 博主所有视频） ----------
    if (msg.action === 'collectUserList') {
      collectUserList(msg.kind, msg.secUid, { fromStart: !!msg.fromStart }).then(function (r) {
        sendResponse({
          ok: true, items: (r && r.items) || [], total: ((r && r.items) || []).length,
          depth: (r && r.depth) || 0, rows: (r && r.rows) || 0,
          stopped: !!(r && r.stopped), atEnd: !!(r && r.atEnd)
        });
      }, function (e) {
        sendResponse({ ok: false, error: (e && e.message) || '收集失败' });
      });
      return true;
    }
    if (msg.action === 'stopCollect') {
      // 「到此为止」：停止遍历（DOM 滚动 / 接口分页），用当前已遍历到的结果
      if (collectRun && collectRun.finish) collectRun.finish();
      else stopCollectPending = true;
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === 'resetCollectDepth') {
      writeCollectDepth(msg.key || '', null).then(function () { sendResponse({ ok: true }); });
      return true;
    }
    if (msg.action === 'batchDownload') {
      var bItems = msg.items || [];
      if (!bItems.length) { sendResponse({ ok: false, error: '列表为空' }); return; }
      sendResponse(runBatch(msg.batchId, bItems, msg.kind, { includeNotes: !!msg.includeNotes }));
      return;
    }
    if (msg.action === 'stopBatch') {
      sendResponse(stopBatch());
      return;
    }

    if (msg.action === 'job') {
      var job = Object.assign({ id: msg.jobId || ('job-' + Date.now()) }, msg);
      if (runningJobs[job.id]) { sendResponse({ ok: false, error: '任务已在进行中' }); return; }
      if (cancelledJobs[job.id]) {
        delete cancelledJobs[job.id];
        chrome.runtime.sendMessage({
          action: 'queueDone', taskId: job.id, ok: false, cancelled: true, error: '已取消'
        }).catch(function () {});
        sendResponse({ ok: false, cancelled: true, error: '已取消' });
        return;
      }
      runningJobs[job.id] = job;
      report(job.id, 1, '准备中…');

      var exec;
      try {
        if (job.mode === 'dyDetail') exec = jobDyDetail(job);
        else if (job.mode === 'merge') exec = jobMerge(job);
        else if (job.mode === 'hls') exec = jobHls(job);
        else if (job.mode === 'gallery') exec = jobGallery(job);
        else if (job.mode === 'ts') exec = jobTs(job);
        else if (job.mode === 'video' || job.mode === 'audio') exec = jobRemux(job);
        else exec = jobRaw(job);
      } catch (e) {
        // job 函数一开始的 report 就可能因「已取消」同步抛错
        var ec = !!(e && e.cancelled);
        delete runningJobs[job.id];
        delete cancelledJobs[job.id];
        delete jobMeters[job.id];
        chrome.runtime.sendMessage({
          action: 'queueDone', taskId: job.id, ok: false, cancelled: ec,
          error: ec ? '已取消' : (e && e.message || '任务失败')
        }).catch(function () {});
        sendResponse({ ok: false, cancelled: ec, error: ec ? '已取消' : (e && e.message || '任务失败') });
        return;
      }

      function finishJobMsg(result, cancelled) {
        delete runningJobs[job.id];
        delete cancelledJobs[job.id];
        delete jobMeters[job.id];
        var ok = !!(result && result.ok) && !cancelled;
        var errMsg = (result && result.error) || '';
        if (!cancelled) {
          try {
            report(job.id, 100, (result && (result.warning || (result.ok ? '完成' : errMsg))) || '');
          } catch (x) {}
        }
        chrome.runtime.sendMessage({
          action: 'queueDone', taskId: job.id, ok: ok, cancelled: !!cancelled,
          error: cancelled ? '已取消' : errMsg,
          filename: (result && result.filename) || '',
          warning: (result && result.warning) || ''
        }).catch(function () {});
        return { ok: ok, cancelled: !!cancelled, error: errMsg };
      }
      exec.then(function (result) {
        finishJobMsg(result, !!(result && result.cancelled));
        sendResponse(Object.assign({ ok: true }, result));
      }).catch(function (e) {
        var cancelled = !!(e && e.cancelled);
        finishJobMsg({ ok: false, error: e.message || '任务失败' }, cancelled);
        sendResponse({ ok: false, cancelled: cancelled, error: e.message || '任务失败' });
      });
      return true; // async response
    }
  });
})();
