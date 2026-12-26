(function () {
  'use strict';

  // --- DOM refs ---
  var btnRescan = document.getElementById('btn-rescan');
  var btnSettings = document.getElementById('btn-settings');
  var btnClear = document.getElementById('btn-clear');
  var mediaList = document.getElementById('media-list');
  var programSection = document.getElementById('program-section');
  var programList = document.getElementById('program-list');
  var programCount = document.getElementById('program-count');
  var rawCount = document.getElementById('raw-count');
  var countLabel = document.getElementById('count-label');
  var statusBar = document.getElementById('status-bar');
  var globalProgress = document.getElementById('global-progress');
  var gpFill = document.getElementById('gp-fill');
  var gpPercent = document.getElementById('gp-percent');
  var gpLabel = document.getElementById('gp-label');
  var gpTitle = document.getElementById('gp-title');
  var filterInput = document.getElementById('filter');
  var typeFilter = document.getElementById('type-filter');
  var emptyHint = document.getElementById('empty-hint');

  // --- State ---
  var currentTabId = null;
  var currentTabUrl = '';
  var allItems = [];
  var groups = [];
  var standalone = [];
  var rawList = [];
  var activeJobs = {};      // jobId -> { cardEl, mode }
  var cardStates = {};      // cardKey -> { status:'done'|'unsaved', source:'queue'|'page', taskId? }
  var contentReady = false;
  var autoScan = true;
  var pollTimer = null;
  var lastSignature = '';

  // ================= Init =================
  function init() {
    bindQueueUi();
    bindBatchUi();
    initSaveDirBar();
    chrome.runtime.sendMessage({ action: 'queueList' }, function (resp) {
      if (resp && resp.queue) { queueTasks = resp.queue; renderQueue(); }
    });
    chrome.storage.local.get('options', function (data) {
      if (data.options && data.options.autoScan === false) autoScan = false;
    });

    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      if (!tabs || tabs.length === 0) { showStatus('error', '无法获取当前标签页'); return; }
      currentTabId = tabs[0].id;
      currentTabUrl = tabs[0].url || '';
      updateBatchPanel();
      if (isRestrictedUrl(currentTabUrl)) {
        showStatus('warn', '当前页面（' + getHost(currentTabUrl) + '）不支持媒体扫描');
        setEmpty('该页面类型无法扫描，请在普通网页（视频/音频页面）打开本插件。');
        return;
      }
      showStatus('info', '正在扫描：' + getHost(currentTabUrl) + ' …');
      ensureContentScript().then(function (ready) {
        contentReady = ready;
        if (autoScan) runScan(true);
        startPolling();
      });
    });

    chrome.runtime.onMessage.addListener(function (msg) {
      if (msg.action === 'jobProgress' && activeJobs[msg.jobId]) {
        updateJobProgress(msg.jobId, msg.percent, msg.label);
      }
      // 换片了（后台在 pageInfo 里发现 awemeId 变了）—— 立刻**重新扫描**，不是只重画。
      //
      // 只重画是不够的：列表里是上一次扫描的结果，新视频的 play_addr 根本没上报过。
      // 用户以前必须手动点「清空 + 重新扫描」才能拿到正确资源，就是在补这一步。
      if (msg.action === 'contextChanged') scheduleScan();
      if (msg.action === 'queueUpdate' && msg.queue) {
        queueTasks = msg.queue;
        renderQueue();
        renderBatchProgress();
      }
      if (msg.action === 'collectProgress' && batchState.collecting) {
        var cLoaded = msg.loaded || 0;
        var cRows = msg.rows || Math.ceil(cLoaded / 6);
        var cCol = msg.collected || 0;
        renderBatchProgress('正在遍历：已加载 ' + cLoaded + ' 个（第 ' + cRows + ' 行），本次新增 ' + cCol +
          ' 个… 点「到此为止」停止并下载当前结果');
        var cFill = document.getElementById('batch-progress-fill');
        if (cFill) cFill.style.width = Math.min(95, Math.max(8, cRows * 3)) + '%';
      }
      if (msg.action === 'batchDone') {
        batchState.active = false;
        batchState.collecting = false;
        renderBatchProgress();
        updateBatchPanel();
      }
    });
  }

  // ================= Content script lifecycle =================
  function ensureContentScript() {
    return pingContent().then(function (ok) {
      if (ok) return true;
      return injectContentScripts().then(function () { return pingContent(); });
    }).catch(function () { return false; });
  }

  function pingContent() {
    return new Promise(function (resolve) {
      try {
        chrome.tabs.sendMessage(currentTabId, { action: 'ping' }, function (resp) {
          if (chrome.runtime.lastError || !resp) resolve(false);
          else resolve(true);
        });
      } catch (e) { resolve(false); }
    });
  }

  function injectContentScripts() {
    return new Promise(function (resolve) {
      try {
        chrome.scripting.executeScript({
          target: { tabId: currentTabId, allFrames: false },
          files: ['content/aweme.js', 'content/content_main.js'],
          world: 'MAIN'
        }, function () {
          if (chrome.runtime.lastError) { resolve(false); return; }
          chrome.scripting.executeScript({
            target: { tabId: currentTabId, allFrames: false },
            files: ['vendor/mp4box.min.js', 'vendor/mcts.js', 'vendor/zip.js', 'content/muxer.js', 'content/hls.js', 'content/note-group.js', 'content/title.js', 'content/content.js']
          }, function () {
            resolve(!chrome.runtime.lastError);
          });
        });
      } catch (e) { resolve(false); }
    });
  }

  // 屏幕上正在播的那几条（内容脚本从 <video>/<audio> 的 src 认出来的）。
  // 认不出来就是空的 —— 此时**照旧全显示**，绝不因为认不出来就把东西藏起来。
  var playingSet = [];

  // 内容脚本报上来的当前页面上下文：当前视频的 aweme id、当前笔记、切换时刻。
  var pageContext = { noteId: '', awemeId: '', since: 0 };
  var lastNarrow = '';   // 这次收窄用的是哪条判据（显示在状态栏，排查用）

  // 视频 id → 媒体地址里的 token。内容脚本从 feed 接口响应里读出来（见 background.js
  // 的 tabAwemeMap）。**没有它就只能靠"谁在请求"猜，而实测那是必错的** —— 换片时
  // 新视频一个请求都不发（预加载好的），上一个视频反而还在拉。
  var awemeMap = {};

  // 轮询最多晚 500ms 才发现笔记切换（content.js 的 setInterval），而播放器在点击
  // 那一刻就开始拉了，所以往前放宽一点，别把这次切换自己的请求切掉。
  var NOTE_GRACE_MS = 2000;

  // 这条卡片是不是"正在播的那条"。URL 精确比：浏览器请求的就是它播的。
  function isPlaying(items) {
    if (!playingSet.length) return false;
    for (var i = 0; i < items.length; i++) {
      if (items[i] && playingSet.indexOf(items[i].url) !== -1) return true;
    }
    return false;
  }

  // ================= Scanning =================
  function runScan(showHints) {
    var domPromise = contentReady ? scanDom() : Promise.resolve({});
    return domPromise.then(function (resp) {
      playingSet = (resp && resp.playing) || [];
      pageContext = (resp && resp.context) || { noteId: '', since: 0 };
      return new Promise(function (resolve) {
        chrome.runtime.sendMessage({ action: 'addDomMedia', tabId: currentTabId, items: (resp && resp.media) || [] }, function () {
          resolve();
        });
      });
    }).then(function () {
      return fetchMedia();
    }).then(function (items) {
      allItems = items || [];
      var grouped = groupItems(allItems);
      groups = grouped.groups;
      standalone = grouped.standalone;
      rawList = grouped.rawItems || [];
      render();
      // 报**收窄之后**的条数。用 allItems.length 会变成"面板上两条、状态栏写着
      // 发现 12 个资源"，看着像坏了 —— 而收窄才是这个插件现在的正常工作方式。
      var shown = grouped.total;
      if (shown === 0) {
        if (showHints) {
          showStatus('warn', '暂未捕获到媒体。请先在页面中播放视频/音频，再点「重新扫描」');
          setEmpty('未捕获到媒体资源。\n请先在页面中播放，播放器开始加载后再扫描。');
        }
      } else {
        var n = groups.length;
        showStatus('ok', '当前页面 ' + shown + ' 个资源' + (n ? '，' + n + ' 个节目卡片' : '') +
          (lastNarrow ? ' · 归属 ' + lastNarrow : ''));
      }
    }).catch(function () {
      if (showHints) showStatus('error', '扫描失败，请刷新页面后重试');
    });
  }

  function scanDom() {
    return new Promise(function (resolve) {
      chrome.tabs.sendMessage(currentTabId, { action: 'scan' }, function (resp) {
        if (chrome.runtime.lastError) { contentReady = false; resolve({}); return; }
        resolve(resp || {});
      });
    });
  }

  // 一次取回媒体、视频id↔token 映射、以及**当前**在播视频的 id。
  function fetchMedia() {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage({ action: 'getMedia', tabId: currentTabId }, function (resp) {
        awemeMap = (resp && resp.awemeMap) || {};
        cardStates = (resp && resp.cardStates) || {};
        // 当前视频 id **每次轮询都要刷**。只在打开弹窗时扫一次是不够的 —— 用户是
        // 一边往下刷一边看着这个面板的，扫描不会重跑，于是 id 永远停在第一条：
        // 表现就是"视频卡片出现过一次就不再刷新"；点清除之后更糟，新来的媒体
        // 一条都匹配不上那个旧 token，节目区变空、只剩「其他媒体资源」在涨。
        // 后台没见过这个字段（undefined）时保留扫描时拿到的值。
        var prevAweme = pageContext.awemeId;
        if (resp && resp.currentAwemeId !== undefined) pageContext.awemeId = resp.currentAwemeId;
        // 轮询也兜一层：换片通知可能没收到（弹窗是后开的、或者后台刚醒）。
        if (prevAweme !== pageContext.awemeId) scheduleScan();
        // 「当前页面」的时间边界也要每次刷 —— 同一个道理：开着面板换视频时，
        // 扫描不会重跑，since 停在打开那一刻，上一个视频的分片就还留在节目区里。
        if (resp && resp.pageSince) pageContext.since = resp.pageSince;
        resolve((resp && resp.media) || []);
      });
    });
  }

  // 当前这个视频在媒体地址里的 token。表里找不到就返回空 —— 空表示"不知道"，
  // 不表示"不属于"，调用方必须区别对待（不能拿它去筛东西）。
  function currentAwemeToken() {
    var id = pageContext.awemeId;
    if (!id) return '';
    var keys = Object.keys(awemeMap);
    for (var i = 0; i < keys.length; i++) {
      if (awemeMap[keys[i]] === id) return keys[i];
    }
    return '';
  }

  // 换片后自动重扫。防抖 250ms：快速连滑时别每一条都跑一遍完整扫描。
  var scanTimer = null;
  var scanning = false;   // 防重入：runScan 里也会 fetchMedia，别自己触发自己
  function scheduleScan() {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(function () {
      scanTimer = null;
      if (currentTabId === null || scanning) return;
      if (Object.keys(activeJobs).length > 0) return;   // 下载中别打断
      scanning = true;
      var done = function () { scanning = false; };
      try {
        var p = runScan(false);
        if (p && p.then) p.then(done, done);
        else done();
      } catch (e) { done(); }
    }, 250);
  }

  // 拉一次最新状态并重画（内容没变就不动 DOM）。
  function refreshNow() {
    if (Object.keys(activeJobs).length > 0) return; // don't rebuild UI during jobs
    return fetchMedia().then(function (items) {
      items = items || [];
      var g = groupItems(items);
      if (signatureOf(items, g.groups) === lastSignature) {
        applyCardStates();   // 媒体没变，但「已下载 / 待另存」状态可能变了 —— 只打补丁不重画
        return;
      }
      allItems = items;
      groups = g.groups;
      standalone = g.standalone;
      rawList = g.rawItems || [];
      render();
    });
  }

  // 轮询只是**兜底**（媒体陆续到达时补上）。换片那一下靠后台推消息（见下面
  // contextChanged）—— 用户刷到下一条就该立刻看到，不该等下一次轮询。
  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(refreshNow, 1500);
  }

  // ================= Grouping =================
  function urlDir(u) {
    try { return new URL(u).pathname.replace(/[^/]*$/, ''); } catch (e) { return ''; }
  }

  // 一张图的身份：路径里 "~tplv-" 之前那一段。抖音把同一张图在 DOM 里渲染两遍、
  // 还可能按不同变换各给一个 URL，但这一段相同。
  // 规则只在 content/note-group.js 里定义一处，popup.html 把它一并加载进来。
  function imageKey(url) {
    return (window.NoteGroup && window.NoteGroup.imageKey)
      ? window.NoteGroup.imageKey(url)
      : url;
  }

  function groupItems(items) {
    // 浅拷一份再动 —— 下面要按"当前页面"修正 muxed，那是**这次渲染的解读**，
    // 不该写回 allItems（后台存的那份是原始观测）。
    items = items.map(function (it) { return Object.assign({}, it); });

    // 只留当前这个视频的媒体 —— **节目区和「其他媒体资源」都只留它**。
    //
    // 用户的规矩：刷过去的视频是他不喜欢的内容，没有留在插件里的必要；插件专精于
    // "用户停留的这个页面"的完整视频提取。所以其他视频的记录不该在任何地方露面。
    // （后台那边同时会把它们真删掉，见 background.js 的 pruneToCurrent。）
    //
    // 认不出当前视频（没映射、别的站点、接口变了）时 tok 为空，一条都不筛 ——
    // 认不出只是"这次没收敛"，藏错却是把用户正看着的东西弄没了。
    var narrow = '未定';
    var tok = currentAwemeToken();
    if (tok) {
      // 精确：token 和 aweme_id 出自同一个 feed 对象
      items = items.filter(function (it) { return String(it.url || '').indexOf(tok) !== -1; });
      narrow = 'token';
    } else if (pageContext.awemeId) {
      // 映射表里没有当前这条。实测抖音首屏那批视频不是接口来的（RENDER_DATA 水合完
      // 就被清空），它们压根没有 id↔token 映射 —— 反查必然落空。
      // 退一步用**时间归属**：在它上屏期间被请求的媒体就是它的。
      // 但一条都对不上时**不许筛** —— 认不准就整批放行，宁可多显示，
      // 也不要把面板清空（锚点可能比媒体请求晚到）。
      var mine = items.filter(function (it) {
        return it.awemeAtCapture && it.awemeAtCapture === pageContext.awemeId;
      });
      // 没有映射时，**只信 feed 给的条目**：它的 desc / 地址 / id 出自同一个对象，
      // 而网络抓到的只能按时间猜（抖音预加载会把下一条算到当前头上）。
      // 有权威条目就只留它，别把猜出来的一起掺进来。
      var auth = mine.filter(function (it) { return it.origin === 'aweme'; });
      if (auth.length) { items = auth; narrow = 'aweme'; }
      else if (mine.length) { items = mine; narrow = '时间'; }
    }
    lastNarrow = narrow;

    var map = {};
    var solo = [];
    var rawItems = [];
    var streamGroups = [];
    var hlsDirs = [];
    var galleryMap = {};

    // 当前视频里有一条**独立的音频流** → 那些标着"已混流"的视频其实只有画面。
    // 依据是"它确实单独拉了一条音频"：真混流的文件不需要再拉一条。
    // 不做这一步的话，卡片上写着「视频 + 音频（已混流）」，下下来是部没声音的片子。
    // （items 在上面已经收窄到当前视频了，这里不用再筛。）
    var pageAudio = items.filter(function (it) {
      return it.kind === 'audio' && !it.live && onCurrentPage(it);
    });
    if (pageAudio.length) {
      items.forEach(function (it) {
        // **feed 给的条目豁免**：抖音的 play_addr 只给完整单文件（画面+声音）。
        // 页面上那条独立音频轨是播放器为 MSE 拉的，跟它不是一对 —— 拿"有独立
        // 音频"去否定它，就会把完整文件降级成"只有画面"，逼着走合并。
        // 而合并要页面内 fetch，抖音 CDN 是 CORS 死结，必然失败，最后退成
        // "浏览器直接下载" —— 跨域时 download 属性被忽略，文件名变成主机名
        // （实测存成 douyin.com）。
        if (it.origin === 'aweme') return;
        if (it.kind === 'video' && it.muxed && !it.live && onCurrentPage(it)) it.muxed = false;
      });
    }

    // HLS / DASH playlists and 抖音 notes become their own program cards
    items.forEach(function (it) {
      // 图集：只有被 DOM 判定属于某一篇笔记的图才成卡片。没有归属的（搜索页上
      // 其他笔记的缩略图）落到下方裸列表，不参与聚合 —— 否则一屏几十条笔记的
      // 缩略图会被并成一张"图集"。
      if (it.kind === 'image') {
        if (!it.groupId) return; // 交给第二遍循环放进裸列表
        if (!galleryMap[it.groupId]) galleryMap[it.groupId] = [];
        galleryMap[it.groupId].push(it);
        return;
      }
      // 直播拉流没有终点，既不能当普通文件下载也不能当点播卡片
      if (it.live) {
        rawItems.push(it);
        return;
      }
      if (it.kind === 'stream' || it.container === 'hls' || it.container === 'dash') {
        var isHls = it.container === 'hls' || /\.m3u8(\?|$)/i.test(it.url);
        streamGroups.push({
          hls: isHls,
          dash: !isHls,
          url: it.url,
          title: (it.pageTitle || getHost(currentTabUrl) || '流媒体节目') + (isHls ? '（HLS 分片视频）' : '（DASH 清单）'),
          rawTitle: it.pageTitle || getHost(currentTabUrl) || '流媒体节目',
          timestamp: it.timestamp || 0,
          items: [it]
        });
        if (isHls) hlsDirs.push(urlDir(it.url));
      }
    });

    items.forEach(function (it) {
      if (it.live) return;                                          // 已在第一遍推进裸列表
      if (it.kind === 'image' && it.groupId) return;                // 已进图集卡片
      if (it.kind === 'stream' || it.container === 'hls' || it.container === 'dash') return;
      // When an HLS playlist is present, its hundreds of .ts segments are noise:
      // hide .ts pieces living in the same directory as a captured playlist.
      if (it.container === 'ts' && hlsDirs.length && hlsDirs.indexOf(urlDir(it.url)) !== -1) return;
      rawItems.push(it);
      if (it.groupId) {
        if (!map[it.groupId]) {
          map[it.groupId] = { id: it.groupId, videos: [], audios: [], items: [] };
        }
        var g = map[it.groupId];
        g.items.push(it);
        if (it.kind === 'video') g.videos.push(it);
        else if (it.kind === 'audio') g.audios.push(it);
        else solo.push(it);
      } else {
        solo.push(it);
      }
    });
    // **完整混流优先**。
    //
    // 抖音的 feed 给的是单文件（画面+声音），而播放器实际请求的是分离轨
    // （media-video / media-audio）。选分离轨就得合并，合并要走页面内 fetch，
    // 抖音 CDN 是 CORS 死结 —— 必然失败。所以这里按"是不是完整文件"排序，
    // 而不是按来源排。B站 没有混流条目，这一项对它是 0，行为不变。
    var rank = function (x) {
      return (x.muxed ? 1 : 0) * 1e13 + (x.code || 0) * 1000 + (x.size || 0);
    };
    var list = Object.keys(map).map(function (k) {
      var g = map[k];
      g.videos.sort(function (a, b) { return rank(b) - rank(a); });
      g.audios.sort(function (a, b) { return rank(b) - rank(a); });
      g.video = g.videos[0] || null;
      g.audio = g.audios[0] || null;
      // feed 给的完整文件自带声音，**不配对音频轨**。
      // 配了就会渲染成 B站 式的「完整视频 / 仅视频 / 仅音频」三按钮，主按钮是合并 ——
      // 而抖音合并要页面内 fetch，CORS 死结必然失败，最后退成"浏览器直接下载"，
      // 跨域时 download 属性被忽略，文件名变成主机名（实测存成 douyin.com）。
      if (g.video && g.video.muxed && g.video.origin === 'aweme') g.audio = null;
      g.title = bestTitleOf(g) || getHost(currentTabUrl) || '媒体节目';
      return g;
    });
    // 图集卡片：按捕获顺序（≈ 页面加载顺序）保留笔记里的图片次序，并去掉
    // 同一张图的多个尺寸变体。
    var galleryList = Object.keys(galleryMap).map(function (k) {
      var seen = {};
      var imgs = [];
      galleryMap[k]
        .slice()
        .sort(function (a, b) { return (a.timestamp || 0) - (b.timestamp || 0); })
        .forEach(function (im) {
          var key = imageKey(im.url);
          if (seen[key]) return;
          seen[key] = true;
          imgs.push(im);
        });
      var rawTitle = (imgs[0] && imgs[0].pageTitle) || getHost(currentTabUrl) || '图集';
      return {
        galleryId: k,
        images: imgs,
        url: imgs[0] && imgs[0].url,
        title: rawTitle + '（图集 · ' + imgs.length + ' 张）',
        rawTitle: rawTitle,
        timestamp: (imgs[0] && imgs[0].timestamp) || 0,
        items: imgs
      };
    });

    list = streamGroups.concat(list, galleryList);
    // 音视频分成两条流的，把当前视频那唯一的一对配起来（见 pairSplitTracks）
    pairSplitTracks(list, pageAudio);
    // 先标出"谁在播"，keepOnlyMainProgram 要靠它挑主角 —— 顺序反了的话
    // 每张卡片的 playing 都还是 undefined，这一路判据就等于没有。
    list.forEach(function (g) { g.playing = isPlaying(g.items); });
    keepOnlyMainProgram(list);
    // 抖音精选页（/jingxuan 网格）等场景：当前视频已经认出来了（内容脚本报的
    // awemeId），但页面还没抓到它的媒体（或 feed 没覆盖到）。仍然给一张
    // 「当前视频」卡片 —— 点下载走详情接口（按 awemeId 现取标题和可用地址）。
    if (isDouyinPageUrl(currentTabUrl) && pageContext.awemeId) {
      var wantId = String(pageContext.awemeId);
      // 只有一条节目卡片都没有时才补这张合成卡片（已有卡片时沿用原卡片，
      // 点它的下载动作同样会被路由到详情接口）
      if (!list.length) {
        list.unshift({
          id: 'dy:' + wantId,
          synthetic: true,
          items: [],
          videos: [],
          audios: [],
          video: null,
          audio: null,
          rawTitle: '当前视频',
          title: '当前视频',
          timestamp: Date.now()
        });
      }
    }
    disambiguateTitles(list);
    list.sort(function (a, b) {
      if (!!a.pickWhy !== !!b.pickWhy) return a.pickWhy ? -1 : 1;   // 认出来的那条排最前
      if (a.playing !== b.playing) return a.playing ? -1 : 1;
      return lastSeenOf(b) - lastSeenOf(a);
    });
    // total = **收窄之后**的条数，状态栏报这个（见 runScan）。
    return { groups: list, standalone: solo, rawItems: rawItems, total: items.length };
  }

  // ================= 哪一条才是"这个页面在放的" =================
  //
  // 判据是**请求活动**，不是体积。
  //
  // 体积永远排在最后一位，这是踩过的坑：先刷到一个长视频（字节数大），再切到下一个
  // 短视频 —— 长视频的请求早就停了，但它字节数大，于是永远被选中，下载下来的始终是
  // 上一个视频。体积是 URL 的静态属性，它**永远不会**反映"现在在看哪个"。
  // 背景脚本给每条 URL 记了请求时刻（见 background.js 的 noteHit），这里读它。

  // 最近 10 秒内的请求次数。正在播的视频会一直拉后续字节。
  var ACTIVE_MS = 10000;
  // 最后一次请求过去多久之后，就再也不拿它当"最近加载过"了。
  var STALE_MS = 5 * 60 * 1000;

  function mainItemOf(g) { return g.video || (g.items && g.items[0]) || null; }

  // 这条 URL 最后一次被请求是什么时候。没有网络记录（纯 DOM 发现的）就退回 timestamp。
  function lastSeenOf(g) {
    var it = mainItemOf(g);
    if (!it) return 0;
    var hits = it.hits || [];
    return hits.length ? hits[hits.length - 1] : (it.lastSeen || it.timestamp || 0);
  }

  // 同一条判据，作用在裸 item 上（groupItems 要按"当前页面"筛资源时会用到）。
  function itemLastSeen(it) {
    var hits = (it && it.hits) || [];
    return hits.length ? hits[hits.length - 1] : ((it && (it.lastSeen || it.timestamp)) || 0);
  }

  function onCurrentPage(it) {
    // 抖音推荐流有 aweme 锚点：归属靠 aweme（token 反查 / 时间兜底），**不靠时间窗**。
    // 它跟 B站 不一样 —— 抖音会把下一条的媒体**提前下好**（用户切过去时一个请求都不发），
    // 所以"切换之后才请求的才属于当前"这个判据在这里是反的：真按它筛，切过去瞬间
    // 一条都不剩，面板直接空掉。
    if (pageContext.awemeId) return true;
    if (!pageContext.since) return true;   // 内容脚本没报上下文时就不设限
    return itemLastSeen(it) >= pageContext.since - NOTE_GRACE_MS;
  }


  // 这条有多"热"。recent 是最近 ACTIVE_MS 内的请求次数，age 是距最后一次请求多久。
  function heat(g) {
    var it = mainItemOf(g);
    var now = Date.now();
    var hits = (it && it.hits) || [];
    var recent = 0;
    for (var i = 0; i < hits.length; i++) if (now - hits[i] <= ACTIVE_MS) recent++;
    var last = lastSeenOf(g);
    return { recent: recent, age: last ? now - last : Infinity };
  }

  function sizeOf(g) { return (g.video && g.video.size) || 0; }

  // 「谁更像当前这条」。三级判据，体积垫底。
  function betterMain(a, b) {
    if (!!a.playing !== !!b.playing) return !!a.playing;   // 内容脚本从 <video> 上直接读到的
    var ha = heat(a), hb = heat(b);

    // 第一判据是"**最后一次**请求谁更晚"，不是"最近 10 秒谁拉得多"。
    // 切视频的那一刻，旧的那条刚刚停、新的那条刚开始，两边在 10 秒窗口里都还有
    // 请求，而且旧的那个往往更多（它一直在稳定地拉）—— 比次数正好比反。
    // 只有"谁的最后一次更晚"在这个瞬间是准的。
    if (ha.age !== hb.age) return ha.age < hb.age;

    // 同一瞬间被拉下来的（同一部片子的几条档位），用次数分：真正在放的那条会一直
    // 拉下去，探一下就丢开的不会。
    if (ha.recent !== hb.recent) return ha.recent > hb.recent;

    // 到这一步说明两条一样新、一样勤 —— 只有这时才轮到体积说话。
    return sizeOf(a) > sizeOf(b);
  }

  function pickBest(set) {
    var best = set[0];
    set.forEach(function (g) { if (betterMain(g, best)) best = g; });
    return best;
  }

  // 认不出来就返回 null —— **宁可不折叠，也不猜**。节目区留一张卡是为了好用，
  // 不是为了在信息不足时替用户拿主意；猜错的代价是下载到另一个视频。
  function pickCurrent(muxed) {
    var set;

    // 1. 内容脚本从 <video>.currentSrc 上直接读出来的 —— 这是观测，不是推断
    set = muxed.filter(function (g) { return g.playing; });
    if (set.length) return { g: pickBest(set), why: 'playing' };

    // 2. 属于当前这篇笔记的（切到这篇之后才被请求过的）
    //    抖音不适用：它预加载下一条，媒体在切过去之前就下好了 —— 按这个判据筛反而
    //    会把当前这条自己的资源全排除掉。有 aweme 锚点时归属已经由 groupItems 做过。
    if (pageContext.since && !pageContext.awemeId) {
      var cut = pageContext.since - NOTE_GRACE_MS;
      set = muxed.filter(function (g) { return lastSeenOf(g) >= cut; });
      if (set.length) return { g: pickBest(set), why: 'note' };
    }

    // 3. 现在还在拉字节的
    set = muxed.filter(function (g) { return heat(g).recent > 0; });
    if (set.length) return { g: pickBest(set), why: 'active' };

    // 4. 最近拉过、还没凉透的 —— 取最新的那条
    var now = Date.now();
    set = muxed.filter(function (g) {
      var last = lastSeenOf(g);
      return last && now - last <= STALE_MS;
    });
    if (set.length) {
      var newest = set[0];
      set.forEach(function (g) { if (lastSeenOf(g) > lastSeenOf(newest)) newest = g; });
      return { g: newest, why: 'recent' };
    }

    return null;   // 全都很久没动静了 —— 无从判断
  }

  // 分离轨配对：抖音对长视频会把画面和声音拆成两条流，两条各自成了 groupId、各自
  // 一张卡片 —— 节目卡只拿到画面那条，下下来是部没声音的片子。
  //
  // 只在"当前页面上恰好一条纯视频、恰好一条纯音频"时配。这个范围是刻意的：
  //   - "当前页面"用的是和 pickCurrent 同一个判据，不是新拍的时间窗；
  //   - 恰好各一条时，没有第二种读法，配对不是猜。
  // 两条流本来就在同一个 groupId 下的话（路径相同），上面的 map 已经把它们配上了，
  // 这里什么都不用做。
  function pairSplitTracks(list, pageAudio) {
    if (pageAudio.length !== 1) return;
    var orphan = list.filter(function (g) {
      return g.video && !g.video.muxed && !g.audio && !g.galleryId && !g.hls && !g.dash;
    });
    if (orphan.length !== 1) return;
    var g = orphan[0];

    g.audio = pageAudio[0];
    g.audios = [pageAudio[0]];
    if (g.items.indexOf(pageAudio[0]) === -1) g.items.push(pageAudio[0]);

    // 音频那条自己那张卡是空的（只有音频、没有画面），收掉
    for (var i = list.length - 1; i >= 0; i--) {
      var g2 = list[i];
      if (g2 === g || g2.video || g2.galleryId || g2.hls || g2.dash) continue;
      if (g2.audio === pageAudio[0]) list.splice(i, 1);
    }
  }

  // 一个页面只留一张"完整视频"卡片。
  //
  // 抖音这种音视频压在同一条流里的视频，一个页面会抓到好几条 URL —— 同一部片子的
  // 不同档 / 不同签名，每条路径各不相同，于是各自成了一个 groupId、各自一张卡片。
  // 实测一屏抓到 4~7 张，标题还都一样。用户要的是"这个页面的那一个完整视频"，所以：
  //
  //   节目区只留认出来的那一条，其余的下放到「其他媒体资源」—— 它们本来就已经在
  //   那个列表里了（rawItems 收的是全量），这里只是不再给它们单独开卡片。
  //
  // 只动 muxed（自带音轨、无需配对的）那种卡片。B站的 DASH 是视频轨 + 音频轨配对成
  // 一张卡，本来就一个节目一张，不能碰。
  function isMuxedGroup(g) {
    return !!(g.video && g.video.muxed && !g.audio && !g.galleryId && !g.hls && !g.dash);
  }

  function keepOnlyMainProgram(list) {
    var muxed = list.filter(isMuxedGroup);
    if (!muxed.length) return;
    var picked = pickCurrent(muxed);
    if (!picked) return;            // 认不出来 —— 一张都不动，让用户自己挑
    picked.g.pickWhy = picked.why;  // 卡片上标出"凭什么是它"
    if (muxed.length < 2) return;
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] !== picked.g && isMuxedGroup(list[i])) list.splice(i, 1);
    }
  }

  // 一组里可能混着不同时刻入库的条目：网络抓到的标题是"抓取那一刻"的，feed 给的
  // 是 desc。取 items[0] 等于取最早那条 —— 常常是上一个视频的名字。
  // 规则：可信度高的优先；同档取**最新**的那条（当前视频的条目总是最新入库的）。
  function bestTitleOf(g) {
    // feed 给的条目（origin: 'aweme'）最权威：desc 和这条 URL 出自同一个 aweme
    // 对象，不可能张冠李戴。有就直接用它。
    var hit = (g.items || []).filter(function (it) {
      return it && it.origin === 'aweme' && it.pageTitle;
    })[0];
    if (hit) return hit.pageTitle;
    var best = '', bestRank = -1, bestAt = -1;
    (g.items || []).forEach(function (it) {
      if (!it || !it.pageTitle) return;
      var r = (window.PageTitle && window.PageTitle.rank) ? window.PageTitle.rank(it.pageTitle) : 2;
      var at = it.timestamp || 0;
      if (r > bestRank || (r === bestRank && at > bestAt)) {
        best = it.pageTitle;
        bestRank = r;
        bestAt = at;
      }
    });
    return best;
  }

  // 几条卡片同名时，用户根本分不清哪个是哪个 —— 实测抖音同一篇笔记下抓到 4 条，
  // 标题一模一样，光看列表没法选。这里给重名的补一截 URL 尾巴区分开。
  // 只补重名的，不重名的保持干净。
  function disambiguateTitles(list) {
    var seen = {};
    list.forEach(function (g) { seen[g.title] = (seen[g.title] || 0) + 1; });
    list.forEach(function (g) {
      if (seen[g.title] < 2) return;
      var tag = shortId(g);
      if (tag) g.title = g.title + ' · ' + tag;
    });
  }

  // URL 里最能区分的一条短标识。抖音的视频地址没有扩展名，能认的只有路径段，
  // 所以取最后一段 —— 同一篇笔记的几条流，差别正好落在这一段上。
  function shortId(g) {
    var u = g.url || (g.items[0] && g.items[0].url) || (g.video && g.video.url) || '';
    try {
      var segs = new URL(u).pathname.split('/').filter(Boolean);
      var last = segs[segs.length - 1] || '';
      return last.length > 12 ? last.slice(0, 12) : last;
    } catch (e) { return ''; }
  }

  // ================= Rendering =================
  // 重绘的触发条件。除了 URL 集合本身，还要带上"选中的是哪条"：换视频时 URL 集合
  // 往往没变（两条都早就被预加载过了），但主角必须跟着换，否则面板会一直指着上一个。
  function signatureOf(items, groups) {
    var sig = items.map(function (i) {
      return i.url + i.kind + (i.quality || '') + (i.size || 0);
    }).join('|');
    var top = groups && groups[0];
    // **不能用 top.url**：普通视频组没有 url 字段（它只有 video/audio/items），
    // 取出来是 undefined —— 于是两组算出来的签名一模一样，选中项换了也判成"没变"，
    // 轮询就永远不重画。表现正是"视频卡片出现过一次就不再刷新"。
    // items[0].url 每组都有。
    var topKey = top && top.items && top.items[0] ? (top.items[0].url || '') : '';
    return sig + '||' + (top ? (top.pickWhy || '') + ':' + topKey : '');
  }

  function render() {
    lastSignature = signatureOf(allItems, groups);
    renderPrograms();
    renderRawList();
  }

  function renderPrograms() {
    if (groups.length === 0) {
      programSection.classList.add('hidden');
      return;
    }
    programSection.classList.remove('hidden');
    programCount.textContent = '（' + groups.length + '）';
    var html = '';
    groups.forEach(function (g, idx) { html += cardHtml(g, idx); });
    // 认不出当前这条时 deliberately 不折叠 —— 但得说清楚为什么，否则用户看到
    // 好几张卡片会以为又坏回去了。
    var muxed = groups.filter(isMuxedGroup);
    if (muxed.length > 1) {
      html += '<div class="program-hint">这 ' + muxed.length +
        ' 条视频都没有近期请求记录，看不出当前在放哪一个，所以没有替你选 —— 逐条点「下载」自己挑。</div>';
    }
    programList.innerHTML = html;
    applyCardStates();
  }

  // 给已下载 / 待另存的节目卡片打补丁：金边 + 状态角标 +「另存」按钮。
  // 不重画整张卡片（重画会打断进行中的任务进度条）。
  function applyCardStates() {
    if (!programList || !programList.querySelectorAll) return;
    var cards = programList.querySelectorAll('.program-card');
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var idx = parseInt(card.getAttribute('data-gidx'), 10);
      var g = groups[idx];
      if (!g) continue;
      var st = cardStates[cardKey(g)];
      var oldBadge = card.querySelector('.badge-state');
      if (oldBadge && oldBadge.parentNode) oldBadge.parentNode.removeChild(oldBadge);
      var oldBtn = card.querySelector('button[data-act="resave"]');
      if (oldBtn && oldBtn.parentNode) oldBtn.parentNode.removeChild(oldBtn);
      if (!st) {
        if (card.classList) card.classList.remove('is-downloaded');
        continue;
      }
      if (card.classList) card.classList.add('is-downloaded');
      var badges = card.querySelector('.program-badges');
      if (badges) {
        var b = document.createElement('span');
        b.className = 'badge badge-state ' + (st.status === 'unsaved' ? 'badge-unsaved' : 'badge-done');
        b.textContent = st.status === 'unsaved' ? '已下载 · 待另存' : '已下载';
        badges.appendChild(b);
      }
      if (st.status === 'unsaved') {
        var actions = card.querySelector('.program-actions');
        if (actions) {
          var btn = document.createElement('button');
          btn.className = 'btn btn-gold btn-sm';
          btn.setAttribute('data-act', 'resave');
          btn.textContent = '另存';
          btn.title = '上次保存位置选择被取消了，下载内容还在 —— 点这里重新选位置保存（不用重新下载）';
          actions.insertBefore(btn, actions.firstChild);
        }
      }
    }
  }

  // 卡片上标出"凭什么是它" —— 判据摊开给用户看，比一个没有来由的选中可信。
  var WHY_LABEL = {
    playing: '正在播放',
    note: '当前页面',
    active: '正在加载',
    recent: '最近加载'
  };

  function cardOpen(g, idx) {
    var why = g.pickWhy ? WHY_LABEL[g.pickWhy] : '';
    return '<div class="program-card' + (g.playing || g.pickWhy ? ' is-playing' : '') +
      '" data-gidx="' + idx + '">' +
      (why ? '<span class="badge badge-playing">' + why + '</span>' : '');
  }

  // 节目卡片的稳定身份：后台按这个记录「已下载 / 待另存」状态
  function cardKey(g) {
    if (!g) return '';
    if (g.hls || g.dash) return 'url:' + (g.url || '');
    if (g.galleryId) return 'gallery:' + g.galleryId;
    if (g.video) return 'v:' + (g.video.url || '') + '|a:' + (g.audio ? g.audio.url : '');
    return 'title:' + (g.title || '');
  }

  function cardHtml(g, idx) {
    var html = '';
    if (g.hls || g.dash) {
      html += cardOpen(g, idx) +
        '<div class="program-title" title="' + escAttr(g.url) + '">' + escHtml(g.title) + '</div>' +
        '<div class="program-badges">' +
          (g.hls ? '<span class="badge badge-hls">HLS · m3u8 分片流</span>' : '<span class="badge badge-dash">DASH · mpd 清单</span>') +
        '</div>' +
        '<div class="program-actions">' +
          (g.hls
            ? '<button class="btn btn-accent btn-sm" data-act="hls">下载完整视频（自动下载并合并全部分片）</button>'
            : '<button class="btn btn-outline btn-sm" data-act="dash-copy">复制清单链接（暂不支持 DASH 合并）</button>') +
        '</div>' +
        '<div class="job-progress hidden"><div class="progress-bar"><div class="progress-fill"></div></div><span class="job-progress-text"></span></div>' +
      '</div>';
      return html;
    }
    // 图集：抖音图文笔记，图片聚成一张卡片
    if (g.galleryId) {
      var totalBytes = 0;
      g.images.forEach(function (im) { totalBytes += im.size || 0; });
      html += cardOpen(g, idx) +
        '<div class="program-title" title="' + escAttr(g.url) + '">' + escHtml(g.title) + '</div>' +
        '<div class="program-badges">' +
          '<span class="badge badge-image">图片 · ' + g.images.length + ' 张</span>' +
          (totalBytes ? '<span class="badge badge-image">' + escHtml(formatSize(totalBytes)) + '</span>' : '') +
        '</div>' +
        '<div class="program-actions">' +
          '<button class="btn btn-accent btn-sm" data-act="gallery">下载全部图片（打包 zip）</button>' +
          '<button class="btn btn-outline btn-sm" data-act="gallery-copy">复制全部链接</button>' +
        '</div>' +
        '<div class="job-progress hidden"><div class="progress-bar"><div class="progress-fill"></div></div><span class="job-progress-text"></span></div>' +
      '</div>';
      return html;
    }
    // 抖音当前视频（精选页 / 还没抓到媒体）：只给一个「下载完整视频」，
    // 点它按 awemeId 现取详情接口（标题与可用地址同源）。
    if (g.synthetic) {
      html += cardOpen(g, idx) +
        '<div class="program-title">' + escHtml(g.title) + '</div>' +
        '<div class="program-badges"><span class="badge badge-video">抖音 · 按视频 id 获取</span></div>' +
        '<div class="program-actions">' +
          '<button class="btn btn-accent btn-sm" data-act="muxed">下载完整视频</button>' +
        '</div>' +
        '<div class="job-progress hidden"><div class="progress-bar"><div class="progress-fill"></div></div><span class="job-progress-text"></span></div>' +
      '</div>';
      return html;
    }
    // 抖音短视频把音视频压在同一条流里，没有第二条流可以配 —— 三个按钮的
    // B站 式卡片在这里没有意义，只给一个「下载完整视频」。
    if (g.video && g.video.muxed && !g.audio) {
      html += cardOpen(g, idx) +
        '<div class="program-title" title="' + escAttr(g.title) + '">' + escHtml(g.title) + '</div>' +
        '<div class="program-badges">' +
          '<span class="badge badge-video">视频 + 音频（已混流）</span>' +
          (g.video.size ? '<span class="badge badge-video">' + escHtml(formatSize(g.video.size)) + '</span>' : '') +
        '</div>' +
        '<div class="program-actions">' +
          '<button class="btn btn-accent btn-sm" data-act="muxed">下载完整视频</button>' +
          '<button class="btn btn-outline btn-sm" data-act="copy-url">复制链接</button>' +
        '</div>' +
        '<div class="job-progress hidden"><div class="progress-bar"><div class="progress-fill"></div></div><span class="job-progress-text"></span></div>' +
      '</div>';
      return html;
    }
    var vQ = streamBadgeText(g.video, '视频流');
    var aQ = streamBadgeText(g.audio, '音频流');
    html += cardOpen(g, idx) +
      '<div class="program-title" title="' + escAttr(g.title) + '">' + escHtml(g.title) + '</div>' +
      '<div class="program-badges">' +
        (g.video
          ? '<span class="badge badge-video">视频' + (vQ ? ' · ' + escHtml(vQ) : '') + '</span>'
          : '<span class="badge badge-missing">未捕获视频流</span>') +
        (g.audio
          ? '<span class="badge badge-audio">音频' + (aQ ? ' · ' + escHtml(aQ) : '') + '</span>'
          : '<span class="badge badge-missing">未捕获音频流</span>') +
      '</div>' +
      '<div class="program-actions">' +
        '<button class="btn btn-accent btn-sm" data-act="merge" ' + (!g.video || !g.audio ? 'disabled title="需要同时捕获到视频流和音频流才能合并"' : '') + '>完整视频</button>' +
        '<button class="btn btn-outline btn-sm" data-act="video" ' + (!g.video ? 'disabled' : '') + '>仅视频</button>' +
        '<button class="btn btn-outline btn-sm" data-act="audio" ' + (!g.audio ? 'disabled' : '') + '>仅音频</button>' +
      '</div>' +
      '<div class="job-progress hidden"><div class="progress-bar"><div class="progress-fill"></div></div><span class="job-progress-text"></span></div>' +
    '</div>';
      return html;
  }

  function renderRawList() {
    // The raw list shows every captured stream except HLS/DASH playlists (which
    // get their own program cards) and .ts segments already covered by a playlist.
    // Alternative qualities of paired programs (Dolby / Hi-Res / lower res) stay.
    var filtered = filterItems(rawList);
    rawCount.textContent = '（' + rawList.length + '）';
    countLabel.textContent = '显示 ' + filtered.length + '/' + rawList.length;

    if (rawList.length === 0) {
      mediaList.innerHTML = '';
      mediaList.appendChild(emptyHint);
      emptyHint.textContent = allItems.length === 0
        ? '未捕获到媒体资源。请先在页面中播放，再点「重新扫描」。'
        : '本页媒体均为 HLS/DASH 分片，已在上方「视频节目」中合并为完整视频卡片。';
      return;
    }
    if (filtered.length === 0) {
      mediaList.innerHTML = '<div class="empty-state">没有符合筛选条件的资源</div>';
      return;
    }

    var html = '';
    filtered.forEach(function (item, i) {
      var label = typeLabel(item.kind);
      var cls = typeClass(item.kind);
      var meta = [];
      if (item.quality && !item.code) meta.push(item.quality);
      if (item.contentType) meta.push(item.contentType.split(';')[0]);
      var sizeTxt = sizeLabel(item);
      if (sizeTxt) meta.push(sizeTxt);
      if (item.live) meta.push('直播流 · 无终点');
      if (item.origin) meta.push(originLabel(item.origin));
      var isTs = item.container === 'ts' || /\.ts(?:\?|$)/i.test(item.url);
      var dlLabel = isTs ? '转MP4' : '下载';
      var dlTitle = isTs ? '下载 TS 分片并转封装为 MP4' : '';
      html += '<div class="media-item ' + cls + '-border" data-idx="' + i + '">' +
        '<div class="media-type-badge ' + cls + '">' + label + '</div>' +
        '<div class="media-info">' +
          '<div class="media-name" title="' + escAttr(item.url) + '">' + escHtml(rawDisplayName(item)) + '</div>' +
          '<div class="media-meta">' + escHtml(meta.join(' | ')) + '</div>' +
        '</div>' +
        '<div class="media-actions">' +
          '<button class="btn btn-primary btn-sm" data-dl="' + i + '" title="' + dlTitle + '">' + dlLabel + '</button>' +
          '<button class="btn btn-outline btn-sm" data-cp="' + i + '">复制</button>' +
        '</div>' +
      '</div>';
    });
    mediaList.innerHTML = html;
  }

  // Bilibili / Douyin DASH pulls one file down as dozens of `Range` requests.
  // Showing the content-length of whichever fragment we caught is what made the
  // card read "66.8KB" for a 178MB stream — surface the real total instead.
  function sizeLabel(item) {
    var total = item.size || 0;
    var got = item.capturedBytes || 0;
    if (item.segmented) {
      var parts = [total ? '完整 ' + formatSize(total) : '完整大小未知'];
      if (got) parts.push('已嗅探 ' + formatSize(got) + (item.segmentCount ? ' / ' + item.segmentCount + ' 片' : ''));
      return '206 分片流 · ' + parts.join(' · ');
    }
    if (total) return formatSize(total);
    if (got) return '已嗅探 ' + formatSize(got);
    return '';
  }

  // Short badge text for a program card stream ("1080P · 178.3MB").
  function streamBadgeText(it, fallback) {
    if (!it) return '';
    var text = it.quality || fallback;
    if (it.size) text += ' · ' + formatSize(it.size);
    else if (it.segmented) text += ' · 分片';
    return text;
  }

  function rawDisplayName(item) {
    if (item.quality) return (item.kind === 'audio' ? '音频流' : '视频流') + ' · ' + item.quality;
    var name = urlFilename(item.url);
    if (name && name !== 'unnamed') {
      if (item.title) return item.title.substring(0, 40) + ' — ' + name;
      return name;
    }
    // 抖音 CDN 路径以 "/" 结尾，没有文件名可显示 —— 用站点标签代替更可读。
    // 音频和视频**必须分开叫**：同一个「抖音视频」标签底下混着一条只有声音的文件，
    // 用户是看不出来的（实测就下成了不带声音的片子）。
    if (item.site === 'douyin') {
      var kindName = item.kind === 'image' ? '图片'
        : item.kind === 'stream' ? '直播流'
        : item.kind === 'audio' ? '音频'
        : item.muxed ? '视频（含音频）' : '视频轨';
      var label = '抖音' + kindName;
      var sub = (item.title || item.pageTitle || '').substring(0, 30);
      return sub ? label + ' · ' + sub : label;
    }
    return item.title || item.url.substring(0, 80);
  }

  function filterItems(items) {
    var kw = filterInput.value.toLowerCase().trim();
    var type = typeFilter.value;
    return items.filter(function (it) {
      if (type === 'stream') return false; // playlists are shown as program cards
      if (type !== 'all' && it.kind !== type) return false;
      if (kw) {
        return it.url.toLowerCase().indexOf(kw) !== -1 ||
               (it.pageTitle || '').toLowerCase().indexOf(kw) !== -1 ||
               (it.quality || '').toLowerCase().indexOf(kw) !== -1;
      }
      return true;
    });
  }

  // ================= Downloads / jobs =================
  programList.addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn || btn.disabled) return;
    var card = e.target.closest('.program-card');
    var gidx = parseInt(card.getAttribute('data-gidx'), 10);
    var g = groups[gidx];
    if (!g) return;
    var act = btn.getAttribute('data-act');

    // 抖音：卡片上的「下载完整视频 / 完整视频 / 仅视频 / 仅音频」全部走详情接口
    // （按这张卡片自己的 awemeId 现取权威地址）。旧路径要么把 feed 的 play_addr
    // 直接交给下载（403 → 标题.txt），要么把两条不同视频的轨配在一起（当前视频的
    // 音频 + 下一条的视频）。详情接口返回的标题和地址出自同一个 aweme，不可能混。
    var gidDy = String(g.id || '');
    var cardIdDy = /^dy:(\d{15,25})$/.test(gidDy) ? gidDy.replace('dy:', '') : '';
    var dyId = cardIdDy || pageContext.awemeId;
    if (isDouyinPageUrl(currentTabUrl) && dyId &&
        (act === 'muxed' || act === 'merge' || act === 'video' || act === 'audio')) {
      startJob('dy-' + Date.now(), {
        mode: 'dyDetail',
        awemeId: dyId,
        base: fileBase(g.rawTitle || g.title),
        title: g.rawTitle || g.title
      }, card);
      return;
    }

    // 「另存」：上次保存位置被取消，内容还在（队列任务的 OPFS / 页面任务的内存），
    // 重新走一次保存，不用重新下载
    if (act === 'resave') {
      var rkey = cardKey(g);
      var rst = cardStates[rkey];
      if (!rst || rst.status !== 'unsaved') { showStatus('warn', '这条没有可另存的内容'); return; }
      if (rst.source === 'queue' && rst.taskId) {
        chrome.runtime.sendMessage({ action: 'queueResave', id: rst.taskId }, function (resp) {
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            showStatus('error', (resp && resp.error) || '重新保存失败');
          } else {
            showStatus('ok', '正在重新保存（不用重新下载）…');
          }
        });
      } else {
        chrome.tabs.sendMessage(currentTabId, { action: 'resaveKept', key: rkey }, function (resp) {
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            showStatus('error', (resp && resp.error) || '下载内容已失效，请重新下载');
          } else {
            showStatus('ok', '正在重新保存（不用重新下载）…');
          }
        });
      }
      return;
    }

    // 复制链接对所有卡片都有意义 —— 分不清几条流哪个是哪个时，一看 URL 就明白
    if (act === 'copy-url') {
      copyText(g.url || (g.items[0] && g.items[0].url) || (g.video && g.video.url) || '');
      showStatus('ok', '链接已复制');
      return;
    }

    if (g.galleryId) {
      if (act === 'gallery-copy') {
        copyText(g.images.map(function (im) { return im.url; }).join('\n'));
        showStatus('ok', '已复制 ' + g.images.length + ' 条图片链接');
        return;
      }
      if (act === 'gallery') {
        startJob('gallery-' + Date.now(), {
          mode: 'gallery',
          files: g.images.map(function (im) { return { url: im.url, size: im.size || 0 }; }),
          base: fileBase(g.rawTitle) + '_图集'
        }, card);
        return;
      }
      return;
    }
    // 抖音混流短视频：按当前视频 id 现取详情接口的权威地址再下载
    // （feed 列表里的 play_addr 直接 GET 会 403；详情接口的标题和地址同源）。
    if (act === 'muxed') {
      // 目标视频 id 绑定到**这张卡片自己的分组**（dy:<awemeId>，来自 feed 同一条
      // 记录的 desc/地址/id），不再用全局的"当前锚点" —— 快速滑动时锚点可能已经
      // 指到下一条，详情接口就会取到下一条的数据（阿抖也是按每个视频容器自己的
      // id 绑定的，不靠全局当前视频）。
      var gidMux = String(g.id || '');
      var idFromCard = /^dy:(\d{15,25})$/.test(gidMux) ? gidMux.replace('dy:', '') : '';
      var targetId = idFromCard || pageContext.awemeId;
      if (isDouyinCdn(g.video.url) && targetId) {
        startJob('muxed-' + Date.now(), {
          mode: 'dyDetail',
          awemeId: targetId,
          base: fileBase(g.rawTitle || g.title),
          title: g.rawTitle || g.title
        }, card);
        return;
      }
      startJob('muxed-' + Date.now(), {
        mode: 'raw',
        url: g.video.url,
        filename: fileBase(g.rawTitle) + '.mp4',
        expectedSize: g.video.size || 0
      }, card);
      return;
    }

    if (g.hls && act === 'hls') {
      var hJobId = 'hls-' + Date.now();
      startJob(hJobId, { mode: 'hls', url: g.url, base: fileBase(g.rawTitle) + '_HLS完整视频' }, card);
      return;
    }
    if (g.dash && act === 'dash-copy') {
      copyText(g.url);
      showStatus('ok', 'DASH 清单链接已复制');
      return;
    }
    if (g.hls || g.dash) return;
    var base = fileBase(g.title);
    var payload, mode;
    if (act === 'merge') {
      mode = 'merge';
      payload = {
        mode: 'merge',
        videoUrl: g.video.url,
        audioUrl: g.audio.url,
        videoSize: g.video.size || 0,
        audioSize: g.audio.size || 0,
        base: base
      };
    } else if (act === 'video') {
      mode = 'video';
      payload = {
        mode: 'video',
        url: g.video.url,
        expectedSize: g.video.size || 0,
        base: base + '_' + (g.video.quality || '视频') + '_仅视频'
      };
    } else {
      mode = 'audio';
      payload = {
        mode: 'audio',
        url: g.audio.url,
        expectedSize: g.audio.size || 0,
        base: base + '_' + (g.audio.quality || '音频') + '_仅音频'
      };
    }
    var jobId = 'job-' + gidx + '-' + act + '-' + Date.now();
    startJob(jobId, payload, card);
  });

  mediaList.addEventListener('click', function (e) {
    var dlBtn = e.target.closest('button[data-dl]');
    var cpBtn = e.target.closest('button[data-cp]');
    var list = filterItems(rawList);
    if (dlBtn) {
      var item = list[parseInt(dlBtn.getAttribute('data-dl'), 10)];
      downloadRaw(item);
    } else if (cpBtn) {
      var it = list[parseInt(cpBtn.getAttribute('data-cp'), 10)];
      copyText(it.url);
      showStatus('ok', '链接已复制');
    }
  });

  function fileBase(title) {
    var t = (title || getHost(currentTabUrl) || 'media')
      .replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim()
      .substring(0, 60);
    return t || 'media';
  }

  function rawFilename(item) {
    var base = fileBase((item.pageTitle || '') + ' ' + (item.quality || ''));
    var name = urlFilename(item.url);
    if (item.quality) {
      var ext = (item.container && item.container !== 'mp4' && item.kind === 'audio') ? item.container : 'm4s';
      if (item.container === 'mp4') ext = item.kind === 'audio' ? 'm4a' : 'mp4';
      return base + '_' + (item.kind === 'audio' ? '音频' : '视频') + '_' + item.quality + '.' + ext;
    }
    return base + '_' + name;
  }

  function downloadRaw(item) {
    if (!item) return;
    // 直播拉流没有终点，普通下载必然在 30 秒看门狗处超时 —— 提前拒绝，
    // 而不是让用户等半分钟看一个失败。
    if (item.live) {
      showStatus('warn', '这是直播拉流（' + String(item.container || 'flv').toUpperCase() + '），没有终点，暂不支持录制');
      return;
    }
    // HLS playlist → segment download + merge job
    if (item.container === 'hls' || /\.m3u8(?:\?|$)/i.test(item.url)) {
      if (!contentReady) { showStatus('error', '页面脚本未就绪，请刷新页面后重试'); return; }
      var hId = 'hls-' + Date.now();
      startJob(hId, { mode: 'hls', url: item.url, base: fileBase(item.pageTitle) + '_HLS完整视频' }, null);
      return;
    }
    // DASH playlist is not supported for merging
    if (item.kind === 'stream' || item.container === 'dash') {
      showStatus('warn', 'DASH 播放清单（mpd）暂不支持自动合并，已为你保留复制链接方式');
      return;
    }
    var isTs = item.container === 'ts' || /\.ts(?:\?|$)/i.test(item.url);
    if (isTs) {
      if (!contentReady) {
        directDownload(item.url, rawFilename(item));
        return;
      }
      var tId = 'ts-' + Date.now();
      startJob(tId, { mode: 'ts', url: item.url, base: fileBase(item.pageTitle) + '_TS视频' }, null);
      return;
    }
    var filename = rawFilename(item);
    if (!contentReady) {
      directDownload(item.url, filename);
      return;
    }
    // 抖音的条目（feed 的 play_addr、播放器的 DASH 轨）都走详情接口：
    // 用**这个条目自己的** aweme id，现取完整视频（标题与地址同源）。
    if (isDouyinPageUrl(currentTabUrl) && (item.origin === 'aweme' || isDouyinCdn(item.url)) &&
        (item.awemeAtCapture || pageContext.awemeId)) {
      var rawId = /^\d{15,25}$/.test(String(item.awemeAtCapture || ''))
        ? String(item.awemeAtCapture) : pageContext.awemeId;
      startJob('raw-' + Date.now(), {
        mode: 'dyDetail',
        awemeId: rawId,
        base: fileBase(item.pageTitle || ''),
        title: item.pageTitle || ''
      }, null);
      return;
    }
    var jobId = 'raw-' + Date.now();
    startJob(jobId, { mode: 'raw', url: item.url, filename: filename, expectedSize: item.size || 0 }, null);
  }

  // ================= 下载队列 =================
  //
  // 通用站点（HLS / 单个媒体文件）的下载走后台队列：任务在 offscreen 文档里跑，
  // 用户关掉页面也不影响。B站 / 抖音 仍走原来的页面内路径（不动）。
  var queueTasks = [];
  var SPECIAL_HOST = /(?:^|\.)(?:douyinvod\.com|douyinpic\.com|byteimg\.com|bilivideo\.com|hdslb\.com|bilibili\.com|douyin\.com)$/i;

  function queueHost(u) {
    try { return new URL(u).host; } catch (e) { return ''; }
  }

  function isDouyinCdn(url) {
    try { return /(?:^|\.)douyinvod\.com$/i.test(new URL(String(url || '')).hostname); } catch (e) { return false; }
  }

  function isDouyinPageUrl(u) {
    try { return /(?:^|\.)douyin\.com$/i.test(new URL(String(u || '')).hostname); } catch (e) { return false; }
  }

  function shouldQueue(payload) {
    if (!payload || !payload.url) return false;
    if (payload.mode !== 'hls' && payload.mode !== 'raw') return false;
    var h = queueHost(payload.url);
    if (!h) return false;
    if (SPECIAL_HOST.test(h)) return false;   // B站 / 抖音：保持原路径
    return true;
  }

  function enqueueTask(payload) {
    var task = {
      id: 'q-' + Date.now() + '-' + Math.floor(Math.random() * 1e6),
      title: payload.base || payload.filename || '下载任务',
      kind: payload.mode,
      url: payload.url,
      base: payload.base || '',
      filename: payload.filename || '',
      expectedSize: payload.expectedSize || 0,
      cardKey: payload.cardKey || '',
      tabId: currentTabId
    };
    chrome.runtime.sendMessage({ action: 'queueEnqueue', task: task }, function (resp) {
      if (chrome.runtime.lastError || !resp || !resp.ok) {
        showStatus('error', '加入下载队列失败');
      } else {
        showStatus('ok', '已加入下载队列 —— 可以关闭页面，任务在后台继续');
      }
    });
  }

  function renderQueue() {
    var sec = document.getElementById('queue-section');
    var list = document.getElementById('queue-list');
    if (!sec || !list) return;
    if (!queueTasks.length) { sec.classList.add('hidden'); list.innerHTML = ''; return; }
    sec.classList.remove('hidden');
    var running = queueTasks.filter(function (t) { return t.status === 'running'; }).length;
    document.getElementById('queue-count').textContent =
      '（' + queueTasks.length + '）' + (running ? ' 进行中' : '');
    var html = '';
    queueTasks.forEach(function (t, i) {
      var pct = t.percent || 0;
      var loaded = typeof t.loaded === 'number' ? t.loaded : 0;
      var total = typeof t.total === 'number' ? t.total : 0;
      var speed = typeof t.speed === 'number' ? t.speed : 0;
      var active = (t.status === 'running' && !t.resave) || t.status === 'queued';
      var statusText, metrics = '';
      if (t.status === 'running') {
        statusText = (t.cancelling ? '正在取消…' : (t.label || '下载中…'));
        // 下载明细：已下载 / 总大小 · 速率 · 剩余时间（总大小未知时只显示已下载）
        var chips = [];
        if (total > 0) chips.push(formatSize(Math.min(loaded, total)) + ' / ' + formatSize(total));
        else if (loaded > 0) chips.push('已下载 ' + formatSize(loaded));
        metrics = chips.map(function (c) { return '<span class="queue-chip">' + escHtml(c) + '</span>'; }).join('') +
          '<span class="queue-chip chip-speed">↓ ' + formatSpeed(speed) + '</span>' +
          ((total > loaded && speed > 0)
            ? '<span class="queue-chip">剩余 ' + formatEta((total - loaded) / speed) + '</span>' : '');
        if (metrics) metrics = '<div class="queue-metrics">' + metrics + '</div>';
      } else if (t.status === 'queued') {
        statusText = '排队中…';
        if (total > 0) metrics = '<div class="queue-metrics"><span class="queue-chip">' + formatSize(total) + '</span></div>';
      } else if (t.status === 'done') {
        statusText = '完成' + (t.skipped ? '（缺 ' + t.skipped + ' 个分片）' : '') +
          (t.resumed ? '（续传 ' + t.resumed + ' 片）' : '');
        var finalSize = t.fileSize || loaded || total;
        if (finalSize) metrics = '<div class="queue-metrics"><span class="queue-chip">' + formatSize(finalSize) + '</span></div>';
      } else if (t.status === 'cancelled') {
        statusText = '已取消';
        if (loaded > 0) metrics = '<div class="queue-metrics"><span class="queue-chip">已下载 ' + formatSize(loaded) + '</span></div>';
      } else if (t.status === 'unsaved') {
        // 保存位置选择时点了取消：下载内容还在 OPFS，等用户重新保存
        statusText = '已取消保存 · 下载内容已保留，可重新保存';
        var keptSize = t.fileSize || loaded || total;
        if (keptSize) metrics = '<div class="queue-metrics"><span class="queue-chip">已下载 ' + formatSize(keptSize) + '</span></div>';
      } else {
        statusText = '失败：' + (t.error || '未知错误');
        if (loaded > 0) metrics = '<div class="queue-metrics"><span class="queue-chip">已下载 ' + formatSize(loaded) + '</span></div>';
      }
      // 运行中 / 排队中 → 「取消」；待保存 → 「保存」「移除」；其余 → 「移除」
      var actHtml;
      if (active) {
        actHtml = '<button class="queue-act act-cancel" data-act="cancel" data-qid="' + escAttr(t.id) + '"' +
          (t.cancelling ? ' disabled' : '') + '>' + (t.cancelling ? '取消中…' : '取消') + '</button>';
      } else if (t.status === 'unsaved') {
        actHtml = '<button class="queue-act act-save" data-act="resave" data-qid="' + escAttr(t.id) + '">保存</button>' +
          '<button class="queue-act act-remove" data-act="remove" data-qid="' + escAttr(t.id) + '">移除</button>';
      } else if (t.status === 'running') {
        actHtml = '';   // 正在等保存对话框：按钮交给对话框，不在这里取消
      } else {
        actHtml = '<button class="queue-act act-remove" data-act="remove" data-qid="' + escAttr(t.id) + '">移除</button>';
      }
      html += '<div class="queue-item q-' + escAttr(t.status || 'queued') + '" data-qid="' + escAttr(t.id) + '">' +
        '<div class="queue-head">' +
          '<span class="queue-idx">' + (i + 1) + '</span>' +
          '<span class="queue-title" title="' + escAttr(t.title || '') + '">' + escHtml(t.title || '下载任务') + '</span>' +
          '<span class="queue-pct">' + (t.status === 'done' ? '100%' : pct + '%') + '</span>' +
          actHtml +
        '</div>' +
        '<div class="queue-bar"><div class="queue-fill" style="width:' + pct + '%"></div></div>' +
        metrics +
        '<div class="queue-sub">' + escHtml(statusText) + '</div>' +
        '<div class="queue-detail hidden">' +
          '<div>文件：' + escHtml(t.filename || ((t.base || t.title || 'media') + '.mp4')) + '</div>' +
          '<div>来源：' + escHtml(queueHost(t.url || '')) + '</div>' +
          '<div>类型：' + escHtml(t.kind || '') +
            (t.total ? ' · 总大小 ' + formatSize(t.total) : '') +
            (t.fileSize ? ' · 文件 ' + formatSize(t.fileSize) : '') +
            (t.via ? ' · 保存方式 ' + escHtml(t.via) : '') +
            (t.buildMode ? ' · 封装 ' + escHtml(t.buildMode) : '') + '</div>' +
          (t.error ? '<div class="queue-err">' + escHtml(t.error) + '</div>' : '') +
        '</div>' +
      '</div>';
    });
    list.innerHTML = html;
  }

  function bindQueueUi() {
    var list = document.getElementById('queue-list');
    if (list && list.addEventListener) {
      list.addEventListener('click', function (e) {
        // 先看是不是点了「取消 / 移除」按钮 —— 按钮点击不能顺带展开详情
        var btn = e.target && e.target.closest ? e.target.closest('button[data-act]') : null;
        if (btn && list.contains(btn)) {
          var act = btn.getAttribute('data-act');
          var qid = btn.getAttribute('data-qid');
          if (act === 'cancel') chrome.runtime.sendMessage({ action: 'queueCancel', id: qid }, function () {});
          else if (act === 'resave') chrome.runtime.sendMessage({ action: 'queueResave', id: qid }, function () {});
          else if (act === 'remove') chrome.runtime.sendMessage({ action: 'queueRemove', id: qid }, function () {});
          if (e.stopPropagation) e.stopPropagation();
          return;
        }
        var el = e.target;
        while (el && el !== list && !(el.classList && el.classList.contains('queue-item'))) el = el.parentNode;
        if (!el || el === list) return;
        var d = el.querySelector && el.querySelector('.queue-detail');
        if (d && d.classList) d.classList.toggle('hidden');
      });
    }
    var clearBtn = document.getElementById('btn-queue-clear');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        chrome.runtime.sendMessage({ action: 'queueClearDone' }, function () {});
      });
    }
  }

  // ================= 保存文件夹（File System Access） =================
  // Chrome 的「另存为」窗口在保存扩展生成的 blob 文件时，切换盘符 / 展开文件夹会卡死。
  // 参考「阿抖」：在这里选一次文件夹（showDirectoryPicker），句柄存进 IndexedDB；
  // 之后所有下载（队列 / 页面内任务 / 批量）由 offscreen 直接写进这个文件夹，
  // 完全不经过 Chrome 的另存为窗口。不选 / 权限失效时回退默认下载目录。
  function initSaveDirBar() {
    var bar = document.getElementById('save-dir-bar');
    if (!bar) return;
    if (typeof window.showDirectoryPicker !== 'function') return;   // 浏览器不支持则隐藏
    if (typeof McDirStore === 'undefined') return;
    bar.classList.remove('hidden');
    var nameEl = document.getElementById('save-dir-name');
    var pickBtn = document.getElementById('btn-pick-dir');
    var resetBtn = document.getElementById('btn-reset-dir');
    function showDir(dir) {
      if (dir) {
        if (nameEl) nameEl.textContent = dir.name || '已选文件夹';
        if (resetBtn) resetBtn.classList.remove('hidden');
      } else {
        if (nameEl) nameEl.textContent = '默认下载目录';
        if (resetBtn) resetBtn.classList.add('hidden');
      }
    }
    McDirStore.get('saveDir').then(function (dir) {
      showDir(dir);
      // 浏览器重启后权限可能降回 prompt：给个提示让用户重新选一次
      if (dir && typeof dir.queryPermission === 'function') {
        Promise.resolve(dir.queryPermission({ mode: 'readwrite' })).then(function (perm) {
          if (perm !== 'granted') showStatus('warn', '保存文件夹权限已失效，请点「选择文件夹」重新授权（或恢复默认）');
        }).catch(function () {});
      }
    }).catch(function () {});
    if (pickBtn) pickBtn.addEventListener('click', function () {
      if (typeof window.showDirectoryPicker !== 'function') return;
      window.showDirectoryPicker({ mode: 'readwrite', startIn: 'downloads' }).then(function (dir) {
        return McDirStore.set('saveDir', dir).then(function () {
          showDir(dir);
          showStatus('ok', '保存位置已设为「' + (dir.name || '') + '」，下载的文件会直接保存到这里');
        });
      }).catch(function (e) {
        if (e && e.name === 'AbortError') return;
        showStatus('error', '选择文件夹失败：' + ((e && e.message) || e));
      });
    });
    if (resetBtn) resetBtn.addEventListener('click', function () {
      McDirStore.del('saveDir').then(function () {
        showDir(null);
        showStatus('ok', '已恢复为默认下载目录');
      });
    });
  }

  // ================= 抖音批量下载（我喜欢的视频 / 博主所有视频） =================
  // 参考「阿抖」的做法：
  //   - 喜欢页（/user/...?showTab=like）：页面 DOM 滚动抓取全部卡片（阿抖同款选择器）；
  //   - 博主主页（/user/<sec_uid>）：内容脚本在页面 MAIN world 调 /aweme/v1/web/aweme/post/
  //     分页拉全（失败退回 DOM 滚动抓取）；
  //   - 下载逐条复用详情接口链路（dyDetail：标题与可用地址同源），每条一个队列条目
  //     （可单独取消），批量进度显示在面板里，停止按钮可中止整批。
  var batchState = { active: false, collecting: false, batchId: '', kind: '', total: 0, skippedNotes: 0 };

  function douyinUserPageInfo(url) {
    try {
      var u = new URL(url);
      if (!/(?:^|\.)douyin\.com$/i.test(u.hostname)) return null;
      var m = u.pathname.match(/^\/user\/([^/]+)/);
      if (!m) return null;
      var tab = u.searchParams.get('showTab') || '';
      return { secUid: m[1] === 'self' ? '' : m[1], tab: tab };
    } catch (e) { return null; }
  }

  function currentBatchKind() {
    var info = douyinUserPageInfo(currentTabUrl);
    if (!info) return '';
    return (info.tab === 'like' || info.tab === 'liked') ? 'like' : 'post';
  }

  function collectKeyOf(kind, secUid) {
    return (kind === 'post' ? 'post:' : 'like:') + (secUid || 'self');
  }

  function updateBatchPanel() {
    var sec = document.getElementById('batch-section');
    if (!sec) return;
    var info = douyinUserPageInfo(currentTabUrl);
    if (!info) { sec.classList.add('hidden'); return; }
    sec.classList.remove('hidden');
    var isLike = info.tab === 'like' || info.tab === 'liked';
    var likeBtn = document.getElementById('btn-batch-like');
    var authorBtn = document.getElementById('btn-batch-author');
    var desc = document.getElementById('batch-desc');
    if (isLike) {
      if (likeBtn) likeBtn.classList.remove('hidden');
      if (authorBtn) authorBtn.classList.add('hidden');
      if (desc) desc.textContent = '当前是「喜欢」列表页：一键收集并下载全部喜欢的视频（页面会自动滚动加载）。默认跳过图文笔记，勾选「包含图文」会把图片打包成 zip。';
    } else {
      if (likeBtn) likeBtn.classList.add('hidden');
      if (authorBtn) authorBtn.classList.remove('hidden');
      if (desc) desc.textContent = '当前是博主主页：一键下载这位博主发布的所有视频。默认跳过图文笔记，勾选「包含图文」会把图片打包成 zip。';
    }
    // 遍历深度记录：上次遍历到第几行（网页版一行 6 个），再点一键下载从记录处继续
    var key = collectKeyOf(isLike ? 'like' : 'post', info.secUid || '');
    try {
      chrome.storage.local.get('mcCollectDepth', function (d) {
        var rec = (d && d.mcCollectDepth && d.mcCollectDepth[key]) || null;
        var box = document.getElementById('batch-depth');
        var txt = document.getElementById('batch-depth-text');
        if (!box) return;
        if (rec && rec.depth && !batchState.active && !batchState.collecting) {
          box.classList.remove('hidden');
          if (txt) {
            txt.textContent = '上次遍历到第 ' + (rec.rows || Math.ceil(rec.depth / 6)) + ' 行（' +
              rec.depth + ' 个），再点一键下载会从这里继续';
          }
        } else {
          box.classList.add('hidden');
        }
      });
    } catch (e) {}
    renderBatchProgress();
  }

  function renderBatchProgress(text) {
    var box = document.getElementById('batch-progress');
    if (!box) return;
    var collecting = !!batchState.collecting;
    var bid = batchState.batchId;
    if (!bid) {
      for (var i = queueTasks.length - 1; i >= 0; i--) {
        if (queueTasks[i] && queueTasks[i].batchId) { bid = queueTasks[i].batchId; break; }
      }
    }
    var tasks = bid ? queueTasks.filter(function (t) { return t && t.batchId === bid; }) : [];
    var total = batchState.total || 0;
    tasks.forEach(function (t) { if (t.batchTotal > total) total = t.batchTotal; });
    if (!collecting && !total) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    var done = tasks.filter(function (t) { return t.status === 'done'; }).length;
    var failed = tasks.filter(function (t) { return t.status === 'failed' || t.status === 'cancelled'; }).length;
    var running = tasks.filter(function (t) { return t.status === 'running' || t.status === 'queued'; }).length;
    var active = batchState.active || running > 0;
    var pct = total ? Math.min(100, Math.round(((done + failed) / total) * 100)) : 0;
    var fill = document.getElementById('batch-progress-fill');
    if (fill && !text) fill.style.width = pct + '%';
    var stopBtn = document.getElementById('btn-batch-stop');
    if (stopBtn) {
      if (active && !collecting) stopBtn.classList.remove('hidden');
      else stopBtn.classList.add('hidden');
    }
    var stopColBtn = document.getElementById('btn-batch-stop-collect');
    if (stopColBtn) {
      if (collecting) stopColBtn.classList.remove('hidden');
      else stopColBtn.classList.add('hidden');
    }
    var label = document.getElementById('batch-progress-text');
    var skipped = batchState.skippedNotes || 0;
    var skipTxt = skipped ? '（跳过 ' + skipped + ' 条图文）' : '';
    if (label) {
      label.textContent = text || (collecting
        ? '正在遍历列表…（页面会自动滚动加载，点「到此为止」停止并用当前结果下载）'
        : (active
          ? '批量下载中：已完成 ' + done + ' / ' + total + (failed ? '（失败 ' + failed + '）' : '') + skipTxt
          : '批量下载完成：成功 ' + done + ' / ' + total + (failed ? '，失败 ' + failed : '') + skipTxt));
    }
  }

  function startBatchCollect(kind, fromStart) {
    if (batchState.active || batchState.collecting) return;
    var info = douyinUserPageInfo(currentTabUrl);
    if (!info) return;
    var includeNotes = false;
    var chkNotes = document.getElementById('chk-batch-notes');
    if (chkNotes && chkNotes.checked) includeNotes = true;
    var likeBtn = document.getElementById('btn-batch-like');
    var authorBtn = document.getElementById('btn-batch-author');
    if (likeBtn) likeBtn.disabled = true;
    if (authorBtn) authorBtn.disabled = true;
    batchState.collecting = true;
    batchState.active = true;
    batchState.batchId = '';
    batchState.total = 0;
    batchState.skippedNotes = 0;
    var depthBox = document.getElementById('batch-depth');
    if (depthBox) depthBox.classList.add('hidden');
    renderBatchProgress('正在遍历列表…（页面会自动滚动加载，点「到此为止」停止并用当前结果下载）');
    showStatus('info', (fromStart ? '从头遍历' : '正在遍历') + (kind === 'like' ? '喜欢的视频列表' : '博主作品列表') +
      '（页面会自动滚动加载，点「到此为止」可停止）…');
    chrome.tabs.sendMessage(currentTabId, {
      action: 'collectUserList', kind: kind, secUid: info.secUid || '', fromStart: !!fromStart
    }, function (resp) {
      batchState.collecting = false;
      if (likeBtn) likeBtn.disabled = false;
      if (authorBtn) authorBtn.disabled = false;
      if (chrome.runtime.lastError || !resp || !resp.ok) {
        batchState.active = false;
        renderBatchProgress();
        updateBatchPanel();
        showStatus('error', '收集失败：' + ((resp && resp.error) || '无法连接页面，请刷新后重试'));
        return;
      }
      var items = resp.items || [];
      var depthRows = resp.rows || Math.ceil((resp.depth || 0) / 6);
      if (!items.length) {
        batchState.active = false;
        renderBatchProgress();
        updateBatchPanel();
        if (resp.atEnd) {
          showStatus('warn', '已遍历完（上次到第 ' + depthRows + ' 行，共 ' + (resp.depth || 0) + ' 个），没有新的视频 —— 点「从头遍历」可重新开始');
        } else if (resp.stopped) {
          showStatus('warn', '已停止遍历：本次没有新的视频（上次已遍历到第 ' + depthRows + ' 行）');
        } else {
          showStatus('warn', '没有找到可下载的视频（请确认列表已加载，或页面是否改版）');
        }
        return;
      }
      // 默认跳过图文笔记（detail.video 里是 BGM，不是内容画面）；勾选「包含图文」
      // 才把图文也传下去（内容脚本会把图片打包成 zip 下载）。
      var skipped = 0;
      if (!includeNotes) {
        var todo = [];
        items.forEach(function (it) {
          if (it && it.type === 'note') skipped++;
          else todo.push(it);
        });
        items = todo;
        if (!items.length) {
          batchState.active = false;
          renderBatchProgress();
          updateBatchPanel();
          showStatus('warn', '列表里全是图文笔记（' + skipped + ' 条），已跳过 —— 勾选「包含图文」可把图片打包下载');
          return;
        }
      }
      var batchId = 'batch-' + Date.now();
      batchState = { active: true, collecting: false, batchId: batchId, kind: kind, total: items.length, skippedNotes: skipped };
      var rangeTxt = resp.stopped
        ? '已停止遍历（到第 ' + depthRows + ' 行，共 ' + (resp.depth || 0) + ' 个），'
        : '';
      showStatus('info', rangeTxt + '本次下载 ' + items.length + ' 条' + (includeNotes ? '（含图文，图片将打包 zip）' : '') +
        (skipped ? '（跳过 ' + skipped + ' 条图文）' : '') + '…');
      renderBatchProgress('批量下载中：已完成 0 / ' + items.length + (skipped ? '（跳过 ' + skipped + ' 条图文）' : ''));
      chrome.tabs.sendMessage(currentTabId, {
        action: 'batchDownload', batchId: batchId, kind: kind, items: items, includeNotes: includeNotes
      }, function (r) {
        if (chrome.runtime.lastError || !r || !r.ok) {
          batchState.active = false;
          showStatus('error', (r && r.error) || '批量下载启动失败');
          renderBatchProgress();
          updateBatchPanel();
        }
      });
    });
  }

  function bindBatchUi() {
    var likeBtn = document.getElementById('btn-batch-like');
    if (likeBtn) likeBtn.addEventListener('click', function () { startBatchCollect('like'); });
    var authorBtn = document.getElementById('btn-batch-author');
    if (authorBtn) authorBtn.addEventListener('click', function () { startBatchCollect('post'); });
    // 「到此为止」：停止遍历，用当前已遍历到的结果下载
    var stopColBtn = document.getElementById('btn-batch-stop-collect');
    if (stopColBtn) stopColBtn.addEventListener('click', function () {
      chrome.tabs.sendMessage(currentTabId, { action: 'stopCollect' }, function () {
        showStatus('info', '正在停止遍历，用当前已遍历到的结果开始下载…');
      });
    });
    // 「从头遍历」：忽略记录的深度，从第一行重新遍历
    var resetBtn = document.getElementById('btn-batch-reset');
    if (resetBtn) resetBtn.addEventListener('click', function () {
      var kind = currentBatchKind();
      if (!kind) return;
      startBatchCollect(kind, true);
    });
    var stopBtn = document.getElementById('btn-batch-stop');
    if (stopBtn) stopBtn.addEventListener('click', function () {
      chrome.tabs.sendMessage(currentTabId, { action: 'stopBatch' }, function () {
        batchState.active = false;
        renderBatchProgress('已停止批量下载');
        updateBatchPanel();
      });
    });
  }

  function startJob(jobId, payload, cardEl) {
    // 给任务带上节目卡片身份：后台据此把「已下载 / 待另存」标回卡片
    if (cardEl && payload && !payload.cardKey) {
      var gi = parseInt(cardEl.getAttribute('data-gidx'), 10);
      if (!isNaN(gi) && groups[gi]) payload.cardKey = cardKey(groups[gi]);
    }
    // 通用站点：进后台队列（关页面继续下）。B站/抖音 保持原来的页面内路径。
    if (shouldQueue(payload)) {
      enqueueTask(payload);
      return;
    }
    activeJobs[jobId] = { cardEl: cardEl, mode: payload.mode };
    if (cardEl) setCardBusy(cardEl, true);
    showGlobalProgress(1, '准备中…');
    updateJobProgress(jobId, 1, '准备中…');
    // 页面内任务（B站/抖音）也登记到后台下载队列：弹窗「下载队列」区和页面浮层
    // HUD 复用同一套展示（进度条 / 已下载·总大小 / 速度 / 剩余 / 取消 / 完成）。
    // 执行仍在内容脚本里（内容脚本上报 queueProgress、结束时发 queueDone）。
    chrome.runtime.sendMessage({
      action: 'queueEnqueue',
      task: {
        id: jobId,
        page: true,
        title: payload.title || payload.base || payload.filename || '下载任务',
        kind: payload.mode,
        url: payload.videoUrl || payload.url || payload.audioUrl || '',
        base: payload.base || '',
        filename: payload.filename || '',
        expectedSize: payload.expectedSize || payload.videoSize || 0,
        cardKey: payload.cardKey || '',
        tabId: currentTabId
      }
    }, function () {});
    chrome.tabs.sendMessage(currentTabId, Object.assign({ action: 'job', jobId: jobId }, payload), function (resp) {
      if (chrome.runtime.lastError || !resp) {
        // 页面任务没跑起来：把刚登记的队列条目收尾成失败，别一直挂在「准备中」
        chrome.runtime.sendMessage({
          action: 'queueDone', taskId: jobId, ok: false, error: '无法连接页面，请刷新后重试'
        }, function () {});
        // content script gone — fallback for raw/ts files to chrome.downloads
        if ((payload.mode === 'raw' || payload.mode === 'ts') && payload.url) {
          directDownload(payload.url, payload.filename || (payload.base + (payload.mode === 'ts' ? '.ts' : '')));
        } else {
          showStatus('error', '任务失败：无法连接页面，请刷新后重试');
          if (cardEl) setCardBusy(cardEl, false);
        }
        hideGlobalProgressSoon();
        finishJob(jobId);
        return;
      }
      if (resp.ok) {
        if (resp.warning) showStatus('warn', resp.warning);
        else if (resp.mode === 'merge') showStatus('ok', '完整视频已开始下载（音视频已合并）');
        else if (resp.mode === 'hls') showStatus('ok', 'HLS 完整视频已开始下载（全部分片已合并）');
        else if (resp.mode === 'gallery') showStatus('ok', '图集已打包为 zip 开始下载');
        else if (resp.mode === 'ts') showStatus('ok', 'TS 已转封装为 MP4 并开始下载');
        else if (resp.mode === 'video') showStatus('ok', '纯视频已开始下载（无音轨）');
        else if (resp.mode === 'audio') showStatus('ok', '纯音频已开始下载');
        else if (resp.mode === 'navigate') showStatus('ok', '已通过浏览器直接下载');
        else showStatus('ok', '下载已开始');
        updateJobProgress(jobId, 100, '完成');
      } else if (resp.cancelled) {
        showStatus('info', '已取消');
        updateJobProgress(jobId, 0, '已取消');
      } else {
        showStatus('error', resp.error || '任务失败');
        updateJobProgress(jobId, 0, resp.error || '失败');
      }
      if (cardEl) setCardBusy(cardEl, false);
      hideGlobalProgressSoon();
      setTimeout(function () { finishJob(jobId); }, resp.ok ? 1500 : 5000);
    });
  }

  function showGlobalProgress(percent, label) {
    globalProgress.classList.remove('hidden');
    gpFill.style.width = Math.max(2, percent) + '%';
    gpPercent.textContent = Math.round(percent) + '%';
    gpLabel.textContent = label || '';
    gpTitle.textContent = '正在下载/处理媒体';
  }

  function hideGlobalProgressSoon() {
    setTimeout(function () {
      var stillRunning = Object.keys(activeJobs).length > 0;
      if (!stillRunning) globalProgress.classList.add('hidden');
    }, 1800);
  }

  function finishJob(jobId) {
    var job = activeJobs[jobId];
    if (job && job.cardEl) {
      var bar = job.cardEl.querySelector('.job-progress');
      setTimeout(function () { if (bar) bar.classList.add('hidden'); }, 1200);
    }
    delete activeJobs[jobId];
    if (Object.keys(activeJobs).length === 0) globalProgress.classList.add('hidden');
  }

  function setCardBusy(card, busy) {
    card.querySelectorAll('button').forEach(function (b) { b.disabled = busy; });
  }

  function updateJobProgress(jobId, percent, label) {
    var job = activeJobs[jobId];
    if (job && job.cardEl) {
      var box = job.cardEl.querySelector('.job-progress');
      var fill = job.cardEl.querySelector('.progress-fill');
      var text = job.cardEl.querySelector('.job-progress-text');
      box.classList.remove('hidden');
      fill.style.width = percent + '%';
      text.textContent = label || '';
    }
    // Prominent global bar for every job (including raw/HLS without a card)
    if (job) showGlobalProgress(percent, label);
    if (label) showStatus(percent >= 100 ? 'ok' : 'info', percent + '% — ' + label);
  }

  function directDownload(url, filename) {
    chrome.runtime.sendMessage({ action: 'downloadDirect', url: url, filename: filename }, function (resp) {
      if (chrome.runtime.lastError || !resp || !resp.success) {
        showStatus('error', '下载失败：' + ((resp && resp.error) || '请刷新页面后重试'));
      } else {
        showStatus('ok', '下载已开始');
      }
    });
  }

  // ================= Toolbar =================
  btnRescan.addEventListener('click', function () {
    if (currentTabId === null) return;
    showStatus('info', '正在重新扫描…');
    ensureContentScript().then(function (ready) {
      contentReady = ready;
      runScan(true);
    });
  });

  btnSettings.addEventListener('click', function () {
    chrome.runtime.openOptionsPage();
  });

  btnClear.addEventListener('click', function () {
    allItems = []; groups = []; standalone = []; rawList = [];
    chrome.runtime.sendMessage({ action: 'clearMedia', tabId: currentTabId }, render);
    setEmpty('已清空。播放媒体后会自动重新捕获。');
    showStatus('info', '已清空当前页面的捕获记录');
  });

  filterInput.addEventListener('input', renderRawList);
  typeFilter.addEventListener('change', renderRawList);

  // ================= Utils =================
  function showStatus(type, msg) {
    statusBar.className = 'status-bar ' + type;
    statusBar.textContent = msg;
    statusBar.classList.remove('hidden');
  }
  function setEmpty(text) {
    emptyHint.textContent = text;
    mediaList.innerHTML = '';
    mediaList.appendChild(emptyHint);
  }
  function typeLabel(k) {
    return k === 'audio' ? '音频' : k === 'video' ? '视频' : k === 'image' ? '图片'
      : k === 'stream' ? '流' : '未知';
  }
  function typeClass(k) {
    return k === 'audio' ? 'audio' : k === 'video' ? 'video' : k === 'image' ? 'image'
      : k === 'stream' ? 'stream' : 'unknown';
  }
  function originLabel(o) {
    return {
      network: '网络捕获', 'network-intercepted': '播放请求',
      'dom-src': '页面元素', 'dom-currentSrc': '页面元素', 'dom-source': '页面元素',
      'dom-link': '页面链接', 'dom-embed': '嵌入元素', 'dom-img': '页面图片',
      iframe: '内嵌框架'
    }[o] || o || '';
  }
  function urlFilename(url) {
    try {
      var p = new URL(url).pathname;
      var parts = p.split('/');
      return decodeURIComponent(parts[parts.length - 1] || '') || 'unnamed';
    } catch (e) { return 'unnamed'; }
  }
  function getHost(url) {
    try { return new URL(url).hostname; } catch (e) { return url || ''; }
  }
  function isRestrictedUrl(url) {
    return /^(chrome|chrome-extension|chrome-devtools|edge|opera|about|view-source|devtools):/i.test(url || '');
  }
  function formatSize(bytes) {
    if (bytes < 1024) return bytes + 'B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + 'KB';
    if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + 'MB';
    return (bytes / 1073741824).toFixed(2) + 'GB';
  }
  function formatSpeed(bps) {
    bps = Number(bps) || 0;
    if (bps < 1024) return Math.round(bps) + 'B/s';
    if (bps < 1048576) return (bps / 1024).toFixed(0) + 'KB/s';
    return (bps / 1048576).toFixed(1) + 'MB/s';
  }
  function formatEta(sec) {
    if (!isFinite(sec) || sec < 0) return '';
    sec = Math.round(sec);
    if (sec < 60) return sec + '秒';
    if (sec < 3600) return Math.floor(sec / 60) + '分' + (sec % 60) + '秒';
    return Math.floor(sec / 3600) + '小时' + Math.floor((sec % 3600) / 60) + '分';
  }
  function escHtml(s) {
    var d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML;
  }
  function escAttr(s) {
    return String(s == null ? '' : s).replace(/"/g, '&quot;');
  }
  function copyText(text) {
    try { navigator.clipboard.writeText(text); } catch (e) {}
  }

  init();
})();
