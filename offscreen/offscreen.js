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
  // 抖音 CDN 的签名地址缺 Referer / 过期 / 缺凭证时回的是 403 或 200 的网页/文本：
  // 只检查 r.ok 不够（200 + text/html 会写成 标题.mp4 但内容是 HTML）。这里按
  // 响应头 + 首块字节 + 长度三重核对，拿到的一定是媒体才落盘。
  function looksLikeTextBody(u8) {
    var head = '';
    for (var i = 0; i < u8.length && i < 64; i++) head += String.fromCharCode(u8[i]);
    return /^\s*(?:<!doctype|<html|<head|<body|<script|<\?xml|\{)/i.test(head);
  }

  function fetchToSink(url, sink, onProgress, signal) {
    return fetchWithTimeout(url, {}, 120000, signal).then(function (r) {
      if (!r.ok) {
        var hint = (r.status === 401 || r.status === 403) ? '（链接已过期或缺少页面凭证）' : '';
        throw new Error('服务器返回 HTTP ' + r.status + hint);
      }
      var ct = '';
      try { ct = String(r.headers.get('content-type') || '').toLowerCase(); } catch (e) {}
      if (/^text\/|application\/(?:json|xml|javascript|xhtml)/.test(ct)) {
        try {
          if (r.body && r.body.cancel) {
            var cp = r.body.cancel();
            if (cp && cp.catch) cp.catch(function () {});
          }
        } catch (e) {}
        throw new Error('服务器返回的是网页/文本（' + ct + '），不是视频 —— 链接可能已过期，请重新扫描后再试');
      }
      var total = parseInt(r.headers.get('content-length') || '0', 10) || 0;
      var enc = '';
      try { enc = String(r.headers.get('content-encoding') || '').toLowerCase(); } catch (e) {}
      if (enc && enc !== 'identity') total = 0;
      var checked = false;
      function checkFirst(u8) {
        if (checked) return;
        checked = true;
        if (looksLikeTextBody(u8)) {
          throw new Error('服务器返回的是网页/文本，不是视频 —— 链接可能已过期，请重新扫描后再试');
        }
      }
      function finishSize(loaded) {
        if (total > 0 && loaded < total) {
          throw new Error('下载不完整：应有 ' + total + ' 字节，实际 ' + loaded + ' 字节 —— 链接可能已过期');
        }
        return loaded;
      }
      if (!r.body || !r.body.getReader) {
        return r.arrayBuffer().then(function (ab) {
          var u8 = new Uint8Array(ab);
          checkFirst(u8);
          sink.write(u8);
          onProgress(ab.byteLength, ab.byteLength);
          return finishSize(ab.byteLength);
        });
      }
      var reader = r.body.getReader();
      var loaded = 0;
      function pump() {
        return reader.read().then(function (res) {
          if (res.done) return finishSize(loaded);
          checkFirst(res.value);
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

  // ---- 抖音单文件 + 分离音频轨的合并 ----
  //
  // 实测：抖音 feed 的 play_addr 单文件可能只有画面没有声音 —— 播放器实际放的是
  // 分离轨（media-video-hvc1 + media-audio-und-mp）。页面上抓到同一条视频的音频轨后，
  // 两条一起下：先看单文件自己有没有音轨，有就原样保存（不重复混音），没有才用
  // MediaMuxer 把音频轨合进去（不重新编码）。
  function memorySink() {
    var parts = [];
    var total = 0;
    return {
      write: function (u8) { parts.push(u8); total += u8.length; },
      close: function () { return Promise.resolve(total); },
      size: function () { return total; },
      toArrayBuffer: function () {
        var out = new Uint8Array(total);
        var off = 0;
        for (var i = 0; i < parts.length; i++) {
          out.set(parts[i], off);
          off += parts[i].length;
        }
        return out.buffer;
      }
    };
  }

  function mp4CheckRef() {
    if (typeof Mp4Check !== 'undefined') return Mp4Check;
    if (typeof require === 'function') {
      try { return require('../content/mp4-check.js'); } catch (e) {}
    }
    return null;
  }

  function muxerRef() {
    if (typeof window !== 'undefined' && window.MediaMuxer) return window.MediaMuxer;
    if (typeof MediaMuxer !== 'undefined') return MediaMuxer;
    if (typeof require === 'function') {
      try { return require('../content/muxer.js'); } catch (e) {}
    }
    return null;
  }

  function bufferTracks(buf) {
    var chk = mp4CheckRef();
    if (!chk || typeof chk.validate !== 'function') return null;
    try {
      var r = chk.validate(buf);
      return (r && r.tracks) || [];
    } catch (e) { return null; }
  }

  function trackDurationMs(tracks, kind) {
    if (!tracks) return 0;
    var max = 0;
    for (var i = 0; i < tracks.length; i++) {
      var t = tracks[i];
      if (t && t.kind === kind && t.durationMs > max) max = t.durationMs;
    }
    return max;
  }

  // 音画时长差太多就不合并（合出来是错位的片子）。返回空串表示可以合。
  function mergeDurationProblem(vDurMs, aDurMs) {
    if (!(vDurMs > 0) || !(aDurMs > 0)) return '';
    var diff = Math.abs(vDurMs - aDurMs);
    if (diff <= Math.max(3000, vDurMs * 0.1)) return '';
    return '音频轨与视频时长不一致（视频 ' + Math.round(vDurMs / 1000) + ' 秒，音频 ' +
      Math.round(aDurMs / 1000) + ' 秒），已取消合并 —— 请重新扫描后再试';
  }

  function mergeTracks(task, sink, progress, signal, checkCancel) {
    progress = progress || function () {};
    checkCancel = checkCancel || function () {};
    var vs = memorySink();
    progress(2, '下载视频流…');
    return fetchToSink(task.url, vs, function (loaded, total) {
      var d = total || task.expectedSize || 0;
      progress(d ? 2 + Math.min(56, (loaded / d) * 56) : 10, '下载视频流…', { loaded: loaded, total: total });
    }, signal).then(function () {
      checkCancel();
      var vBuf = vs.toArrayBuffer();
      var vTracks = bufferTracks(vBuf);
      var hasAudio = !!(vTracks && vTracks.some(function (t) { return t && t.kind === 'audio'; }));
      if (hasAudio || !task.audioUrl) {
        // 单文件自带声音（或没有可补的音频轨）：原样保存，别再叠一条音轨
        return { buffer: vBuf, ext: 'mp4', mime: 'video/mp4', skipped: 0, merged: false };
      }
      var as = memorySink();
      progress(58, '下载音频流…');
      return fetchToSink(task.audioUrl, as, function (loaded, total) {
        var d = total || task.audioSize || 0;
        progress(d ? 58 + Math.min(16, (loaded / d) * 16) : 64, '下载音频流…', { loaded: loaded, total: total });
      }, signal).then(function () {
        checkCancel();
        var aBuf = as.toArrayBuffer();
        var aTracks = bufferTracks(aBuf);
        if (aTracks && !aTracks.some(function (t) { return t && t.kind === 'audio'; })) {
          throw new Error('音频流里没有音频轨道 —— 链接可能已过期，请重新扫描后再试');
        }
        var problem = mergeDurationProblem(trackDurationMs(vTracks, 'video'), trackDurationMs(aTracks, 'audio'));
        if (problem) throw new Error(problem);
        var muxer = muxerRef();
        if (!muxer || typeof muxer.merge !== 'function' || !muxer.isSupported()) {
          throw new Error('合成模块未加载，无法合并音视频');
        }
        progress(78, '正在合并音视频（不重新编码）…');
        return muxer.merge(vBuf, aBuf, function (p) {
          progress(78 + Math.min(18, ((p || 0) / 100) * 18), '正在合并音视频…');
        }).then(function (out) {
          return {
            buffer: out.buffer,
            ext: out.ext || 'mp4',
            mime: out.mime || 'video/mp4',
            skipped: 0,
            merged: true
          };
        });
      });
    }).then(function (res) {
      var u8 = res.buffer instanceof Uint8Array ? res.buffer : new Uint8Array(res.buffer);
      if (!u8.length) throw new Error('合并结果为空（0 字节）');
      sink.write(u8);
      return { size: u8.length, ext: res.ext || 'mp4', mime: res.mime || 'video/mp4', skipped: 0, merged: !!res.merged };
    });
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
  function saveBlobUrl(blobUrl, filename, saveOpts) {
    saveOpts = saveOpts || {};
    var targetName = applySubdir(filename, saveOpts.subdir);
    // 告诉后台：接下来的 onCreated 是扩展自己的保存（chrome.downloads 或 anchor 兜底），
    // 别把它误配给页面内任务（B站/抖音）的保存监视
    function notify(action) {
      try { chrome.runtime.sendMessage({ action: action, filename: targetName }).catch(function () {}); } catch (e) {}
    }
    function done(r) { notify('internalSaveEnd'); return r; }
    notify('internalSaveBegin');
    var chain;
    // 1) offscreen 文档里直接调 chrome.downloads（blob URL 是这里创建的，同上下文最稳）
    if (chrome.downloads && chrome.downloads.download) {
      chain = downloadViaApi(blobUrl, targetName, !!saveOpts.askSaveLocation).then(function (r) {
        if (r.cancelled) return { ok: false, cancelled: true, error: r.error };
        if (!r.ok) return saveViaAnchor(blobUrl, filename);
        // downloads.download 只代表"下载已创建" —— 实测会出现文件 0 字节。
        // 等它跑完查一次字节数：0 字节就换 <a download> 再来一次。
        return verifyDownload(r.downloadId).then(function (v) {
          if (v.cancelled) return { ok: false, cancelled: true, error: v.error || 'USER_CANCELED' };
          return v.ok ? r : saveViaAnchor(blobUrl, filename);
        });
      });
    } else {
      chain = saveViaAnchor(blobUrl, filename).then(function (a) { return a.ok ? a : saveViaBg(blobUrl, targetName); });
    }
    return chain.then(done, function (e) { notify('internalSaveEnd'); throw e; });
  }

  function downloadViaApi(blobUrl, filename, askSaveLocation) {
    return new Promise(function (resolve) {
      try {
        chrome.downloads.download({
          url: blobUrl, filename: filename || '', conflictAction: 'uniquify',
          saveAs: !!askSaveLocation
        }, function (downloadId) {
          var err = chrome.runtime.lastError;
          if (err || downloadId === undefined || downloadId < 0) {
            var msg = (err && err.message) || 'downloads.download 失败';
            resolve({ ok: false, cancelled: isUserCancelError(msg), error: msg });
          } else {
            resolve({ ok: true, via: 'downloads', downloadId: downloadId });
          }
        });
      } catch (e) { resolve({ ok: false, error: String(e && e.message || e) }); }
    });
  }

  // 等下载落盘，看它到底有没有拿到字节。返回 { ok, cancelled, error }
  function verifyDownload(id) {
    return new Promise(function (resolve) {
      var tries = 0;
      function check() {
        tries++;
        try {
          chrome.downloads.search({ id: id }, function (list) {
            var d = list && list[0];
            if (!d) {
              if (tries < 6) { setTimeout(check, 300); return; }
              return resolve({ ok: false });
            }
            if (d.state === 'complete') {
              return resolve({ ok: (d.totalBytes || 0) > 0 || (d.fileSize || 0) > 0 });
            }
            if (d.state === 'interrupted') {
              var cancelled = isUserCancelError(d.error) || /USER_CANCEL/i.test(String(d.error || ''));
              return resolve({ ok: false, cancelled: cancelled, error: d.error || '' });
            }
            if (tries >= 8) return resolve({ ok: true });   // 还在下（大文件）—— 认为没问题
            setTimeout(check, 300);
          });
        } catch (e) { resolve({ ok: true }); }
      }
      setTimeout(check, 400);
    });
  }

  // 2) 在 offscreen 文档里用 <a download> 点一下（和内容脚本那条路一样）
  function saveViaAnchor(blobUrl, filename) {
    return new Promise(function (resolve) {
      try {
        var a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename || 'media';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { try { document.body.removeChild(a); } catch (e) {} }, 60000);
        resolve({ ok: true, via: 'anchor' });
      } catch (e) { resolve({ ok: false, error: String(e && e.message || e) }); }
    });
  }

  // 3) 兜底：交给后台 chrome.downloads
  function saveViaBg(blobUrl, filename) {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage({ action: 'queueSave', url: blobUrl, filename: filename }, function (resp) {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          resolve({ ok: false, error: (resp && resp.error) || '保存失败' });
        } else {
          resolve({ ok: true, via: 'bg-downloads' });
        }
      });
    });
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
    function progress(pct, label, stats) {
      checkCancel();
      if (stats) {
        if (typeof stats.loaded === 'number') loaded = stats.loaded;
        if (typeof stats.total === 'number' && stats.total > 0) total = stats.total;
        meter.update(loaded);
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
      if (task.kind === 'merge') {
        // 抖音单文件（可能只有画面）+ 分离音频轨：先检查再决定要不要合并
        return mergeTracks(task, sink, progress, ctrl && ctrl.signal, checkCancel);
      }
      if (task.kind === 'hls') {
        if (!window.HlsHandler) throw new Error('HLS 模块未加载');
        return window.HlsHandler.processPlaylist(task.url, {
          fetchText: function (u) { return fetchText(u, ctrl && ctrl.signal); },
          fetchBuffer: function (u, o) { return fetchBuffer(u, o, ctrl && ctrl.signal); },
          sink: sink,
          isCancelled: isCancelled
        }, progress);
      }
      // raw
      return fetchToSink(task.url, sink, function (loadedNow, totalNow) {
        var denom = totalNow || task.expectedSize || 0;
        var pct = denom ? (loadedNow / denom) * 100 : 0;
        progress(Math.min(98, pct), '下载中…', { loaded: loadedNow, total: totalNow });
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
        var blobUrl = URL.createObjectURL(file);
        return readSaveOptions().then(function (saveOpts) {
          return saveBlobUrl(blobUrl, filename, saveOpts);
        }).then(function (sr) {
          if (sr.cancelled) {
            // 用户取消了保存位置选择：成品留在 OPFS，任务转「待保存」，可重新保存，不用重下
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
          return { ok: true, filename: filename, skipped: (out && out.skipped) || 0, fileSize: fileSize, via: sr.via, buildMode: finalBuildMode };
        });
      });
    }).then(function (r) {
      if (activeTask === me) activeTask = null;
      post({
        action: 'queueDone', taskId: id, ok: true,
        filename: r.filename, skipped: r.skipped || 0,
        fileSize: r.fileSize || 0, via: r.via || '', buildMode: r.buildMode || ''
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
      fetchToSink: fetchToSink, looksLikeTextBody: looksLikeTextBody,
      mergeTracks: mergeTracks, mergeDurationProblem: mergeDurationProblem,
      createRateMeter: createRateMeter, isUserCancelError: isUserCancelError,
      normalizeSubdir: normalizeSubdir, applySubdir: applySubdir
    };
  }
})();
