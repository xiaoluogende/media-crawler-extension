// HlsHandler — HLS (.m3u8) playlist processor.
// Pure data module (no chrome.* / DOM deps beyond crypto.subtle), unit-testable in Node.
//  - parses master + media playlists (variants, EXT-X-MAP, byte ranges, AES-128, discontinuity)
//  - downloads all segments concurrently via an injected fetch implementation
//  - assembles MPEG-TS segments via MCTS (mpegts.js TSDemuxer/MP4Remuxer) into fMP4
//  - assembles fMP4 (CMAF) segments directly
//  - muxes video+audio into one complete MP4 via MediaMuxer
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HlsHandler = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MCTSRef = (typeof MCTS !== 'undefined') ? MCTS
    : (typeof require === 'function') ? require('../vendor/mcts.js') : null;
  var MediaMuxerRef = (typeof MediaMuxer !== 'undefined') ? MediaMuxer
    : (typeof require === 'function') ? require('./muxer.js') : null;

  function getSubtle() {
    try {
      if (typeof crypto !== 'undefined' && crypto.subtle) return crypto.subtle;
      if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
        return globalThis.crypto.subtle;
      }
    } catch (e) {}
    return null;
  }

  // 用户点了「取消」：带 cancelled 标记的错误一路抛到调用方（offscreen 据此把任务
  // 标成「已取消」而不是「失败」）。分片下载的 catch 见到这个标记必须立刻上抛 ——
  // 不能被当成缺片跳过，也不能再重试。
  function cancelError() {
    var e = new Error('已取消');
    e.cancelled = true;
    return e;
  }

  // ---------------------------------------------------------------
  // Playlist parsing
  // ---------------------------------------------------------------
  function unquote(s) {
    s = String(s || '').trim();
    if (s.charAt(0) === '"') return s.replace(/^"|"$/g, '');
    return s;
  }

  // Parse attribute list of a tag, e.g. BANDWIDTH=1280000,CODECS="avc1,mp4a"
  function parseAttrs(line) {
    var out = {};
    var re = /([A-Z0-9-]+)=(?:"([^"]*)"|([^,]+))/g;
    var m;
    while ((m = re.exec(line)) !== null) {
      out[m[1]] = m[2] !== undefined ? m[2] : m[3].trim();
    }
    return out;
  }

  function looksLikeMaster(text) {
    return /#EXT-X-STREAM-INF/i.test(text);
  }

  function parseMaster(text, baseUrl) {
    var variants = [];
    var audios = [];
    var lines = text.split(/\r?\n/);
    var pending = null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (line.indexOf('#EXT-X-STREAM-INF') === 0) {
        var a = parseAttrs(line.substring(line.indexOf(':') + 1));
        var res = null;
        if (a.RESOLUTION) {
          var rp = a.RESOLUTION.toLowerCase().split('x');
          res = { w: parseInt(rp[0], 10) || 0, h: parseInt(rp[1], 10) || 0 };
        }
        pending = {
          uri: '',
          bandwidth: parseInt(a.BANDWIDTH || '0', 10) || 0,
          resolution: res,
          codecs: a.CODECS || '',
          audioGroup: a.AUDIO || '',
          videoGroup: a.VIDEO || ''
        };
      } else if (line.indexOf('#EXT-X-MEDIA') === 0) {
        var ma = parseAttrs(line.substring(line.indexOf(':') + 1));
        if (ma.TYPE === 'AUDIO' && ma.URI) {
          audios.push({
            groupId: ma['GROUP-ID'] || '',
            name: ma.NAME || '',
            isDefault: /YES/i.test(ma.DEFAULT || ''),
            autoSelect: /YES/i.test(ma['AUTOSELECT'] || ''),
            channels: ma.CHANNELS || '',
            uri: new URL(ma.URI, baseUrl).href
          });
        }
      } else if (line && line.charAt(0) !== '#') {
        if (pending) {
          pending.uri = new URL(line, baseUrl).href;
          variants.push(pending);
          pending = null;
        }
      }
    }
    return { variants: variants, audios: audios };
  }

  function parseByteRange(v) {
    // 1024@0  (length@offset); offset may be omitted (continues previous range)
    var parts = v.split('@');
    var length = parseInt(parts[0], 10);
    var start = parts.length > 1 ? parseInt(parts[1], 10) : null;
    return { start: start, length: length, lastEnd: 0 };
  }

  function parseMediaPlaylist(text, baseUrl) {
    var result = {
      endlist: false,
      targetDuration: 0,
      map: null,
      segments: [],
      container: 'ts'
    };
    var lines = text.split(/\r?\n/);
    var segments = [];
    var map = null;
    var currentKey = null;
    var discontinuous = false;
    var mediaSequence = 0;
    var endlist = false;
    var targetDuration = 0;
    var pendingDuration = null;
    var pendingRange = null;
    var lastRange = null;
    var seqIndex = 0;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;

      if (line.indexOf('#EXT-X-TARGETDURATION') === 0) {
        targetDuration = parseFloat(line.split(':')[1]) || 0;
      } else if (line.indexOf('#EXT-X-MEDIA-SEQUENCE') === 0) {
        mediaSequence = parseInt(line.split(':')[1], 10) || 0;
      } else if (line.indexOf('#EXT-X-ENDLIST') === 0) {
        endlist = true;
      } else if (line.indexOf('#EXT-X-DISCONTINUITY') === 0) {
        discontinuous = true;
      } else if (line.indexOf('#EXT-X-KEY') === 0) {
        var ka = parseAttrs(line.substring(line.indexOf(':') + 1));
        var method = (ka.METHOD || 'NONE').toUpperCase();
        if (method === 'NONE') {
          currentKey = null;
        } else if (method === 'AES-128') {
          currentKey = { method: method, uri: new URL(ka.URI, baseUrl).href, iv: ka.IV || null };
        } else {
          throw new Error('不支持的加密方式：' + method + '（仅支持 AES-128）');
        }
      } else if (line.indexOf('#EXT-X-MAP') === 0) {
        var ma = parseAttrs(line.substring(line.indexOf(':') + 1));
        map = { uri: new URL(ma.URI, baseUrl).href, range: ma.BYTERANGE ? parseByteRange(ma.BYTERANGE) : null };
      } else if (line.indexOf('#EXT-X-BYTERANGE') === 0) {
        pendingRange = parseByteRange(line.substring(line.indexOf(':') + 1));
      } else if (line.indexOf('#EXTINF') === 0) {
        pendingDuration = parseFloat(line.split(':')[1]) || 0;
      } else if (line.charAt(0) !== '#') {
        var range = pendingRange;
        if (range && range.start === null) {
          range.start = lastRange ? lastRange.start + lastRange.length : 0;
        }
        segments.push({
          uri: new URL(line, baseUrl).href,
          duration: pendingDuration || targetDuration || 0,
          discontinuous: discontinuous,
          key: currentKey ? { method: currentKey.method, uri: currentKey.uri, iv: currentKey.iv } : null,
          range: range,
          sequence: mediaSequence + seqIndex,
          index: seqIndex
        });
        if (range) lastRange = range;
        pendingDuration = null;
        pendingRange = null;
        discontinuous = false;
        seqIndex++;
      }
    }

    result.endlist = endlist;
    result.targetDuration = targetDuration;
    result.map = map;
    result.segments = segments;
    result.container = map ? 'fmp4' : 'ts';
    return result;
  }

  // ---------------------------------------------------------------
  // AES-128 decryption
  // ---------------------------------------------------------------
  function sequenceIv(sequence) {
    var iv = new Uint8Array(16);
    var v = sequence >>> 0;
    iv[12] = (v >>> 24) & 0xff;
    iv[13] = (v >>> 16) & 0xff;
    iv[14] = (v >>> 8) & 0xff;
    iv[15] = v & 0xff;
    return iv;
  }

  function parseIv(ivAttr) {
    var hex = ivAttr.replace(/^0x/i, '').padStart(32, '0');
    var out = new Uint8Array(16);
    for (var i = 0; i < 16; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  function decryptAes128(buffer, keyBytes, ivBytes) {
    var subtle = getSubtle();
    if (!subtle) return Promise.reject(new Error('当前环境不支持 WebCrypto，无法解密 AES-128 视频'));
    return subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt'])
      .then(function (key) { return subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, key, buffer); });
  }

  // ---------------------------------------------------------------
  // Segment download
  // ---------------------------------------------------------------
  function rangeHeader(r) {
    if (!r) return null;
    var end = r.start + r.length - 1;
    return 'bytes=' + r.start + '-' + end;
  }

  // 单分片下载（含重试与 AES-128 解密）。downloadPlaylist 与分批下载共用。
  //
  // 长视频要下几千个分片，两个现实问题：
  //   - 签名地址会过期（CDN 的 token 有有效期）→ 后面全 403
  //   - 偶发超时 / 限流 → 3 次太紧
  // 所以：重试 4 次，退避 0.4s→1.6s；并且从第 2 次起，先**重新拉一次播放清单**
  // 拿到新地址再试（refresh 由 processPlaylist 提供）。
  // isCancelled（可选）：返回 true 表示用户已取消 —— 不再重试、不再拉下一个分片。
  function fetchOneSegment(seg, fetchBuffer, keyCache, attempt, refresh, isCancelled) {
    if (isCancelled && isCancelled()) return Promise.reject(cancelError());
    var opts = {};
    var rh = rangeHeader(seg.range);
    if (rh) opts.range = rh;
    return fetchBuffer(seg.uri, opts).then(function (buf) {
      if (isCancelled && isCancelled()) throw cancelError();
      if (!seg.key) return buf;
      var keyP = keyCache[seg.key.uri];
      if (!keyP) {
        keyP = keyCache[seg.key.uri] = fetchBuffer(seg.key.uri, {});
      }
      return keyP.then(function (keyBuf) {
        var iv = seg.key.iv ? parseIv(seg.key.iv) : sequenceIv(seg.sequence);
        return decryptAes128(buf, new Uint8Array(keyBuf), iv);
      });
    }).catch(function (err) {
      // 取消不是失败：不重试、不刷新清单，直接上抛
      if (err && err.cancelled) throw err;
      if (isCancelled && isCancelled()) throw cancelError();
      if (attempt >= 4) {
        throw new Error('分片下载失败：' + seg.uri.split('?')[0] + '（' + (err && err.message || err) + '）');
      }
      var wait = 400 * Math.pow(2, attempt);
      var retry = function () {
        return fetchOneSegment(seg, fetchBuffer, keyCache, attempt + 1, refresh, isCancelled);
      };
      if (refresh && attempt >= 1) {
        return new Promise(function (r) { setTimeout(r, wait); })
          .then(function () { if (isCancelled && isCancelled()) throw cancelError(); return refresh(seg); })
          .then(function (fresh) { if (fresh) seg = fresh; return retry(); })
          .catch(function (e) {
            if (e && e.cancelled) throw e;
            return retry();
          });
      }
      return new Promise(function (r) { setTimeout(r, wait); }).then(retry);
    });
  }

  // 播放清单的刷新器：按 sequence（优先）或 index 把旧分片映射到新清单里的分片。
  function makeRefresher(fetchText, playlistUrl) {
    return function (seg) {
      return fetchText(playlistUrl).then(function (text) {
        var np = parseMediaPlaylist(text, playlistUrl);
        var list = np.segments || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i].sequence === seg.sequence) return list[i];
        }
        if (typeof seg.index === 'number' && list[seg.index]) return list[seg.index];
        return null;
      });
    };
  }

  // 下载 [from, to) 这一段分片（并发 6），按顺序返回。
  function downloadRange(pl, from, to, fetchBuffer, keyCache, refresh, isCancelled) {
    var out = new Array(to - from);
    var cursor = from;
    function worker() {
      if (isCancelled && isCancelled()) return Promise.reject(cancelError());
      if (cursor >= to) return Promise.resolve();
      var idx = cursor++;
      return fetchOneSegment(pl.segments[idx], fetchBuffer, keyCache, 0, refresh, isCancelled).then(function (buf) {
        out[idx - from] = buf;
        return worker();
      }, function (err) {
        // 取消 → 整批立刻停，不能当成缺片继续下一个
        if (err && err.cancelled) throw err;
        if (isCancelled && isCancelled()) throw cancelError();
        // 一个分片彻底拿不到（比如 404 缺片）→ 记 null 继续，别让整个下载陪葬。
        // 缺太多会在 processPlaylist 里判失败（见 skipped 的处理）。
        out[idx - from] = null;
        out.skipped = (out.skipped || 0) + 1;
        return worker();
      });
    }
    var ws = [];
    var n = Math.min(6, to - from);
    for (var w = 0; w < n; w++) ws.push(worker());
    return Promise.all(ws).then(function () { return out; });
  }

  // 播放清单可预知的总字节数：只有所有分片（以及 EXT-X-MAP）都带 EXT-X-BYTERANGE
  // 时才算得出来。普通 m3u8 不写字节数，返回 0 —— 界面就只显示「已下载 X MB」，
  // 不拿码率去猜总大小（猜错了进度条和剩余时间都是假的）。
  function playlistTotalBytes(pl) {
    var segs = (pl && pl.segments) || [];
    if (!segs.length) return 0;
    var sum = 0;
    for (var i = 0; i < segs.length; i++) {
      if (!segs[i].range || !segs[i].range.length) return 0;
      sum += segs[i].range.length;
    }
    if (pl.map && pl.map.range && pl.map.range.length) sum += pl.map.range.length;
    return sum;
  }

  // 分批下载：每批下载完立刻交给 onBatch（转封装），然后这批分片就可以被回收。
  // 长视频（几千个分片）全堆在内存里是之前卡死的根因之一 —— 见 processPlaylist。
  //
  // onProgress(percent, label, stats)：stats = { loaded, total }（字节）。
  // 第三个参数是后加的，老调用方只接两个参数也不受影响。
  function downloadBatched(pl, fetchBuffer, keyCache, onProgress, startPct, endPct, onBatch, batchSize, refresh, isCancelled) {
    var total = pl.segments.length;
    var bytesTotal = playlistTotalBytes(pl);
    var bytesLoaded = 0;
    var done = 0;
    var skipped = 0;
    var BATCH = batchSize || 24;
    function report() {
      if (isCancelled && isCancelled()) throw cancelError();
      var p = startPct + (done / total) * (endPct - startPct);
      onProgress && onProgress(p, '下载分片（' + done + '/' + total + '）',
        { loaded: bytesLoaded, total: bytesTotal });
    }
    report();
    var chain = Promise.resolve();
    for (var s = 0; s < total; s += BATCH) {
      (function (from, to) {
        chain = chain.then(function () {
          if (isCancelled && isCancelled()) throw cancelError();
          return downloadRange(pl, from, to, fetchBuffer, keyCache, refresh, isCancelled).then(function (bufs) {
            if (isCancelled && isCancelled()) throw cancelError();
            done += bufs.length;
            if (bufs.skipped) skipped += bufs.skipped;
            // 字节数只统计真正拿到的分片（缺片是 null，不能算进去）
            for (var bi = 0; bi < bufs.length; bi++) {
              if (bufs[bi] && bufs[bi].byteLength) bytesLoaded += bufs[bi].byteLength;
            }
            report();
            var ok = bufs.filter(function (b) { return b; });
            if (ok.length) onBatch(ok);
          });
        });
      })(s, Math.min(total, s + BATCH));
    }
    return chain.then(function () { return skipped; });
  }

  function downloadPlaylist(pl, fetchBuffer, keyCache, onProgress, startPct, endPct, refresh, isCancelled) {
    var total = pl.segments.length;
    var bytesTotal = playlistTotalBytes(pl);
    var bytesLoaded = 0;
    var done = 0;
    var skipped = 0;
    var results = new Array(total);
    var CONCURRENCY = 6;
    var cursor = 0;

    function report(label) {
      if (isCancelled && isCancelled()) throw cancelError();
      var pct = startPct + (done / total) * (endPct - startPct);
      onProgress && onProgress(pct, label + '（' + done + '/' + total + '）',
        { loaded: bytesLoaded, total: bytesTotal });
    }


    function worker() {
      if (isCancelled && isCancelled()) return Promise.reject(cancelError());
      if (cursor >= total) return Promise.resolve();
      var idx = cursor++;
      var seg = pl.segments[idx];
      return fetchOneSegment(seg, fetchBuffer, keyCache, 0, refresh, isCancelled).then(function (buf) {
        results[idx] = buf;
        if (buf && buf.byteLength) bytesLoaded += buf.byteLength;
        done++;
        report(seg.key ? '下载并解密分片' : '下载分片');
        return worker();
      }, function (err) {
        if (err && err.cancelled) throw err;
        if (isCancelled && isCancelled()) throw cancelError();
        results[idx] = null;
        done++;
        skipped++;
        report(seg.key ? '下载并解密分片' : '下载分片');
        return worker();
      });
    }

    var workers = [];
    for (var w = 0; w < Math.min(CONCURRENCY, total || 1); w++) workers.push(worker());
    report('准备下载分片');
    return Promise.all(workers).then(function () {
      results.skipped = skipped;
      return results;
    });
  }

  // ---------------------------------------------------------------
  // Buffer assembly
  // ---------------------------------------------------------------
  function concatBuffers(buffers) {
    var total = 0;
    for (var i = 0; i < buffers.length; i++) total += buffers[i].byteLength;
    var out = new Uint8Array(total);
    var off = 0;
    for (var j = 0; j < buffers.length; j++) {
      out.set(new Uint8Array(buffers[j]), off);
      off += buffers[j].byteLength;
    }
    return out.buffer;
  }

  // Strip leading styp/ftyp boxes from an fMP4 media segment.
  function stripStyp(ab) {
    var u8 = new Uint8Array(ab);
    var dv = new DataView(ab);
    var off = 0;
    while (off + 8 <= u8.length) {
      var type = String.fromCharCode(u8[off + 4], u8[off + 5], u8[off + 6], u8[off + 7]);
      if (type !== 'styp' && type !== 'ftyp') break;
      var size = dv.getUint32(off);
      if (size === 1 || size === 0 || size < 8) break;
      off += size;
    }
    return ab.slice(off);
  }

  function assembleFmp4(pl, initBuf, segBufs) {
    var parts = [];
    if (initBuf) parts.push(initBuf);
    segBufs.forEach(function (b) { parts.push(stripStyp(b)); });
    return concatBuffers(parts);
  }

  // Feed MPEG-TS segments through mpegts.js demuxer/remuxer, returning per-type fMP4.
  // TS 转封装器：可以边下载边喂（push），不必先把所有分片堆在内存里。
  // 长视频（几千个分片）全量堆着是之前卡死的根因之一 —— 分片本身比输出还大
  // （TS 有 188 字节包开销），全量下载完再转封装，峰值要多占一整份分片数据。
  function createTsTransmuxer() {
    var M = (MCTSRef && (MCTSRef.default || MCTSRef)) || MCTSRef;
    if (!M || !M.TSDemuxer || !M.MP4Remuxer) throw new Error('TS 转封装模块未加载');
    var TSDemuxer = M.TSDemuxer;
    var MP4Remuxer = M.MP4Remuxer;

    var inits = { video: null, audio: null };
    var medias = { video: [], audio: [] };
    var demuxer = null, remuxer = null, count = 0;

    return {
      push: function (buf) {
        if (count === 0) {
          var probe = TSDemuxer.probe(buf);
          if (!probe.match) throw new Error('TS 数据识别失败（未找到 MPEG-TS 同步字节）');
          demuxer = new TSDemuxer(probe, {});
          remuxer = new MP4Remuxer({});
          remuxer.bindDataSource(demuxer);
          demuxer.onError = function (type, info) { throw new Error('TS 解封装错误：' + type + ' ' + info); };
          demuxer.onMediaInfo = function () {};
          remuxer.onInitSegment = function (type, seg) { if (!inits[type]) inits[type] = seg.data; };
          remuxer.onMediaSegment = function (type, seg) { medias[type].push(seg.data); };
          demuxer.parseChunks(buf, 0);
        } else {
          remuxer.insertDiscontinuity();
          demuxer.resetMediaInfo();
          demuxer.parseChunks(buf, 0);
        }
        remuxer.flushStashedSamples();
        count++;
      },
      finish: function () {
        // 返回 {init, frags} 而不是拼成一整块：拼接要多占一整份内存，而样本视图
        // 直接指回各自的分片缓冲区就够了（见 muxer.js 的 parseFragInput）。
        var out = {};
        if (inits.video && medias.video.length) out.video = { init: inits.video, frags: medias.video };
        if (inits.audio && medias.audio.length) out.audio = { init: inits.audio, frags: medias.audio };
        if (!out.video && !out.audio) throw new Error('TS 分片里没有解析出音视频轨道');
        return out;
      }
    };
  }

  function transmuxTs(segBufs) {
    var tx = createTsTransmuxer();
    for (var i = 0; i < segBufs.length; i++) tx.push(segBufs[i]);
    return tx.finish();
  }

  // prepare() 的产物 → 可合并的形态。
  //   fMP4: {init, frags} → 探一下轨道（combined 直接透传）
  //   TS  : {video:{init,frags}, audio:{...}} → 原样返回（样本由 muxer 零拷贝解析）
  function buildRendition(pl, prep) {
    if (pl.container === 'fmp4') {
      var input = (prep && prep.frags) ? prep : { init: prep && prep.init, frags: prep && prep.frags };
      if (!input.init) {
        // 没有 EXT-X-MAP：只能拼起来交给 MP4Box（罕见写法）
        var combined = concatBuffers((input.frags || []).map(function (b) { return b; }));
        return MediaMuxerRef.probe(combined).then(function (info) {
          return { combined: combined, tracks: info.tracks, hasVideo: info.hasVideo, hasAudio: info.hasAudio };
        });
      }
      return MediaMuxerRef.probe(input).then(function (info) {
        return { combined: input, tracks: info.tracks, hasVideo: info.hasVideo, hasAudio: info.hasAudio };
      });
    }
    return Promise.resolve({
      video: prep.video || null,
      audio: prep.audio || null,
      hasVideo: !!prep.video,
      hasAudio: !!prep.audio
    });
  }

  function pickVariant(master) {
    var vs = master.variants.slice();
    if (!vs.length) return null;
    vs.sort(function (a, b) {
      var ra = a.resolution ? a.resolution.h * a.resolution.w : 0;
      var rb = b.resolution ? b.resolution.h * b.resolution.w : 0;
      if (rb !== ra) return rb - ra;
      return b.bandwidth - a.bandwidth;
    });
    return vs[0];
  }

  function pickAudio(master, groupId) {
    var list = master.audios.filter(function (a) { return a.groupId === groupId; });
    if (!list.length) return null;
    var def = list.filter(function (a) { return a.isDefault; })[0];
    return def || list[0];
  }

  // ---------------------------------------------------------------
  // Main entry
  // deps: { fetchText(url) -> Promise<string>, fetchBuffer(url, {range}) -> Promise<ArrayBuffer> }
  // onProgress: fn(percent 0..100, label)
  // ---------------------------------------------------------------
  function processPlaylist(playlistUrl, deps, onProgress) {
    if (!MediaMuxerRef || !MediaMuxerRef.isSupported()) {
      return Promise.reject(new Error('合成模块未加载'));
    }
    var fetchText = deps.fetchText;
    var fetchBuffer = deps.fetchBuffer;
    // 可选的输出接收器：给了就边合成边写出去（大文件不会撑爆内存）
    var sink = deps.sink || null;
    var keyCache = {};
    // 可选的取消判据：offscreen 里用户点了「取消」就返回 true。
    // 每个分片、每批分片、每次进度回调都会检查 —— 一取消就抛 cancelError 往上走。
    var isCancelled = (deps && typeof deps.isCancelled === 'function') ? deps.isCancelled : null;
    function checkCancel() { if (isCancelled && isCancelled()) throw cancelError(); }

    // 整个任务累计的下载字节数。分两条轨（视频 + 音频）时，各自的分片进度从 0 重新
    // 计数，所以 prepare 里要把「前一条轨已下载的字节」加回来，否则进度里的已下载量
    // 会在切到音轨时突然归零。
    var stats = { loaded: 0, total: 0 };
    function pct(p, l) {
      checkCancel();
      onProgress && onProgress(Math.max(0, Math.min(100, p)), l,
        { loaded: stats.loaded, total: stats.total });
    }
    var totalSkipped = 0;

    pct(2, '正在读取播放清单…');
    return fetchText(playlistUrl).then(function (masterText) {
      var variantUrl = playlistUrl;
      var audioUrl = null;
      var master = null;

      if (looksLikeMaster(masterText)) {
        master = parseMaster(masterText, playlistUrl);
        var v = pickVariant(master);
        if (!v) throw new Error('主清单中没有可用的清晰度');
        variantUrl = v.uri;
        pct(5, '已选择最高清晰度（' + (v.resolution ? v.resolution.h + 'P' : v.bandwidth + 'bps') + '）');
        if (v.audioGroup) {
          var ar = pickAudio(master, v.audioGroup);
          if (ar && ar.uri) audioUrl = ar.uri;
        }
      }

      return fetchText(variantUrl).then(function (mediaText) {
        var pl = parseMediaPlaylist(mediaText, variantUrl);
        if (!pl.segments.length) throw new Error('清单中没有分片');
        if (!pl.endlist) throw new Error('直播流（未结束的 HLS 清单）暂不支持下载');
        pct(8, '共 ' + pl.segments.length + ' 个分片，开始下载…');

        var audioPlPromise = null;
        if (audioUrl) {
          audioPlPromise = fetchText(audioUrl).then(function (t) {
            return parseMediaPlaylist(t, audioUrl);
          });
        }

        function fetchInit(mp) {
          if (!mp.map) return Promise.resolve(null);
          var opts = {};
          var rh = rangeHeader(mp.map.range);
          if (rh) opts.range = rh;
          return fetchBuffer(mp.map.uri, opts);
        }

        // 取一个播放列表的「可封装输入」：
        //   TS  → 边下载边转封装，每批 24 个分片，喂完就丢（峰值只留输出）
        //   fMP4→ 整批下载（分片本身就是输出），配 EXT-X-MAP 的 init
        function prepare(mp, initBuf, sPct, ePct, refresh) {
          var baseLoaded = stats.loaded;   // 前一条轨（比如视频）已经下了多少字节
          function track(p, l, s) {
            if (s && typeof s.loaded === 'number') stats.loaded = baseLoaded + s.loaded;
            pct(p, l);
          }
          if (mp.container === 'ts') {
            var tx = createTsTransmuxer();
            return downloadBatched(mp, fetchBuffer, keyCache, track, sPct, ePct, function (bufs) {
              checkCancel();
              for (var i = 0; i < bufs.length; i++) tx.push(bufs[i]);
            }, 24, refresh, isCancelled).then(function (skipped) {
              var res = tx.finish();
              res.skipped = skipped || 0;
              return res;
            });
          }
          return downloadPlaylist(mp, fetchBuffer, keyCache, track, sPct, ePct, refresh, isCancelled).then(function (segs) {
            return { init: initBuf, frags: segs.filter(function (b) { return b; }), skipped: segs.skipped || 0 };
          });
        }

        // 地址过期时的刷新器：重新拉媒体播放清单，按 sequence 对上号
        var mainRefresh = makeRefresher(fetchText, variantUrl);
        var audioRefresh = audioUrl ? makeRefresher(fetchText, audioUrl) : null;

        var audioPl = null;
        return Promise.resolve(audioPlPromise).then(function (ap) {
          checkCancel();
          audioPl = ap;
          // 总大小：两条轨的字节数都已知时才给（只有一条视频轨时看视频轨自己）。
          // 缺一条就写 0，宁可只显示「已下载」，也不给一个少算了一半的总数。
          var mainBytes = playlistTotalBytes(pl);
          var audioBytes = audioPl ? playlistTotalBytes(audioPl) : 0;
          stats.total = (mainBytes && (!audioPl || audioBytes)) ? mainBytes + audioBytes : 0;
          return fetchInit(pl);
        }).then(function (mainInit) {
          return prepare(pl, mainInit, 10, 70, mainRefresh).then(function (mainPrep) {
            if (!audioPl) return { main: mainPrep, audio: null };
            return fetchInit(audioPl).then(function (ai) {
              return prepare(audioPl, ai, 40, 70, audioRefresh).then(function (audioPrep) {
                return { main: mainPrep, audio: audioPrep };
              });
            });
          });
        }).then(function (preps) {
          checkCancel();
          // 缺片：少数就跳过继续（第三方 HLS 源常有缺片，不能为一片丢掉整部片）；
          // 缺太多（>30%）说明这个源本身是坏的，直接报错。
          var skipped = ((preps.main && preps.main.skipped) || 0) + ((preps.audio && preps.audio.skipped) || 0);
          var totalSegs = pl.segments.length + (audioPl ? audioPl.segments.length : 0);
          if (skipped > 0 && skipped / totalSegs > 0.3) {
            throw new Error('缺片太多：' + skipped + '/' + totalSegs + ' 个分片下载失败，无法合成');
          }
          totalSkipped = skipped;
          pct(78, skipped ? ('下载完成（缺 ' + skipped + ' 个分片，已跳过），正在转封装…') : '下载完成，正在转封装…');
          return buildRendition(pl, preps.main).then(function (main) {
            checkCancel();
            if (!preps.audio) return finalizeSingle(main, pl, function (p, label) {
              pct(78 + Math.max(0, Math.min(1, p / 100)) * 20, label || '正在封装…');
            }, sink);
            return buildRendition(audioPl, preps.audio).then(function (aud) {
              checkCancel();
              // merge() selects the video track from input 1 and audio from input 2
              var vBuf = main.combined || main.video;
              var aBuf = aud.combined || aud.audio;
              if (!vBuf || !aBuf) throw new Error('分离音视频轨缺失，无法合并');
              pct(90, '正在合并音视频…');
              return MediaMuxerRef.merge(vBuf, aBuf, function (p, label) {
                // 合并/封装可能很久（长视频）—— 把进度透出去，别让界面看着像死了
                pct(90 + Math.max(0, Math.min(1, p / 100)) * 9, label || '正在合并音视频…');
              }, sink);
            });
          });
        });
      });
    }).then(function (out) {
      checkCancel();
      if (out && typeof out === 'object' && totalSkipped) out.skipped = totalSkipped;
      pct(100, '完成');
      return out;
    });
  }

  function finalizeSingle(rendition, pl, onProgress, sink) {
    if (pl.container === 'fmp4') {
      if (rendition.hasVideo || rendition.hasAudio) {
        return MediaMuxerRef.remux(rendition.combined, onProgress, sink);
      }
      throw new Error('分片里没有可识别的音视频轨道');
    }
    // TS rendition
    if (rendition.video && rendition.audio) return MediaMuxerRef.merge(rendition.video, rendition.audio, onProgress, sink);
    if (rendition.video) return MediaMuxerRef.remux(rendition.video, onProgress, sink);
    if (rendition.audio) return MediaMuxerRef.remux(rendition.audio, onProgress, sink);
    throw new Error('分片里没有可识别的音视频轨道');
  }

  // One or more standalone MPEG-TS buffers -> complete MP4/M4A file
  function processTsSegments(segBufs) {
    if (!segBufs || !segBufs.length) return Promise.reject(new Error('没有 TS 数据'));
    var t = transmuxTs(segBufs);
    if (t.video && t.audio) return MediaMuxerRef.merge(t.video, t.audio);
    if (t.video) return MediaMuxerRef.remux(t.video);
    return MediaMuxerRef.remux(t.audio);
  }

  function isHlsUrl(url) {
    return /\.m3u8(\?|$)/i.test(url || '');
  }

  return {
    processPlaylist: processPlaylist,
    processTsSegments: processTsSegments,
    parseMaster: parseMaster,
    parseMediaPlaylist: parseMediaPlaylist,
    looksLikeMaster: looksLikeMaster,
    isHlsUrl: isHlsUrl,
    // exposed for tests
    _internals: {
      transmuxTs: transmuxTs,
      createTsTransmuxer: createTsTransmuxer,
      downloadBatched: downloadBatched,
      playlistTotalBytes: playlistTotalBytes,
      parseMediaPlaylist: parseMediaPlaylist,
      assembleFmp4: assembleFmp4,
      decryptAes128: decryptAes128,
      concatBuffers: concatBuffers,
      stripStyp: stripStyp
    }
  };
});
