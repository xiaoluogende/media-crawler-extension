// MediaMuxer — in-browser MP4 remux/mux built on MP4Box.js (UMD global `MP4Box`).
// Pure data module: no chrome.* / DOM dependencies, so it is unit-testable in Node.
// - probe(buffer): inspect track layout
// - remux(buffer): repackage a single audio/video fMP4/MP4 stream into a clean .mp4/.m4a
// - merge(videoBuffer, audioBuffer): mux separate DASH streams into one complete MP4
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MediaMuxer = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Resolve MP4Box: browser global (vendor/mp4box.min.js) or Node require
  var MP4BoxRef = (typeof MP4Box !== 'undefined') ? MP4Box
    : (typeof require === 'function') ? require('../vendor/mp4box.min.js') : null;

  // 浏览器里 mp4box.min.js 只把 createFile 挂到全局 MP4Box 上：
  //   var MP4Box={createFile:...}; exports.createFile = ...
  // 而 DataStream 是**顶层 var**（window.DataStream），不在 MP4Box 对象里。
  // 所以浏览器里 MP4Box.DataStream 是 undefined —— 之前 canWriteProgressive 永远
  // 返回 false，所有下载都退回了"一个样本一个 moof"的分片模式（实测 102,327 个 moof）。
  // Node 下 require 拿到的 exports 恰好有 DataStream，测试因此一直绿着。
  function getDataStream() {
    if (MP4BoxRef && MP4BoxRef.DataStream) return MP4BoxRef.DataStream;
    if (typeof DataStream !== 'undefined') return DataStream;
    return null;
  }

  var MOV_TIMESCALE = 600;
  var IDENTITY_MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
  var AUDIO_MATRIX = [0, 0, 0, 0, 0, 0, 0, 0, 0x40000000];
  // Codec config boxes worth carrying across to the output sample entry
  var CONFIG_BOX_TYPES = {
    avcC: 1, hvcC: 1, vpcC: 1, av1C: 1, esds: 1, dfLa: 1,
    pasp: 1, colr: 1, clap: 1, btrt: 1, fiel: 1
  };

  function toArrayBuffer(buf) {
    if (buf instanceof ArrayBuffer) return buf;
    if (ArrayBuffer.isView(buf)) {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    throw new Error('not a buffer');
  }

  function decodeLanguage(lang) {
    if (typeof lang === 'string') return lang || 'und';
    if (typeof lang === 'number' && lang > 0) {
      try {
        var c1 = ((lang >> 10) & 0x1f) + 0x60;
        var c2 = ((lang >> 5) & 0x1f) + 0x60;
        var c3 = (lang & 0x1f) + 0x60;
        return String.fromCharCode(c1, c2, c3);
      } catch (e) { return 'und'; }
    }
    return 'und';
  }

  // ===============================================================
  // 分片 MP4 的零拷贝取样（fMP4: moof + mdat）
  //
  // 为什么需要：MP4Box 的 extract 会给**每个样本**建一个 JS 对象（实测约 0.7KB/个）。
  // 一小时 1080p 视频约 20 万样本 → 光对象就 150MB+，再加上它把样本数据也复制一份。
  // 实测 1 小时的 HLS 下载（输出 49MB）存活堆内存 288MB（≈6×），按这个比例 1GB 的
  // 视频要 6GB —— 普通机器直接卡死 / OOM，用户看到的就是"最后的阶段一直没动静"。
  //
  // fMP4 的样本表其实很好读：moof → traf → tfhd/tfdt/trun，每个 trun 条目就是
  // 一个样本的 (duration, size, flags, composition offset)，数据位置 =
  // moof 起点 + data_offset。所以这里直接扫盒子，样本数据用 **subarray 视图**
  // 指回原缓冲区（零拷贝），每个样本只剩一个小对象。
  //
  // 只处理分片写法（含 moof）；不是分片（普通 MP4）或解析失败时返回 null，
  // 调用方退回 MP4Box 那条老路 —— 行为不变。
  // ===============================================================

  function fourcc(u8, o) {
    return String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
  }

  // 顶层盒子表。size==1 是 64 位长度；size==0 表示"到文件尾"。
  function scanTopLevel(ab) {
    var u8 = new Uint8Array(ab);
    var dv = new DataView(ab);
    var out = [];
    var off = 0;
    while (off + 8 <= u8.length) {
      var size = dv.getUint32(off);
      var type = fourcc(u8, off + 4);
      var hdr = 8;
      if (size === 1) {
        if (off + 16 > u8.length) break;
        size = Number(dv.getBigUint64(off + 8));
        hdr = 16;
      } else if (size === 0) {
        size = u8.length - off;
      }
      if (size < hdr || off + size > u8.length) break;
      out.push({ type: type, start: off, end: off + size, body: off + hdr });
      off += size;
    }
    return out;
  }

  // 一个 traf 里的样本 → samplesByTrack[trackId]。返回新增条数。
  function parseTraf(u8, dv, start, end, moofStart, samplesByTrack) {
    var p = start;
    var trackId = 0;
    var baseOffset = moofStart;   // default-base-is-moof：基准就是 moof 起点
    var defDur = 0, defSize = 0, defFlags = 0, defCto = 0;
    var baseDts = -1;
    var truns = [];

    while (p + 8 <= end) {
      var sz = dv.getUint32(p);
      var ty = fourcc(u8, p + 4);
      var hdr = 8;
      if (sz === 1) { sz = Number(dv.getBigUint64(p + 8)); hdr = 16; }
      if (sz < hdr || p + sz > end) break;
      var b = p + hdr;
      if (ty === 'tfhd') {
        var tfFlags = dv.getUint32(b) & 0xffffff;
        trackId = dv.getUint32(b + 4);
        var q = b + 8;
        if (tfFlags & 0x000001) { baseOffset = Number(dv.getBigUint64(q)); q += 8; }
        if (tfFlags & 0x000002) { q += 4; }                 // sample-description-index
        if (tfFlags & 0x000008) { defDur = dv.getUint32(q); q += 4; }
        if (tfFlags & 0x000010) { defSize = dv.getUint32(q); q += 4; }
        if (tfFlags & 0x000020) { defFlags = dv.getUint32(q); q += 4; }
      } else if (ty === 'tfdt') {
        var ver = u8[b];
        baseDts = ver === 1 ? Number(dv.getBigUint64(b + 4)) : dv.getUint32(b + 4);
      } else if (ty === 'trun') {
        truns.push(b);
      }
      p += sz;
    }

    if (!trackId || !samplesByTrack[trackId]) return 0;
    var list = samplesByTrack[trackId];
    var dts = baseDts >= 0 ? baseDts
      : (list.length ? list[list.length - 1].dts + list[list.length - 1].duration : 0);
    var added = 0;

    for (var ti = 0; ti < truns.length; ti++) {
      var tb = truns[ti];
      var tf = dv.getUint32(tb);
      var version = tf >>> 24;
      var flags = tf & 0xffffff;
      var count = dv.getUint32(tb + 4);
      var q2 = tb + 8;
      var dataOffset = 0;
      var firstFlags = 0;
      if (flags & 0x000001) { dataOffset = dv.getInt32(q2); q2 += 4; }
      if (flags & 0x000004) { firstFlags = dv.getUint32(q2); q2 += 4; }
      var pos = baseOffset + dataOffset;
      for (var i = 0; i < count; i++) {
        var dur, size, fl, cto;
        if (flags & 0x000100) { dur = dv.getUint32(q2); q2 += 4; } else dur = defDur;
        if (flags & 0x000200) { size = dv.getUint32(q2); q2 += 4; } else size = defSize;
        if (flags & 0x000400) { fl = dv.getUint32(q2); q2 += 4; }
        else fl = (i === 0 && (flags & 0x000004)) ? firstFlags : defFlags;
        if (flags & 0x000800) {
          cto = version === 1 ? dv.getInt32(q2) : dv.getUint32(q2);
          q2 += 4;
        } else cto = defCto;
        if (pos < 0 || pos + size > u8.length) break;
        list.push({
          data: u8.subarray(pos, pos + size),
          size: size,
          duration: dur,
          dts: dts,
          cts: dts + cto,
          is_sync: !(fl & 0x00010000)
        });
        pos += size;
        dts += dur;
        added++;
      }
    }
    return added;
  }

  function collectFragmentSamples(ab, boxes, info, into) {
    var u8 = new Uint8Array(ab);
    var dv = new DataView(ab);
    var samplesByTrack = into || {};
    if (!into) info.tracks.forEach(function (t) { samplesByTrack[t.id] = []; });
    var got = 0;
    for (var bi = 0; bi < boxes.length; bi++) {
      var box = boxes[bi];
      if (box.type !== 'moof') continue;
      var p = box.body;
      while (p + 8 <= box.end) {
        var sz = dv.getUint32(p);
        var ty = fourcc(u8, p + 4);
        var hdr = 8;
        if (sz === 1) { sz = Number(dv.getBigUint64(p + 8)); hdr = 16; }
        if (sz < hdr || p + sz > box.end) break;
        if (ty === 'traf') {
          got += parseTraf(u8, dv, p + hdr, p + sz, box.start, samplesByTrack);
        }
        p += sz;
      }
    }
    return { samplesByTrack: samplesByTrack, ok: got > 0 };
  }

  // 入参是 {init, frags[]}：init 是 ftyp+moov，frags 是一段段 moof+mdat。
  // 不拼接 —— 样本视图直接指回各自的分片缓冲区，省掉一份整片拷贝。
  function parseFragInput(input) {
    if (!MP4BoxRef || !MP4BoxRef.createFile) return null;
    var initAb = toArrayBuffer(input.init);
    var frags = input.frags || [];
    if (!frags.length) return null;

    var file = MP4BoxRef.createFile();
    var info = null;
    file.onReady = function (i) { info = i; };
    file.onError = function () {};
    try {
      initAb.fileStart = 0;
      file.appendBuffer(initAb);
      file.flush();
    } catch (e) { return null; }
    if (!info || !info.tracks || !info.tracks.length) return null;

    var samplesByTrack = {};
    info.tracks.forEach(function (t) { samplesByTrack[t.id] = []; });
    var got = 0;
    for (var i = 0; i < frags.length; i++) {
      var ab;
      try { ab = toArrayBuffer(frags[i]); } catch (e) { continue; }
      var boxes;
      try { boxes = scanTopLevel(ab); } catch (e) { continue; }
      got += collectFragmentSamples(ab, boxes, info, samplesByTrack).ok ? 1 : 0;
    }
    if (!got) return null;
    for (var t = 0; t < info.tracks.length; t++) {
      var arr = samplesByTrack[info.tracks[t].id];
      if (!arr || !arr.length) return null;
    }
    return { file: file, info: info, samplesByTrack: samplesByTrack };
  }

  // 统一入口：ArrayBuffer（连续）或 {init, frags[]}（分片，不拼接）
  function parseAny(input) {
    if (input && input.frags) {
      var fast = parseFragInput(input);
      if (fast) return Promise.resolve(fast);
      // 兜底：把 init + frags 拼起来交给 MP4Box
      var parts = [toArrayBuffer(input.init)];
      for (var i = 0; i < input.frags.length; i++) parts.push(toArrayBuffer(input.frags[i]));
      return parseBuffer(concatAB(parts));
    }
    return parseBuffer(input);
  }

  function concatAB(parts) {
    var total = 0, i;
    for (i = 0; i < parts.length; i++) total += parts[i].byteLength;
    var out = new Uint8Array(total);
    var off = 0;
    for (i = 0; i < parts.length; i++) {
      out.set(new Uint8Array(parts[i]), off);
      off += parts[i].byteLength;
    }
    return out.buffer;
  }

  // 能走快路就走快路，否则返回 null（调用方退回 MP4Box）。
  function tryFastParse(ab) {
    if (!MP4BoxRef || !MP4BoxRef.createFile) return null;
    var boxes = scanTopLevel(ab);
    var moovEnd = 0, hasMoof = false;
    for (var i = 0; i < boxes.length; i++) {
      if (boxes[i].type === 'moov') moovEnd = Math.max(moovEnd, boxes[i].end);
      if (boxes[i].type === 'moof') hasMoof = true;
    }
    if (!hasMoof || !moovEnd) return null;

    // 只把 init（ftyp+moov）交给 MP4Box：它只用来取轨道条目（avcC/esds 等）和时基，
    // 很小，不碰样本。
    var initAb = ab.slice(0, moovEnd);
    var file = MP4BoxRef.createFile();
    var info = null;
    file.onReady = function (i) { info = i; };
    file.onError = function () {};
    try {
      initAb.fileStart = 0;
      file.appendBuffer(initAb);
      file.flush();
    } catch (e) { return null; }
    if (!info || !info.tracks || !info.tracks.length) return null;

    var res;
    try { res = collectFragmentSamples(ab, boxes, info); } catch (e) { return null; }
    if (!res.ok) return null;
    // 每条轨道都得有样本，否则说明这个文件不是我们以为的分片写法
    for (var t = 0; t < info.tracks.length; t++) {
      var arr = res.samplesByTrack[info.tracks[t].id];
      if (!arr || !arr.length) return null;
    }
    return { file: file, info: info, samplesByTrack: res.samplesByTrack };
  }

  // Fully parse an MP4/fMP4 array buffer; resolve with mp4box file, info and all samples.
  function parseBuffer(arrayBuffer) {
    return new Promise(function (resolve, reject) {
      var ab = toArrayBuffer(arrayBuffer);
      // 分片 MP4 走零拷贝快路（见上面的注释）。失败就照旧用 MP4Box。
      var fast = null;
      try { fast = tryFastParse(ab); } catch (e) { fast = null; }
      if (fast) { resolve(fast); return; }
      var file = MP4BoxRef.createFile();
      var readyInfo = null;
      var samplesByTrack = {};
      var receivedByTrack = {};
      var settled = false;

      file.onReady = function (info) {
        readyInfo = info;
        if (!info.tracks || info.tracks.length === 0) {
          reject(new Error('文件中没有找到媒体轨道'));
          return;
        }
        info.tracks.forEach(function (t) {
          file.setExtractionOptions(t.id, {}, { nbSamples: Math.max(1, t.nb_samples) });
          receivedByTrack[t.id] = 0;
        });
        file.start();
      };

      file.onSamples = function (id, user, samples) {
        if (!samplesByTrack[id]) samplesByTrack[id] = [];
        samplesByTrack[id] = samplesByTrack[id].concat(samples);
        receivedByTrack[id] += samples.length;
        var done = readyInfo.tracks.every(function (t) {
          return receivedByTrack[t.id] >= t.nb_samples;
        });
        if (done && !settled) {
          settled = true;
          resolve({ file: file, info: readyInfo, samplesByTrack: samplesByTrack });
        }
      };

      file.onError = function (e) {
        if (!settled) { settled = true; reject(new Error(String(e))); }
      };

      try {
        arrayBuffer.fileStart = 0;
        file.appendBuffer(arrayBuffer);
        file.flush();
      } catch (e) {
        if (!settled) { settled = true; reject(e); }
      }
      // Safety net for unusual buffering behavior
      setTimeout(function () {
        if (!settled && readyInfo) {
          var any = readyInfo.tracks.some(function (t) { return (samplesByTrack[t.id] || []).length > 0; });
          if (any) {
            settled = true;
            resolve({ file: file, info: readyInfo, samplesByTrack: samplesByTrack });
          } else if (!settled) {
            settled = true;
            reject(new Error('解析超时：无法读取媒体数据'));
          }
        }
      }, 10000);
    });
  }

  function describeTrack(parsed, trackInfo, kind) {
    var trak = parsed.file.getTrackById(trackInfo.id);
    var entry = trak.mdia.minf.stbl.stsd.entries[0];
    var mdhd = trak.mdia.mdhd;
    var samples = parsed.samplesByTrack[trackInfo.id] || [];
    var units = 0;
    for (var i = 0; i < samples.length; i++) units += samples[i].duration;
    return {
      kind: kind,
      srcEntry: entry,
      samples: samples,
      opt: {
        type: entry.type,
        timescale: mdhd.timescale,
        media_duration: units,
        language: decodeLanguage(mdhd.language),
        hdlr: kind === 'video' ? 'vide' : 'soun',
        name: (trak.mdia.hdlr && trak.mdia.hdlr.name) || (kind + ' track'),
        width: kind === 'video' ? entry.width : undefined,
        height: kind === 'video' ? entry.height : undefined,
        channel_count: kind === 'audio' ? entry.channel_count : undefined,
        samplesize: kind === 'audio' ? entry.samplesize : undefined,
        samplerate: kind === 'audio' ? entry.samplerate : undefined
      }
    };
  }

  function addTrack(out, desc) {
    var newId = out.addTrack(desc.opt);
    var outTrak = out.getTrackById(newId);
    var outEntry = outTrak.mdia.minf.stbl.stsd.entries[0];
    (desc.srcEntry.boxes || []).forEach(function (b) {
      if (CONFIG_BOX_TYPES[b.type]) {
        try { outEntry.addBox(b); } catch (e) { /* skip incompatible box */ }
      }
    });
    if (desc.kind === 'video') {
      outTrak.tkhd.volume = 0;
      outTrak.tkhd.matrix = IDENTITY_MATRIX.slice();
    } else {
      outTrak.tkhd.volume = 0x0100;
      outTrak.tkhd.matrix = AUDIO_MATRIX.slice();
    }
    for (var i = 0; i < desc.samples.length; i++) {
      var s = desc.samples[i];
      out.addSample(newId, s.data, s);
    }
    var movieDur = Math.round(desc.opt.media_duration / desc.opt.timescale * MOV_TIMESCALE);
    outTrak.mdia.mdhd.duration = desc.opt.media_duration;
    outTrak.tkhd.duration = movieDur;
    return movieDur;
  }

  // ===============================================================
  // Progressive (non-fragmented) MP4 writer
  //
  // MP4Box 0.5.2's addSample() unconditionally calls createSingleSampleMoof(),
  // i.e. ONE moof+mdat per sample. A 68-minute HLS download came out with
  // 278,472 fragments: ~27 MB of pure box overhead, and most players (TV sets,
  // phones, Windows "Films & TV") either refuse to open it or crawl on seek —
  // it had to be repaired with ffmpeg before it would play.
  //
  // Every sample is already in memory at this point, so instead of letting
  // MP4Box fragment we serialise a normal file ourselves:
  //     ftyp + moov(mvhd / trak(tkhd / mdia(mdhd / hdlr / minf / stbl))) + mdat
  // with plain stts / ctts / stsc / stsz / stco sample tables. No fragments.
  // Samples are grouped into ~1 s chunks and interleaved by timestamp, which
  // keeps the file streamable and the sample tables small.
  //
  // The sample entry (avcC / esds / pasp / colr …) is not rebuilt by hand:
  // we reuse the source entry box and let MP4Box serialise it, so every codec
  // config the source carried survives byte for byte.
  // ===============================================================

  var MOVIE_TS = 1000;             // movie timescale (ms)
  var CHUNK_SECONDS = 1;           // target chunk length in media seconds
  var CHUNK_BYTES = 512 * 1024;    // …or this many bytes, whichever comes first
  var CHUNK_SAMPLES = 200;         // …or this many samples
  var U32_MAX = 4294967295;

  // Minimal big-endian byte writer.
  function W() {
    this.parts = [];
    this.length = 0;
  }
  W.prototype.push = function (u8) {
    this.parts.push(u8);
    this.length += u8.length;
    return this;
  };
  W.prototype.u8 = function (v) {
    return this.push(new Uint8Array([v & 0xff]));
  };
  W.prototype.u16 = function (v) {
    return this.push(new Uint8Array([(v >>> 8) & 0xff, v & 0xff]));
  };
  W.prototype.u32 = function (v) {
    var n = v >>> 0;
    return this.push(new Uint8Array([
      (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff
    ]));
  };
  W.prototype.u64 = function (v) {
    var hi = Math.floor(v / 4294967296);
    return this.u32(hi).u32(v - hi * 4294967296);
  };
  W.prototype.zero = function (n) {
    return this.push(new Uint8Array(n));
  };
  W.prototype.fourcc = function (s) {
    var b = new Uint8Array(4);
    for (var i = 0; i < 4; i++) b[i] = String(s).charCodeAt(i) & 0xff;
    return this.push(b);
  };
  W.prototype.bytes = function () {
    var out = new Uint8Array(this.length);
    var off = 0;
    for (var i = 0; i < this.parts.length; i++) {
      out.set(this.parts[i], off);
      off += this.parts[i].length;
    }
    return out;
  };

  function boxBytes(type, payload) {
    var p = (payload instanceof Uint8Array) ? payload : payload.bytes();
    var w = new W();
    w.u32(p.length + 8).fourcc(type).push(p);
    return w.bytes();
  }

  // FullBox header: version(1) + flags(3) then payload.
  function fullBoxBytes(type, version, flags, payload) {
    var w = new W();
    w.u8(version).u8((flags >>> 16) & 0xff).u8((flags >>> 8) & 0xff).u8(flags & 0xff);
    if (payload) w.push((payload instanceof Uint8Array) ? payload : payload.bytes());
    return boxBytes(type, w.bytes());
  }

  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return new Uint8Array(out);
  }

  function writeMatrix(w, m) {
    for (var i = 0; i < 9; i++) w.u32(m[i] >>> 0);
  }

  // Serialise the source sample entry (avc1 / mp4a …) with MP4Box's own writer.
  function serializeEntry(entry) {
    if (!entry || typeof entry.write !== 'function') {
      throw new Error('无法序列化 sample entry');
    }
    var DS = getDataStream();
    if (!DS) throw new Error('MP4Box DataStream 不可用');
    var ds = new DS(undefined, 0, DS.BIG_ENDIAN);
    entry.write(ds);
    var len = (typeof ds.getPosition === 'function') ? ds.getPosition() : ds.buffer.byteLength;
    return new Uint8Array(ds.buffer.slice(0, len));
  }

  // Turn one describeTrack() result into a flat, writable sample list.
  function prepareTrack(desc, trackId) {
    var samples = desc.samples || [];
    if (!samples.length) throw new Error('轨道没有样本');
    var t = {
      id: trackId,
      kind: desc.kind,
      timescale: desc.opt.timescale || 1000,
      entry: serializeEntry(desc.srcEntry),
      width: Math.round((desc.opt.width || 0) * 65536),
      height: Math.round((desc.opt.height || 0) * 65536),
      name: desc.opt.name || (desc.kind + ' track'),
      count: samples.length,
      data: [],
      sizes: [],
      durations: [],
      dts: [],
      ctts: [],
      sync: [],
      mediaDuration: 0,
      chunks: []
    };
    var lastDur = 0;
    for (var i = 0; i < samples.length; i++) {
      var s = samples[i];
      var dur = s.duration;
      // A non-positive delta would make stts illegal (and is the same class of
      // bug the mcts negative-duration patch guards against).
      if (!(dur > 0)) dur = lastDur > 0 ? lastDur : 1;
      lastDur = dur;
      var data = s.data;
      if (!data) throw new Error('样本数据缺失');
      t.data.push(data);
      t.sizes.push(data.byteLength);
      t.durations.push(dur);
      t.dts.push(s.dts || 0);
      t.ctts.push((s.cts || 0) - (s.dts || 0));
      if (s.is_sync) t.sync.push(i + 1);
      t.mediaDuration += dur;
    }
    return t;
  }

  function makeChunks(t) {
    var chunks = [];
    var cur = null;
    var spanLimit = t.timescale * CHUNK_SECONDS;
    for (var i = 0; i < t.count; i++) {
      if (!cur) {
        cur = { first: i, last: i, count: 0, bytes: 0, startDts: t.dts[i], offset: 0 };
      }
      cur.last = i;
      cur.count++;
      cur.bytes += t.sizes[i];
      var span = (t.dts[i] + t.durations[i]) - cur.startDts;
      if (span >= spanLimit || cur.bytes >= CHUNK_BYTES || cur.count >= CHUNK_SAMPLES) {
        chunks.push(cur);
        cur = null;
      }
    }
    if (cur) chunks.push(cur);
    return chunks;
  }

  // --- box builders ---

  function makeFtyp() {
    var w = new W();
    w.fourcc('isom').u32(0x200);
    w.fourcc('isom').fourcc('iso2').fourcc('avc1').fourcc('mp41');
    return boxBytes('ftyp', w.bytes());
  }

  function makeMvhd(duration, trackCount) {
    var w = new W();
    w.u32(0);                              // version 0 + flags 0
    w.u32(0).u32(0);                       // creation / modification time
    w.u32(MOVIE_TS);
    w.u32(duration);
    w.u32(0x00010000);                     // rate 1.0
    w.u16(0x0100).u16(0);                  // volume 1.0 + reserved
    w.u32(0).u32(0);                       // reserved
    writeMatrix(w, IDENTITY_MATRIX);
    for (var i = 0; i < 6; i++) w.u32(0);  // pre_defined
    w.u32(trackCount + 1);                 // next_track_ID
    return boxBytes('mvhd', w.bytes());
  }

  function makeTkhd(t, duration) {
    var w = new W();
    w.u8(0).u8(0).u8(0).u8(3);             // version 0, flags: enabled | in_movie
    w.u32(0).u32(0);                       // creation / modification time
    w.u32(t.id);
    w.u32(0);                              // reserved
    w.u32(duration);
    w.u32(0).u32(0);                       // reserved
    w.u16(0);                              // layer
    w.u16(0);                              // alternate_group
    w.u16(t.kind === 'video' ? 0 : 0x0100);
    w.u16(0);                              // reserved
    writeMatrix(w, t.kind === 'video' ? IDENTITY_MATRIX : AUDIO_MATRIX);
    w.u32(t.width || 0);
    w.u32(t.height || 0);
    return boxBytes('tkhd', w.bytes());
  }

  function makeMdhd(t) {
    var w = new W();
    w.u32(0);                              // version 0 + flags 0
    w.u32(0).u32(0);
    w.u32(t.timescale);
    w.u32(t.mediaDuration);
    w.u16(0x55c4);                         // language 'und'
    w.u16(0);                              // pre_defined
    return boxBytes('mdhd', w.bytes());
  }

  function makeHdlr(t) {
    var w = new W();
    w.u32(0);                              // version 0 + flags 0
    w.u32(0);                              // pre_defined
    w.fourcc(t.kind === 'video' ? 'vide' : 'soun');
    w.u32(0).u32(0).u32(0);                // reserved
    w.push(utf8Bytes(t.name));
    w.u8(0);                               // null terminator
    return boxBytes('hdlr', w.bytes());
  }

  function makeDinf() {
    var dref = new W();
    dref.u32(0);                           // version 0 + flags 0
    dref.u32(1);                           // entry_count
    dref.push(fullBoxBytes('url ', 0, 1, null)); // flags 1 = media is in this file
    return boxBytes('dinf', boxBytes('dref', dref.bytes()));
  }

  function makeStsd(t) {
    var w = new W();
    w.u32(1);                              // entry_count
    w.push(t.entry);
    return fullBoxBytes('stsd', 0, 0, w.bytes());
  }

  // Run-length encode a per-sample value list into (count, value) pairs.
  function rle(values, out) {
    var i = 0;
    while (i < values.length) {
      var v = values[i];
      var n = 1;
      while (i + n < values.length && values[i + n] === v) n++;
      out.push([n, v]);
      i += n;
    }
    return out;
  }

  function makeStts(t) {
    var runs = rle(t.durations, []);
    var w = new W();
    w.u32(runs.length);
    for (var i = 0; i < runs.length; i++) w.u32(runs[i][0]).u32(runs[i][1]);
    return fullBoxBytes('stts', 0, 0, w.bytes());
  }

  function makeCtts(t) {
    var has = false;
    for (var i = 0; i < t.ctts.length; i++) {
      if (t.ctts[i] !== 0) { has = true; break; }
    }
    if (!has) return null;
    var negative = false;
    for (var j = 0; j < t.ctts.length; j++) {
      if (t.ctts[j] < 0) { negative = true; break; }
    }
    var runs = rle(t.ctts, []);
    var w = new W();
    w.u32(runs.length);
    for (var k = 0; k < runs.length; k++) {
      w.u32(runs[k][0]).u32(runs[k][1]);   // u32() already wraps signed values
    }
    // version 1 = signed composition offsets (required once any offset is negative)
    return fullBoxBytes('ctts', negative ? 1 : 0, 0, w.bytes());
  }

  function makeStss(t) {
    if (t.kind !== 'video') return null;
    if (!t.sync.length || t.sync.length === t.count) return null; // all sync → omit
    var w = new W();
    w.u32(t.sync.length);
    for (var i = 0; i < t.sync.length; i++) w.u32(t.sync[i]);
    return fullBoxBytes('stss', 0, 0, w.bytes());
  }

  function makeStsc(t) {
    var entries = [];
    for (var i = 0; i < t.chunks.length; i++) {
      var n = t.chunks[i].count;
      var last = entries[entries.length - 1];
      if (!last || last[1] !== n) entries.push([i + 1, n, 1]);
    }
    var w = new W();
    w.u32(entries.length);
    for (var k = 0; k < entries.length; k++) {
      w.u32(entries[k][0]).u32(entries[k][1]).u32(entries[k][2]);
    }
    return fullBoxBytes('stsc', 0, 0, w.bytes());
  }

  function makeStsz(t) {
    var w = new W();
    w.u32(0);                              // sample_size 0 = per-sample table
    w.u32(t.count);
    for (var i = 0; i < t.count; i++) w.u32(t.sizes[i]);
    return fullBoxBytes('stsz', 0, 0, w.bytes());
  }

  function makeStco(t, co64) {
    var w = new W();
    w.u32(t.chunks.length);
    for (var i = 0; i < t.chunks.length; i++) {
      if (co64) w.u64(t.chunks[i].offset);
      else w.u32(t.chunks[i].offset);
    }
    return fullBoxBytes(co64 ? 'co64' : 'stco', 0, 0, w.bytes());
  }

  function makeStbl(t, co64) {
    var w = new W();
    w.push(makeStsd(t));
    w.push(makeStts(t));
    var ctts = makeCtts(t);
    if (ctts) w.push(ctts);
    w.push(makeStsc(t));
    w.push(makeStsz(t));
    w.push(makeStco(t, co64));
    var stss = makeStss(t);
    if (stss) w.push(stss);
    return boxBytes('stbl', w.bytes());
  }

  function makeMinf(t, co64) {
    var w = new W();
    if (t.kind === 'video') {
      // vmhd: graphicsmode 0 + opcolor (0,0,0); flags 1 = no lean/alpha
      var vmhd = new W();
      vmhd.u16(0).u16(0).u16(0).u16(0);
      w.push(fullBoxBytes('vmhd', 0, 1, vmhd.bytes()));
    } else {
      // smhd: balance 0 + reserved
      var smhd = new W();
      smhd.u16(0).u16(0);
      w.push(fullBoxBytes('smhd', 0, 0, smhd.bytes()));
    }
    w.push(makeDinf());
    w.push(makeStbl(t, co64));
    return boxBytes('minf', w.bytes());
  }

  function makeTrak(t, movieDuration, co64) {
    var w = new W();
    w.push(makeTkhd(t, movieDuration));
    var mdia = new W();
    mdia.push(makeMdhd(t));
    mdia.push(makeHdlr(t));
    mdia.push(makeMinf(t, co64));
    w.push(boxBytes('mdia', mdia.bytes()));
    return boxBytes('trak', w.bytes());
  }

  function makeMoov(tracks, co64) {
    var movieDuration = 0;
    for (var i = 0; i < tracks.length; i++) {
      var d = Math.round(tracks[i].mediaDuration / tracks[i].timescale * MOVIE_TS);
      tracks[i].movieDuration = d;
      if (d > movieDuration) movieDuration = d;
    }
    var w = new W();
    w.push(makeMvhd(movieDuration, tracks.length));
    for (var k = 0; k < tracks.length; k++) {
      w.push(makeTrak(tracks[k], tracks[k].movieDuration, co64));
    }
    return boxBytes('moov', w.bytes());
  }

  // sink: { write(Uint8Array), close() } —— 给了就**按块写出去**，不在内存里拼整块。
  //
  // 为什么：成品是一整块连续的 Uint8Array，大视频（几百 MB~几 GB）直接
  // `new Uint8Array(total)` 会 RangeError: Array buffer allocation failed ——
  // 这就是"过长的视频卡在最后阶段 / 直接失败"的真正原因。分块写出后内存里永远
  // 只有 4MB 缓冲，跟视频多大无关。
  function buildProgressive(descs, onProgress, sink) {
    var prog = onProgress || function () {};
    var tracks = [];
    for (var i = 0; i < descs.length; i++) tracks.push(prepareTrack(descs[i], i + 1));
    fixUnmatchedGaps(tracks);
    prog(5, '正在整理样本…');

    // Chunk + interleave
    var all = [];
    for (var ti = 0; ti < tracks.length; ti++) {
      tracks[ti].chunks = makeChunks(tracks[ti]);
      for (var ci = 0; ci < tracks[ti].chunks.length; ci++) {
        tracks[ti].chunks[ci].track = ti;
        all.push(tracks[ti].chunks[ci]);
      }
    }
    all.sort(function (a, b) {
      var ta = a.startDts / tracks[a.track].timescale;
      var tb = b.startDts / tracks[b.track].timescale;
      if (ta !== tb) return ta - tb;
      return a.track - b.track;
    });

    var dataBytes = 0;
    for (var a = 0; a < all.length; a++) dataBytes += all[a].bytes;

    var ftyp = makeFtyp();
    var mdatHeader = (dataBytes + 8 > U32_MAX) ? 16 : 8;
    var co64 = false;
    var moov = null;
    var dataStart = 0;

    // moov size does not depend on the offset *values*, only on whether we use
    // stco or co64 — so one probe pass is enough to fix the mdat position.
    for (var pass = 0; pass < 2; pass++) {
      moov = makeMoov(tracks, co64);
      dataStart = ftyp.length + moov.length + mdatHeader;
      if (!co64 && dataStart + dataBytes > U32_MAX) {
        co64 = true;
        continue;
      }
      break;
    }

    var off = dataStart;
    for (var c = 0; c < all.length; c++) {
      all[c].offset = off;
      off += all[c].bytes;
    }
    moov = makeMoov(tracks, co64);   // rebuild with real chunk offsets

    prog(15, '正在写入文件…');

    var total = dataStart + dataBytes;
    var write, finish;

    if (sink) {
      var CHUNK = 4 * 1024 * 1024;
      var cur = new Uint8Array(CHUNK), fill = 0;
      write = function (u8, o, len) {
        while (len > 0) {
          var n = Math.min(CHUNK - fill, len);
          cur.set(u8.subarray(o, o + n), fill);
          fill += n; o += n; len -= n;
          if (fill === CHUNK) { sink.write(cur); cur = new Uint8Array(CHUNK); fill = 0; }
        }
      };
      finish = function () {
        if (fill) sink.write(cur.subarray(0, fill));
        return total;
      };
    } else {
      var out = new Uint8Array(total);
      var pos = 0;
      write = function (u8, o, len) { out.set(u8.subarray(o, o + len), pos); pos += len; };
      finish = function () { return out.buffer; };
    }

    write(ftyp, 0, ftyp.length);
    write(moov, 0, moov.length);

    var hw = new W();
    if (mdatHeader === 16) hw.u32(1).fourcc('mdat').u64(dataBytes + 16);
    else hw.u32(dataBytes + 8).fourcc('mdat');
    var hdrBytes = hw.bytes();
    write(hdrBytes, 0, hdrBytes.length);

    for (var k = 0; k < all.length; k++) {
      var chunk = all[k];
      var tr = tracks[chunk.track];
      for (var s = chunk.first; s <= chunk.last; s++) {
        write(tr.data[s], 0, tr.sizes[s]);
      }
      // 长视频这一步要拷贝几百 MB，每 64 块报一次进度 —— 界面才不会看着像卡死
      if ((k & 63) === 0) prog(15 + (k / all.length) * 80, '正在写入文件…');
    }
    prog(98, '正在保存…');
    return finish();
  }

  // 单边时间戳跳变：一个轨道的 DTS 突然跳了一大段，另一个轨道没有 —— 后面的音画就错位了。
  //
  // 实测（2026-12-20，海贼王 HLS，两集同样）：视频在 328s 处跳到 605s，音频是连续的。
  // 结果：容器时长 1802s（实际内容 1525s），328s 之后音画差 277 秒。
  //
  // 处理：没有对应跳变的那一边，把缺口合上 ——
  //   前一个样本的时长恢复成正常帧时长（它被跳变拉成了 277 秒），后面的 dts 整体前移。
  // 两边都有同样跳变时不动（那是真的内容缺失，保持缺口更诚实）。
  function medianDuration(t, endIdx) {
    var vals = [];
    for (var i = Math.max(0, endIdx - 12); i < endIdx; i++) {
      if (t.durations[i] > 0) vals.push(t.durations[i]);
    }
    if (!vals.length) return 0;
    vals.sort(function (a, b) { return a - b; });
    return vals[Math.floor(vals.length / 2)];
  }

  function gapsOfTrack(t) {
    var out = [];
    var ts = t.timescale || 1000;
    for (var i = 1; i < t.count; i++) {
      // 只看**超长时长**（前一帧的时长 > 1s）。
      //
      // 渐进式封装的时间轴由 stts（durations）决定，dts 不参与输出 —— 所以只有
      // 超长时长才会在成片里形成缺口。之前还认"dts 空洞"，结果音频轨的 tfdt 也
      // 在跳变点跳了（时长却连续），两边被判成"都有缺口"→ matched → 跳过修复。
      var prevDur = t.durations[i - 1] / ts;
      if (prevDur > 1) {
        var med = medianDuration(t, i - 1) || 1;
        var at = (t.dts[i - 1] + med) / ts;
        out.push({ i: i, at: at, size: prevDur - med / ts });
      }
    }
    return out;
  }

  function fixUnmatchedGaps(tracks) {
    if (!tracks || tracks.length < 2) return;
    var gaps = tracks.map(gapsOfTrack);
    for (var ti = 0; ti < tracks.length; ti++) {
      var t = tracks[ti];
      var ts = t.timescale || 1000;
      for (var gi = 0; gi < gaps[ti].length; gi++) {
        var g = gaps[ti][gi];
        var matched = false;
        for (var oi = 0; oi < tracks.length && !matched; oi++) {
          if (oi === ti) continue;
          for (var gj = 0; gj < gaps[oi].length; gj++) {
            var o = gaps[oi][gj];
            if (Math.abs(o.at - g.at) < 1.5 && Math.abs(o.size - g.size) < 1.5) { matched = true; break; }
          }
        }
        if (matched) continue;
        var prev = g.i - 1;
        var med = medianDuration(t, prev);
        if (!(med > 0)) med = t.durations[prev];
        var shift = t.dts[g.i] - (t.dts[prev] + med);
        if (shift <= 0) continue;
        t.durations[prev] = med;
        for (var k = g.i; k < t.count; k++) t.dts[k] -= shift;
      }
      var total = 0;
      for (var d = 0; d < t.count; d++) total += t.durations[d];
      t.mediaDuration = total;
    }
  }

  function canWriteProgressive(descs) {
    if (!MP4BoxRef || !getDataStream()) return false;
    for (var i = 0; i < descs.length; i++) {
      if (!descs[i].srcEntry) return false;
    }
    return true;
  }

  // Workaround for MP4Box 0.5.2 addSample(): trak.first_dts === 0 is falsy and gets
  // overwritten by the second sample's dts, shifting every fragment's tfdt by one
  // sample. Recompute every moof's baseMediaDecodeTime from cumulative durations.
  function fixFragmentTimestamps(out) {
    var clocks = {};
    out.boxes.forEach(function (box) {
      if (box.type !== 'moof') return;
      var traf = box.trafs && box.trafs[0];
      if (!traf || !traf.tfdt || !traf.truns || !traf.truns[0]) return;
      var trackId = traf.tfhd.track_id;
      if (clocks[trackId] === undefined) clocks[trackId] = 0;
      traf.tfdt.baseMediaDecodeTime = clocks[trackId];
      var dur = (traf.truns[0].sample_duration || [])[0] || 0;
      clocks[trackId] += dur;
    });
  }

  // Fragmented fallback: one moof per sample. Only used if the progressive
  // writer cannot run (no DataStream, or a source entry we cannot serialise).
  //
  // 代价是**每个样本一个 moof**，所以片段数 == 样本数。正常 fMP4 大约每 1~2 秒一个
  // moof，这条路比它密 100 倍：实测 1 小时 HLS（30fps 视频 + 48kHz AAC）产出 276,752 个
  // moof，每个固定 100 字节、无 sidx、moov 只有 1113 字节 —— 播放器打开时没有索引，
  // 必须线性扫完全片才能建时间轴，表现为「一打开就卡死」，拖进度条更卡（2026-12-26 实测：
  // 磁盘 5195MB/s 无压力，ffprobe 解析全片 21.4s 单核满载 → 瓶颈是 CPU 索引解析）。
  // 所以这条路的规模必须有上限，见 fragmentedTooBig()。
  function buildFragmented(descs) {
    var out = MP4BoxRef.createFile();
    var maxMovieDur = 0;
    descs.forEach(function (d) {
      maxMovieDur = Math.max(maxMovieDur, addTrack(out, d));
    });
    if (out.moov && out.moov.mvhd) out.moov.mvhd.duration = maxMovieDur;
    fixFragmentTimestamps(out);
    return out.getBuffer();
  }

  // 分片兜底的规模上限。两条来路（渐进式抛异常 / canWriteProgressiveWhy 非空）都必须过
  // 这一关 —— 2026-12-26 之前只有前者检查了 200MB，后者任意大小都直接分片，
  // 于是大文件静默产出几十万个 moof。
  //
  // 两个维度都要管：
  //   - 字节数：整块 ArrayBuffer 分配本身就是内存风险（sink 模式也一样，buildFragmented
  //     返回的是一整块 buffer，不写 sink）。
  //   - 样本数：**真正的失败模式**。moof 数 == 样本数，1 小时 30fps + AAC 就有 27.6 万个，
  //     哪怕只有 50MB 也会让播放器卡死。所以不能只看体积。
  var MAX_FRAGMENTED_BYTES = 200 * 1024 * 1024;
  var MAX_FRAGMENTED_SAMPLES = 30000;

  function fragmentedScale(descs) {
    var bytes = 0, samples = 0;
    for (var i = 0; i < descs.length; i++) {
      var d = descs[i];
      if (!d) continue;
      var ss = d.samples || [];
      // 样本数按数组长度算（buildFragmented 就是照着 samples.length 逐个 addSample，
      // 往多了估更安全）；字节数只累计真正带 data 的。
      samples += ss.length;
      for (var j = 0; j < ss.length; j++) {
        var sm = ss[j];
        if (!sm || !sm.data) continue;
        bytes += sm.data.byteLength || 0;
      }
    }
    return { bytes: bytes, samples: samples };
  }

  // 返回 null 表示可以走分片兜底；返回字符串表示必须报错（附原因）。
  function fragmentedTooBig(descs) {
    var s = fragmentedScale(descs);
    if (s.bytes > MAX_FRAGMENTED_BYTES) {
      return '视频过大（' + Math.round(s.bytes / 1048576) + 'MB / ' + s.samples + ' 个样本），' +
        '无法在浏览器内合成';
    }
    if (s.samples > MAX_FRAGMENTED_SAMPLES) {
      return '样本数过多（' + s.samples + ' 个），分片模式会产出 ' + s.samples +
        ' 个 moof 导致播放器无法打开，无法在浏览器内合成';
    }
    return null;
  }

  // 把一整块成品按 4MB 写进 sink（只在走不了渐进式时的兜底）
  function writeBufferToSink(buf, sink) {
    var u8 = new Uint8Array(buf);
    var CH = 4 * 1024 * 1024;
    for (var i = 0; i < u8.length; i += CH) {
      sink.write(u8.subarray(i, Math.min(u8.length, i + CH)));
    }
  }

  // 最近一次 build 走了哪条路（诊断用：队列详情里显示）
  var lastBuildMode = '';
  function setBuildMode(m) { lastBuildMode = m; }
  function getBuildMode() { return lastBuildMode; }

  function canWriteProgressiveWhy(descs) {
    if (!MP4BoxRef) return 'no-mp4box';
    if (!getDataStream()) return 'no-datastream';
    for (var i = 0; i < descs.length; i++) {
      if (!descs[i].srcEntry) return 'no-srcentry';
    }
    return '';
  }

  // 分片兜底**本身**需要什么。no-datastream 是唯一真正可用的兜底场景：
  //   - no-mp4box   → buildFragmented 也要 MP4BoxRef.createFile()，一样跑不了
  //   - no-srcentry → addTrack() 要读 desc.srcEntry.boxes，没 srcEntry 直接 TypeError
  // 2026-12-26 之前这两条都一头撞进 buildFragmented，报出来的是
  // 「Cannot read properties of undefined (reading 'boxes')」这种没法看的 TypeError。
  var FRAGMENTABLE_WHY = { 'no-datastream': 1 };

  function build(descs, onProgress, sink) {
    var why = canWriteProgressiveWhy(descs);
    if (!why) {
      try {
        var r = buildProgressive(descs, onProgress, sink);
        setBuildMode('progressive');
        return r;
      } catch (e) {
        // 用户取消（hls.js 在进度回调里抛的）不是封装失败：直接上抛，
        // 绝不能退回分片模式继续写一个用户已经不要的文件
        if (e && e.cancelled) throw e;
        setBuildMode('progressive-failed: ' + (e && e.message || e));
        // 给了 sink 就不能静默退回 buildFragmented（那条路返回 ArrayBuffer、不写 sink
        // → 0 字节文件）。规模超限直接报错，别产出一个播放器打不开的文件。
        var tooBig = fragmentedTooBig(descs);
        if (tooBig) {
          throw new Error(tooBig + '：' + (e && e.message || e));
        }
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[MediaMuxer] 渐进式封装失败，退回分片模式：', e && e.message || e);
        }
        var fb = buildFragmented(descs);
        if (sink) { writeBufferToSink(fb, sink); return fb.byteLength; }
        return fb;
      }
    }
    // 走不了渐进式 —— 先看分片兜底本身能不能用（见 FRAGMENTABLE_WHY）。
    if (!FRAGMENTABLE_WHY[why]) {
      setBuildMode('unbuildable(' + why + ')');
      throw new Error('无法封装：' + why + '（渐进式与分片兜底都不可用）');
    }
    // 2026-12-26 之前这条路**没有**任何规模检查，大文件静默产出几十万个 moof。
    var tooBig2 = fragmentedTooBig(descs);
    if (tooBig2) {
      setBuildMode('fragmented-blocked(' + why + ')');
      throw new Error(tooBig2 + '（原因：' + why + '）');
    }
    setBuildMode('fragmented(' + why + ')');
    var fb2 = buildFragmented(descs);
    if (sink) { writeBufferToSink(fb2, sink); return fb2.byteLength; }
    return fb2;
  }

  function pickTracks(info) {
    var video = null, audio = null;
    (info.tracks || []).forEach(function (t) {
      if (t.type === 'video' && !video) video = t;
      if (t.type === 'audio' && !audio) audio = t;
    });
    return { video: video, audio: audio };
  }

  // --- Public API ---

  function probe(arrayBuffer) {
    return parseAny(arrayBuffer).then(function (parsed) {
      var tracks = parsed.info.tracks.map(function (t) {
        return { kind: t.type, codec: t.codec, width: t.track_width, height: t.track_height };
      });
      return {
        tracks: tracks,
        hasVideo: !!pickTracks(parsed.info).video,
        hasAudio: !!pickTracks(parsed.info).audio
      };
    });
  }

  // Repackage one stream (audio-only or video-only MP4/fMP4) into a clean file.
  // Returns { buffer, mime, ext }.
  function remux(arrayBuffer, onProgress, sink) {
    return parseAny(arrayBuffer).then(function (parsed) {
      var picked = pickTracks(parsed.info);
      var descs = [];
      if (picked.video) descs.push(describeTrack(parsed, picked.video, 'video'));
      if (picked.audio) descs.push(describeTrack(parsed, picked.audio, 'audio'));
      if (descs.length === 0) throw new Error('未发现可处理的音视频轨道');
      // Single input that already contains both tracks — just rebuild as-is container
      var out = build(descs, onProgress, sink);
      var audioOnly = !picked.video && picked.audio;
      return {
        buffer: sink ? null : out,
        size: sink ? out : (out && out.byteLength) || 0,
        mime: audioOnly ? 'audio/mp4' : 'video/mp4',
        ext: audioOnly ? 'm4a' : 'mp4'
      };
    });
  }

  // Mux a video-only and an audio-only stream into a complete MP4.
  function merge(videoBuffer, audioBuffer, onProgress, sink) {
    return Promise.all([
      parseAny(videoBuffer),
      parseAny(audioBuffer)
    ]).then(function (results) {
      var vp = results[0], ap = results[1];
      var vTrack = null, aTrack = null;
      vp.info.tracks.forEach(function (t) { if (t.type === 'video' && !vTrack) vTrack = t; });
      ap.info.tracks.forEach(function (t) { if (t.type === 'audio' && !aTrack) aTrack = t; });
      if (!vTrack) throw new Error('视频流中没有视频轨道');
      if (!aTrack) throw new Error('音频流中没有音频轨道');
      var descs = [
        describeTrack(vp, vTrack, 'video'),
        describeTrack(ap, aTrack, 'audio')
      ];
      var out = build(descs, onProgress, sink);
      return {
        buffer: sink ? null : out,
        size: sink ? out : (out && out.byteLength) || 0,
        mime: 'video/mp4', ext: 'mp4'
      };
    });
  }

  function isSupported() {
    return !!MP4BoxRef && typeof MP4BoxRef.createFile === 'function';
  }

  return {
    isSupported: isSupported,
    probe: probe,
    remux: remux,
    merge: merge,
    // exposed for tests
    _internals: {
      build: build,
      buildProgressive: buildProgressive,
      fixUnmatchedGaps: fixUnmatchedGaps,
      getBuildMode: getBuildMode,
      getDataStream: getDataStream,
      canWriteProgressive: canWriteProgressive,
      buildFragmented: buildFragmented,
      fragmentedScale: fragmentedScale,
      fragmentedTooBig: fragmentedTooBig,
      MAX_FRAGMENTED_BYTES: MAX_FRAGMENTED_BYTES,
      MAX_FRAGMENTED_SAMPLES: MAX_FRAGMENTED_SAMPLES,
      serializeEntry: serializeEntry
    }
  };
});
