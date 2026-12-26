// Offscreen 下载引擎。
//
// 为什么要有它：下载任务原来在内容脚本里跑 —— 用户一关页面，任务就跟着死了。
// 把引擎放到隐藏的 offscreen 文档里，任务就和标签页解耦了：
//   popup → background（队列）→ offscreen（执行）→ chrome.downloads
//
// 这里能拿到的东西：
//   - fetch：扩展有 host_permissions，不受页面 CORS 限制，cookie 照带
//   - OPFS（navigator.storage.getDirectory）：成品按块写盘，内存里永远只有一块缓冲
//   - URL.createObjectURL：写完后生成 blob URL，交给后台 chrome.downloads 下载
//
// 任务只有两种（B站 DASH / 抖音 仍走原来的页面内路径，不动）：
//   hls — m3u8 分片，走 HlsHandler（边下边转封装 + 分块写出）
//   raw — 单个媒体文件，流式写进 OPFS
(function () {
  'use strict';

  function post(msg) {
    try { chrome.runtime.sendMessage(msg).catch(function () {}); } catch (e) {}
  }

  // 当前正在跑的任务（同一时刻只有一个）：
  // { id, ctrl: AbortController, cancelled: bool }
  // 后台点「取消」→ 发 { target:'offscreen', action:'cancel', taskId } → 这里 abort()
  // 并把 cancelled 置 true；hls.js / fetchToSink 都会检查它，停了之后走统一的 catch。
  var activeTask = null;

  // chrome.runtime 在 Node 单测里不存在 —— 这里加个守卫，测试才能 require 本文件
  // 去测下面的纯函数（createRateMeter / extOf）。
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || msg.target !== 'offscreen') return;
      if (msg.action === 'run') {
        // 理论上后台一次只派一个任务；万一旧任务还没收尾（比如取消兜底超时后），
        // 先把旧的 abort 掉，别让两个任务同时写盘。
        if (activeTask) {
          activeTask.cancelled = true;
          try { activeTask.ctrl.abort(); } catch (e) {}
        }
        sendResponse({ ok: true });
        runTask(msg.task || {}).catch(function () {});
        return;
      }
      if (msg.action === 'cancel') {
        if (activeTask && activeTask.id === msg.taskId) {
          activeTask.cancelled = true;
          try { activeTask.ctrl.abort(); } catch (e) {}
        }
        sendResponse({ ok: true });
        return;
      }
      if (msg.action === 'save') {
        // 「重新保存」：成品还在 OPFS（mc-q-<id>.bin），只是上次选位置时点了取消
        if (activeTask) {
          activeTask.cancelled = true;
          try { activeTask.ctrl.abort(); } catch (e) {}
        }
        sendResponse({ ok: true });
        resaveTask(msg.task || {}).catch(function () {});
        return;
      }
      if (msg.action === 'discard') {
        // 任务被移除 / 清理：把它留在 OPFS 的成品删掉
        sendResponse({ ok: true });
        discardTask(msg.taskId);
      }
      if (msg.action === 'saveBegin') {
        sendResponse({ ok: true });
        bufSaveBegin(msg.saveId, msg.filename);
        return;
      }
      if (msg.action === 'saveChunk') {
        sendResponse({ ok: true });
        bufSaveChunk(msg.saveId, msg.data);
        return;
      }
      if (msg.action === 'saveEnd') {
        sendResponse({ ok: true });
        bufSaveEnd(msg.saveId);
        return;
      }
    });
  }

  // ---- 速率计 ----
  // 为什么不直接「这次字节 - 上次字节」：进度回调间隔不均匀（120ms 节流 + 网络抖动），
  // 单次差值会一会儿 20MB/s、一会儿 0。这里用最近 ~3 秒的滑动窗口算平均速率；
  // 超过 1.5 秒字节数没有增长（进入封装 / 保存阶段）就报 0，别让界面挂着假速度。
  function createRateMeter(nowFn) {
    var now = nowFn || function () { return Date.now(); };
    var samples = [];      // [{ t, bytes }]，按时间递增
    var lastBytes = 0;
    var lastMoveAt = 0;
    var WINDOW = 3000;
    var IDLE = 1500;

    function rate(t) {
      if (t === undefined) t = now();
      if (!lastMoveAt || t - lastMoveAt > IDLE) return 0;
      if (samples.length < 2) return 0;
      var a = samples[0], b = samples[samples.length - 1];
      var dt = (b.t - a.t) / 1000;
      if (dt < 0.05) return 0;
      var bps = (b.bytes - a.bytes) / dt;
      return bps > 0 ? Math.round(bps) : 0;
    }

    return {
      update: function (bytes) {
        var t = now();
        if (typeof bytes !== 'number' || bytes < 0) bytes = lastBytes;
        if (bytes < lastBytes) bytes = lastBytes;      // 只认单调增长（缺片重试不会倒退）
        if (bytes > lastBytes) { lastBytes = bytes; lastMoveAt = t; }
        samples.push({ t: t, bytes: bytes });
        while (samples.length > 2 && t - samples[0].t > WINDOW) samples.shift();
        return rate(t);
      },
      value: function () { return rate(); }
    };
  }

  // ---- 带超时的 fetch：卡住的连接不能永远等 ----
  // externalSignal（可选）：用户点取消时由外部 abort，正在读的响应体也会立刻中断。
  function fetchWithTimeout(url, init, ms, externalSignal) {
    init = init || {};
    init.credentials = 'include';
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = null;
    var onAbort = null;
    function cleanup() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (onAbort && externalSignal) {
        try { externalSignal.removeEventListener('abort', onAbort); } catch (e) {}
        onAbort = null;
      }
    }
    if (ctrl) {
      init.signal = ctrl.signal;
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, ms || 60000);
      if (externalSignal) {
        if (externalSignal.aborted) {
          try { ctrl.abort(); } catch (e) {}
        } else {
          onAbort = function () { try { ctrl.abort(); } catch (e) {} };
          try { externalSignal.addEventListener('abort', onAbort); } catch (e) {}
        }
      }
    }
    return fetch(url, init).then(function (r) {
      cleanup();
      return r;
    }, function (e) {
      cleanup();
      throw e;
    });
  }

  function fetchText(url, signal) {
    return fetchWithTimeout(url, {}, 30000, signal).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    });
  }

  function fetchBuffer(url, opts, signal) {
    var init = {};
    if (opts && opts.range) init.headers = { Range: opts.range };
    return fetchWithTimeout(url, init, 60000, signal).then(function (r) {
      if (!r.ok && r.status !== 206) throw new Error('HTTP ' + r.status);
      return r.arrayBuffer();
    });
  }

  // ---- OPFS：成品写盘 ----
  function opfsSink(name) {
    try {
      if (!navigator.storage || !navigator.storage.getDirectory) return Promise.resolve(null);
    } catch (e) { return Promise.resolve(null); }
    var rootHandle = null;
    return navigator.storage.getDirectory().then(function (root) {
      rootHandle = root;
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
          return rootHandle.getFileHandle(name).then(function (fh) { return fh.getFile(); });
        },
        // 取消时用：等已排队的写入收尾 → 关掉写入流 → 删掉半成品
        abort: function () {
          return chain.then(function () { return w.close(); }).catch(function () {}).then(function () {
            try {
              var p = rootHandle.removeEntry(name);
              if (p && p.catch) p.catch(function () {});
            } catch (e) {}
          });
        },
        remove: function () {
          try {
            var p = rootHandle.removeEntry(name);
            if (p && p.catch) p.catch(function () {});
          } catch (e) {}
        }
      };
    }).catch(function () { return null; });
  }

  // ---- raw：单文件流式写进 sink ----
  function fetchToSink(url, sink, onProgress, signal) {
    return fetchWithTimeout(url, {}, 120000, signal).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      var total = parseInt(r.headers.get('content-length') || '0', 10) || 0;
      if (!r.body || !r.body.getReader) {
        return r.arrayBuffer().then(function (ab) {
          sink.write(new Uint8Array(ab));
          onProgress(ab.byteLength, ab.byteLength);
          return ab.byteLength;
        });
      }
      var reader = r.body.getReader();
      var loaded = 0;
      function pump() {
        return reader.read().then(function (res) {
          if (res.done) return loaded;
          sink.write(res.value);
          loaded += res.value.length;
          onProgress(loaded, total);
          return pump();
        });
      }
      return pump();
    });
  }

  function extOf(url, fallback) {
    var m = /\.([a-z0-9]{2,5})(?:\?|$)/i.exec(String(url || ''));
    return m ? m[1].toLowerCase() : (fallback || 'mp4');
  }

  // 「用户在另存为对话框里点了取消」的识别。Chrome 给的原因可能是
  // "User cancelled" / "Download canceled" / interrupted.error = "USER_CANCELED"。
  function isUserCancelError(msg) {
    return /cancel/i.test(String(msg || ''));
  }

  // ---- 保存位置设置 ----
  // Chrome 不允许扩展把文件写到任意绝对路径（比如 F://buffer）：chrome.downloads
  // 的 filename 只能是「默认下载目录下的相对路径」。所以这里只有两项设置：
  //   askSaveLocation — 每次弹「另存为」窗口，用户自己选位置（可以选 F://buffer）
  //   subdir          — 默认下载目录下的相对子文件夹（如 buffer；绝对路径会被忽略）
  // 想不弹窗直接落到 F://buffer：把 Chrome 默认下载目录改成 F://buffer
  // （chrome://settings/downloads → 位置 → 更改）。
  function normalizeSubdir(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    // 盘符开头（F:\buffer）或 / 开头 → 绝对路径，chrome.downloads 不接受，直接忽略
    if (/^[a-zA-Z]:/.test(s) || /^[\\/]/.test(s)) return '';
    s = s.replace(/\\/g, '/').replace(/\/+$/g, '');
    var parts = s.split('/');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p || p === '.' || p === '..') continue;
      p = p.replace(/[<>:"|?*\x00-\x1f]/g, '').trim();
      if (p) out.push(p);
    }
    return out.join('/');
  }

  // 把子文件夹拼到文件名前面（任务里若已带目录，只保留最后的文件名再拼）
  function applySubdir(filename, subdir) {
    var sub = normalizeSubdir(subdir);
    var name = String(filename || '');
    if (!sub) return name;
    var base = name.replace(/\\/g, '/');
    var idx = base.lastIndexOf('/');
    if (idx !== -1) base = base.slice(idx + 1);
    return sub + '/' + base;
  }

  // 读 options 页保存的设置（Node 单测里没有 chrome.storage → 用默认值）
  function readSaveOptions() {
    return new Promise(function (resolve) {
      try {
        if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
          resolve({ askSaveLocation: false, subdir: '' });
          return;
        }
        chrome.storage.local.get('options', function (data) {
          var o = (data && data.options) || {};
          resolve({
            askSaveLocation: !!o.askSaveLocation,
            subdir: normalizeSubdir(o.subdir)
          });
        });
      } catch (e) { resolve({ askSaveLocation: false, subdir: '' }); }
    });
  }

  // 保存一条 blob URL，返回 { ok, via, cancelled, error }。
  // via 用于诊断（哪种方式生效了）；cancelled=true 表示用户在保存位置对话框里
  // 点了取消 —— 这不是失败：不能当失败去走 <a download> 兜底（会再弹一次对话框）。
  // 保存一个 blob URL，返回 { ok, via, cancelled, error }。
  //
  // 保存统一交给后台的 chrome.downloads（SW 有完整的 downloads API）：
  //   - 离屏文档没有可见窗口，之前在 offscreen 里点 <a download> 触发的下载
  //     在「另存为」窗口里会卡住（实测 131MB 的 HLS 成品弹窗后无法响应）；
  //   - 后台调 chrome.downloads.download 且固定 saveAs:false（不弹另存为 ——
  //     Chrome 保存扩展生成的 blob 时另存为窗口会「未响应」卡死），直接落到
  //     默认下载目录，并等真正落盘再回结果。
  // blob URL 是同源的（chrome-extension://<id>），后台可以直接用。
  function saveBlobUrl(blobUrl, filename, saveOpts) {
    saveOpts = saveOpts || {};
    var targetName = applySubdir(filename, saveOpts.subdir);
    // 告诉后台：接下来的 onCreated 是扩展自己的保存，别误配给页面任务
    function notify(action) {
      try { chrome.runtime.sendMessage({ action: action, filename: targetName }).catch(function () {}); } catch (e) {}
    }
    notify('internalSaveBegin');
    return saveViaBg(blobUrl, targetName).then(function (r) {
      notify('internalSaveEnd');
      return r;
    }, function (e) {
      notify('internalSaveEnd');
      throw e;
    });
  }

  // 交给后台 chrome.downloads 保存：等下载完成（ok）/ 用户取消另存为（cancelled）
  function saveViaBg(blobUrl, filename) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage({ action: 'queueSave', url: blobUrl, filename: filename }, function (resp) {
          var err = chrome.runtime.lastError;
          if (err) { resolve({ ok: false, error: err.message }); return; }
          if (!resp || !resp.ok) {
            resolve({
              ok: false,
              cancelled: !!(resp && resp.cancelled),
              error: (resp && resp.error) || '保存失败'
            });
            return;
          }
          resolve({ ok: true, via: resp.via || 'bg-downloads', downloadId: resp.downloadId });
        });
      } catch (e) { resolve({ ok: false, error: String(e && e.message || e) }); }
    });
  }

  // ---- 用户选定的保存文件夹（File System Access，参考「阿抖」） ----
  // 不走 Chrome 的「另存为」窗口（切换盘符 / 展开文件夹会卡死）：popup 里用
  // showDirectoryPicker 选一次目录、句柄存在 IndexedDB，这里直接
  // getFileHandle → createWritable → write(file) 写进那个文件夹。
  // 没选目录 / 权限失效（浏览器重启后可能降回 prompt）→ 返回失败，调用方回退默认下载目录。
  function saveToPickedDir(file, filename) {
    return new Promise(function (resolve) {
      try {
        if (typeof McDirStore === 'undefined' || !McDirStore || !McDirStore.get) {
          resolve({ ok: false, noDir: true });
          return;
        }
      } catch (e) { resolve({ ok: false, noDir: true }); return; }
      McDirStore.get('saveDir').then(function (dir) {
        if (!dir || typeof dir.getFileHandle !== 'function') {
          resolve({ ok: false, noDir: true });
          return;
        }
        var permP;
        try {
          permP = (typeof dir.queryPermission === 'function')
            ? dir.queryPermission({ mode: 'readwrite' })
            : Promise.resolve('granted');
        } catch (e) { permP = Promise.resolve('prompt'); }
        return Promise.resolve(permP).then(function (perm) {
          if (perm !== 'granted') {
            resolve({ ok: false, needPermission: true });
            return;
          }
          var name = String(filename || 'media').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').trim() || 'media';
          return dir.getFileHandle(name, { create: true }).then(function (fh) {
            return fh.createWritable();
          }).then(function (w) {
            return w.write(file).then(function () {
              return w.close();
            }).then(function () {
              resolve({ ok: true, via: 'picked-dir', filename: name, dirName: dir.name || '' });
            });
          });
        });
      }).catch(function (e) {
        resolve({ ok: false, error: String((e && e.message) || e) });
      });
    });
  }

  // ---- 页面内任务（B站/抖音）的成品保存 ----
  // 内容脚本把成品分块（base64）传过来 → 写进 OPFS 临时文件 → 生成扩展同源 blob URL
  // → 走 saveBlobUrl（后台 chrome.downloads 保存并等落盘/取消）。
  // 为什么不在页面里 <a download>：大文件（100MB+）页面 blob 弹另存为会把 Chrome
  // 主进程卡死（B站实测「Google Chrome 未响应」）；offscreen 里同源 blob 走后台
  // chrome.downloads 不会卡（队列路径 v2.15.5 已验证）。
  var bufSaves = {};   // saveId -> { chain, sink, filename, bytes, error }

  function b64ToBytes(b64) {
    var bin = atob(String(b64 || ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bufSaveBegin(saveId, filename) {
    if (!saveId || bufSaves[saveId]) return;
    var rec = { saveId: saveId, filename: filename || 'media', bytes: 0, sink: null, error: '' };
    bufSaves[saveId] = rec;
    rec.chain = opfsSink('mc-save-' + saveId + '.bin').then(function (s) {
      rec.sink = s;
      if (!s) throw new Error('当前浏览器不支持 OPFS，无法保存');
    }).catch(function (e) {
      rec.error = String(e && e.message || e);
    });
  }

  function bufSaveChunk(saveId, data) {
    var rec = bufSaves[saveId];
    if (!rec) return;
    rec.chain = rec.chain.then(function () {
      if (rec.error || !rec.sink) return;
      var u8 = b64ToBytes(data);
      rec.sink.write(u8);
      rec.bytes += u8.length;
    }).catch(function (e) {
      rec.error = String(e && e.message || e);
    });
  }

  function bufSaveEnd(saveId) {
    var rec = bufSaves[saveId];
    if (!rec) return;
    delete bufSaves[saveId];
    rec.chain = rec.chain.then(function () {
      if (rec.error || !rec.sink) throw new Error(rec.error || '无法写入临时文件');
      return rec.sink.close();
    }).then(function (written) {
      return rec.sink.file().then(function (file) { return { file: file, written: written }; });
    }).then(function (res) {
      var file = res.file;
      if (!file || !file.size) throw new Error('保存内容为空（0 字节）');
      return saveToPickedDir(file, rec.filename).then(function (dr) {
        if (dr && dr.ok) {
          setTimeout(function () { try { rec.sink.remove(); } catch (e) {} }, 600000);
          return { ok: true, fileSize: file.size, filename: dr.filename || rec.filename };
        }
        var blobUrl = URL.createObjectURL(file);
        return readSaveOptions().then(function (saveOpts) {
          return saveBlobUrl(blobUrl, rec.filename, saveOpts);
        }).then(function (sr) {
          setTimeout(function () {
            try { URL.revokeObjectURL(blobUrl); } catch (e) {}
            try { rec.sink.remove(); } catch (e) {}
          }, 600000);
          if (sr.cancelled) return { ok: false, cancelled: true };
          if (!sr.ok) throw new Error('保存失败：' + (sr.error || '未知'));
          return { ok: true, fileSize: file.size, filename: rec.filename };
        });
      });
    }).then(function (r) {
      post({ action: 'pageSaveDone', saveId: saveId, ok: !!r.ok, cancelled: !!r.cancelled, error: '' });
    }).catch(function (e) {
      try { if (rec.sink) rec.sink.remove(); } catch (x) {}
      post({
        action: 'pageSaveDone', saveId: saveId, ok: false, cancelled: false,
        error: String(e && e.message || e)
      });
    });
  }

  // ---- 分片缓存（断点续传）----
  // 1 小时 HLS 有几千个分片，第 N 片失败之后重下要把前面几千片全部重拉一遍。
  // 分片下好就落 OPFS（shared/seg-cache.js），下次同一个清单再跑时命中就跳过网络。
  // 键怎么算、命中怎么校验在 hls.js（loadSegment / cacheHitOk），这里只管接线。
  // 任何失败都降级成「没有缓存」—— 缓存只是加速，绝不能让下载因此失败。
  var segCache = null;
  function getSegCache() {
    if (segCache) return Promise.resolve(segCache);
    try {
      if (typeof McSegCache === 'undefined' || !McSegCache || typeof McSegCache.create !== 'function') {
        return Promise.resolve(null);
      }
      segCache = McSegCache.create();
      return Promise.resolve(segCache);
    } catch (e) { return Promise.resolve(null); }
  }

  // ---- 跑一个任务 ----
  function runTask(task) {
    var id = task.id;
    var started = Date.now();
    var lastReport = 0;
    var meter = createRateMeter();
    var loaded = 0;
    var total = task.expectedSize || 0;
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var me = { id: id, ctrl: ctrl || { abort: function () {} }, cancelled: false };
    activeTask = me;

    function isCancelled() {
      return me.cancelled || !!(ctrl && ctrl.signal && ctrl.signal.aborted);
    }
    function cancelError() { var e = new Error('已取消'); e.cancelled = true; return e; }
    function checkCancel() { if (isCancelled()) throw cancelError(); }

    // stats: { loaded, total }（字节）。不传表示「这一步没有新的字节」——
    // 速率计不更新，超过 1.5 秒自然回落到 0（封装 / 保存阶段就该显示 0）。
    // stats.cached（可选）：loaded 里有多少字节是从本地分片缓存读的（续传）。
    // 速率计只认**网络**字节 = loaded - cached，否则续传时会把读本地磁盘的速度
    // 当成下载速度显示（几 GB/s 的假速度）。界面上的「已下载」仍用 loaded，
    // 那才是用户关心的「已经拿到多少」。
    function progress(pct, label, stats) {
      checkCancel();
      if (stats) {
        if (typeof stats.loaded === 'number') loaded = stats.loaded;
        if (typeof stats.total === 'number' && stats.total > 0) total = stats.total;
        var cachedBytes = (typeof stats.cached === 'number' && stats.cached > 0) ? stats.cached : 0;
        var netBytes = loaded - cachedBytes;
        meter.update(netBytes > 0 ? netBytes : 0);
      }
      var now = Date.now();
      if (now - lastReport < 120 && pct < 100) return;
      lastReport = now;
      post({
        action: 'queueProgress', taskId: id,
        percent: Math.max(0, Math.min(100, Math.round(pct))),
        label: label || '',
        loaded: loaded,
        total: total,
        speed: meter.value()
      });
    }

    progress(1, '准备下载引擎…');

    var opfsName = 'mc-q-' + id + '.bin';
    var sink = null;
    var finalName = '';
    var finalBuildMode = '';

    return opfsSink(opfsName).then(function (s) {
      sink = s;
      if (!sink) throw new Error('当前浏览器不支持 OPFS，无法后台下载');
      checkCancel();
      if (task.kind === 'hls') {
        if (!window.HlsHandler) throw new Error('HLS 模块未加载');
        // 断点续传：先清过期 / 超总量的缓存目录，再把缓存工厂交给 hls.js。
        // 拿不到缓存（OPFS 不可用 / 模块没加载）就照旧无缓存下载，行为不变。
        return getSegCache().then(function (cache) {
          var pre = (cache && typeof cache.sweep === 'function') ? cache.sweep() : Promise.resolve(null);
          return pre.then(function () {
            checkCancel();
            return window.HlsHandler.processPlaylist(task.url, {
              fetchText: function (u) { return fetchText(u, ctrl && ctrl.signal); },
              fetchBuffer: function (u, o) { return fetchBuffer(u, o, ctrl && ctrl.signal); },
              sink: sink,
              isCancelled: isCancelled,
              segmentCache: cache || undefined
            }, progress);
          });
        });
      }
      // raw
      return fetchToSink(task.url, sink, function (loadedNow, totalNow) {
        var pct = totalNow ? (loadedNow / totalNow) * 100 : 0;
        progress(pct, '下载中…', { loaded: loadedNow, total: totalNow });
      }, ctrl && ctrl.signal).then(function (size) {
        return { size: size, ext: extOf(task.url, 'mp4'), mime: 'video/mp4', skipped: 0 };
      });
    }).then(function (out) {
      checkCancel();
      var ext = (out && out.ext) || extOf(task.url, 'mp4');
      var filename = task.filename || ((task.base || task.title || 'media') + '.' + ext);
      progress(99, '正在保存文件…');
      checkCancel();
      return sink.close().then(function (written) {
        checkCancel();
        return sink.file().then(function (file) {
          return { file: file, written: written };
        });
      }).then(function (res) {
        checkCancel();
        var file = res.file;
        var written = res.written;
        var fileSize = file.size || 0;
        if (!fileSize) {
          throw new Error('合成结果为空（0 字节）：sink 收到 ' + written + ' 字节，文件 ' + fileSize +
            ' 字节；合成器报告 ' + (out && typeof out.size === 'number' ? out.size + ' 字节' : '未走 sink') );
        }
        finalName = filename;
        finalBuildMode = (window.MediaMuxer && window.MediaMuxer._internals && window.MediaMuxer._internals.getBuildMode)
          ? window.MediaMuxer._internals.getBuildMode() : '';
        // 优先写进用户选定的文件夹（不弹另存为、不会卡死）；否则回退默认下载目录
        return saveToPickedDir(file, filename).then(function (dr) {
          if (dr && dr.ok) {
            setTimeout(function () { try { sink.remove(); } catch (e) {} }, 600000);
            return {
              ok: true, filename: dr.filename || filename, skipped: (out && out.skipped) || 0,
              fileSize: fileSize, via: dr.via || 'picked-dir', buildMode: finalBuildMode,
              resumed: (out && out.resumed) || 0
            };
          }
          var blobUrl = URL.createObjectURL(file);
          return readSaveOptions().then(function (saveOpts) {
            return saveBlobUrl(blobUrl, filename, saveOpts);
          }).then(function (sr) {
            if (sr.cancelled) {
              try { URL.revokeObjectURL(blobUrl); } catch (e) {}
              var ce = new Error('已取消保存');
              ce.saveCancelled = true;
              ce.fileSize = fileSize;
              throw ce;
            }
            // 给浏览器留足时间把文件接走，再删临时文件
            setTimeout(function () {
              try { URL.revokeObjectURL(blobUrl); } catch (e) {}
              sink.remove();
            }, 600000);
            if (!sr.ok) throw new Error('保存失败：' + (sr.error || '未知'));
            return {
              ok: true, filename: filename, skipped: (out && out.skipped) || 0, fileSize: fileSize,
              via: sr.via, buildMode: finalBuildMode, resumed: (out && out.resumed) || 0
            };
          });
        });
      });
    }).then(function (r) {
      if (activeTask === me) activeTask = null;
      post({
        action: 'queueDone', taskId: id, ok: true,
        filename: r.filename, skipped: r.skipped || 0,
        fileSize: r.fileSize || 0, via: r.via || '', buildMode: r.buildMode || '',
        resumed: r.resumed || 0
      });
    }).catch(function (err) {
      var saveCancelled = !!(err && err.saveCancelled);
      var cancelled = !saveCancelled && (isCancelled() || !!(err && err.cancelled));
      if (activeTask === me) activeTask = null;
      if (saveCancelled) {
        // 注意：这里不能删 OPFS 成品！等用户「重新保存」成功或「移除」任务时再删
        post({
          action: 'queueDone', taskId: id, ok: false, saveCancelled: true,
          fileSize: (err && err.fileSize) || loaded || 0,
          filename: finalName, buildMode: finalBuildMode
        });
        return;
      }
      // 取消 / 失败：关掉写入流并删掉半成品，别在 OPFS 里留垃圾
      try {
        if (sink) { if (sink.abort) sink.abort(); else sink.remove(); }
      } catch (e) {}
      post({
        action: 'queueDone', taskId: id, ok: false,
        cancelled: cancelled,
        error: cancelled ? '已取消' : String((err && err.message) || err)
      });
    });
  }

  // ---- 重新保存：成品还在 OPFS（上次选位置时点了取消） ----
  // 只重走「读文件 → blob URL → 保存」这一步，不重新下载。
  function resaveTask(task) {
    var id = task.id;
    var name = 'mc-q-' + id + '.bin';
    var filename = task.filename || ((task.base || task.title || 'media') + '.mp4');
    var me = { id: id, ctrl: { abort: function () {} }, cancelled: false };
    activeTask = me;
    function done(msg) {
      if (activeTask === me) activeTask = null;
      var out = { action: 'queueDone', taskId: id };
      for (var k in msg) { if (Object.prototype.hasOwnProperty.call(msg, k)) out[k] = msg[k]; }
      post(out);
    }
    if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.getDirectory) {
      done({ ok: false, error: '当前浏览器不支持 OPFS，无法重新保存' });
      return Promise.resolve();
    }
    return navigator.storage.getDirectory().then(function (root) {
      return root.getFileHandle(name).then(function (fh) { return fh.getFile(); }).then(function (file) {
        return { root: root, file: file };
      });
    }).then(function (res) {
      var file = res.file, root = res.root;
      if (!file || !file.size) throw new Error('找不到已下载的临时文件，请重新下载');
      return saveToPickedDir(file, filename).then(function (dr) {
        if (dr && dr.ok) {
          setTimeout(function () {
            try {
              var p0 = root.removeEntry(name);
              if (p0 && p0.catch) p0.catch(function () {});
            } catch (e) {}
          }, 600000);
          done({
            ok: true, filename: dr.filename || filename, skipped: task.skipped || 0,
            fileSize: file.size, via: dr.via || 'picked-dir', buildMode: task.buildMode || ''
          });
          return;
        }
        var blobUrl = URL.createObjectURL(file);
        return readSaveOptions().then(function (saveOpts) {
          return saveBlobUrl(blobUrl, filename, saveOpts);
        }).then(function (sr) {
          if (sr.cancelled) {
            try { URL.revokeObjectURL(blobUrl); } catch (e) {}
            done({
              ok: false, saveCancelled: true, fileSize: file.size,
              filename: filename, buildMode: task.buildMode || ''
            });
            return;
          }
          // 保存成功后给浏览器留时间接走文件，10 分钟后清理 OPFS 临时文件
          setTimeout(function () {
            try { URL.revokeObjectURL(blobUrl); } catch (e) {}
            try {
              var p = root.removeEntry(name);
              if (p && p.catch) p.catch(function () {});
            } catch (e) {}
          }, 600000);
          if (!sr.ok) throw new Error('保存失败：' + (sr.error || '未知'));
          done({
            ok: true, filename: filename, skipped: task.skipped || 0,
            fileSize: file.size, via: sr.via || '', buildMode: task.buildMode || ''
          });
        });
      });
    }).catch(function (err) {
      done({ ok: false, error: String((err && err.message) || err) });
    });
  }

  // 任务被移除 / 清理时，删掉它在 OPFS 里的成品
  function discardTask(taskId) {
    try {
      if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.getDirectory) {
        return Promise.resolve();
      }
      return navigator.storage.getDirectory().then(function (root) {
        return root.removeEntry('mc-q-' + taskId + '.bin');
      }).catch(function () {});
    } catch (e) { return Promise.resolve(); }
  }

  // 暴露给测试（Node 下 require 时不会走 chrome.*）
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      extOf: extOf, fetchText: fetchText, fetchBuffer: fetchBuffer,
      b64ToBytes: b64ToBytes, saveToPickedDir: saveToPickedDir,
      createRateMeter: createRateMeter, isUserCancelError: isUserCancelError,
      normalizeSubdir: normalizeSubdir, applySubdir: applySubdir
    };
  }
})();
