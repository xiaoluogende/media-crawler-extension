// Mp4Check — 渐进式 MP4 结构 / 时间轴 / 偏移校验（纯数据模块，UMD）。
//
// 方案「六、MP4 封装优化」落地：封装不急着重写，先把"正确性"变成可自动检查的约束：
//   - 结构：ftyp 开头、moov 在 mdat 之前、无 moof（必须是渐进式）、mdat 存在
//   - 样本数一致性：stts 总样本数 == stsz 样本数 == stsc 展开出的样本数
//   - DTS 单调性：stts 每个 delta > 0（时间轴严格递增），并报告最大帧时长/缺口数
//   - Chunk Offset 越界：每个 chunk 的 [offset, offset+bytes) 必须落在 mdat 数据区内
//   - 音视频交织：多轨 chunk 按偏移排序后不能是"整条 A 再整条 B"
//   - 时长：mdhd/mvhd 时长与样本时长之和的偏差（超阈值给 warning）
//
// validate(input) → {
//   ok, errors:[{code,message}], warnings:[{code,message}],
//   tracks:[{trackId,kind,codec,timescale,sampleCount,chunkCount,durationMs,maxDeltaMs,gapCount,monotonic}],
//   topBoxes, moovBeforeMdat, fragmented, interleaved, mdat, movieDurationMs
// }
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Mp4Check = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function toU8(input) {
    if (!input) return null;
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (input.buffer instanceof ArrayBuffer) return new Uint8Array(input.buffer, input.byteOffset || 0, input.byteLength);
    return null;
  }

  function fourcc(u8, o) {
    return String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);
  }

  function readU64(dv, o) {
    var hi = dv.getUint32(o);
    var lo = dv.getUint32(o + 4);
    return hi * 4294967296 + lo;
  }

  // 解析 [start, end) 区间内的同级 box 列表
  function parseBoxes(u8, dv, start, end, errors) {
    var out = [];
    var off = start;
    while (off + 8 <= end) {
      var size = dv.getUint32(off);
      var type = fourcc(u8, off + 4);
      var header = 8;
      if (size === 1) {
        if (off + 16 > end) { errors.push({ code: 'MP4_BOX_TRUNCATED', message: 'box ' + type + ' 头被截断' }); break; }
        size = readU64(dv, off + 8);
        header = 16;
      } else if (size === 0) {
        size = end - off;
      }
      if (size < header || off + size > end) {
        errors.push({ code: 'MP4_BOX_TRUNCATED', message: 'box ' + type + ' 尺寸越界（size=' + size + '）' });
        break;
      }
      out.push({ type: type, start: off, size: size, header: header, payload: off + header, end: off + size });
      off += size;
    }
    return out;
  }

  function child(list, type) {
    for (var i = 0; i < list.length; i++) if (list[i].type === type) return list[i];
    return null;
  }
  function children(list, type) {
    var out = [];
    for (var i = 0; i < list.length; i++) if (list[i].type === type) out.push(list[i]);
    return out;
  }

  function parseTrak(u8, dv, trak, mdatRanges, errors, warnings) {
    var kids = parseBoxes(u8, dv, trak.payload, trak.end, errors);
    var tkhd = child(kids, 'tkhd');
    var mdia = child(kids, 'mdia');
    var trackId = 0;
    if (tkhd) {
      var tv = u8[tkhd.payload];
      trackId = tv === 1 ? dv.getUint32(tkhd.payload + 20) : dv.getUint32(tkhd.payload + 12);
    }
    if (!mdia) { errors.push({ code: 'MP4_NO_MDIA', message: 'trak 缺少 mdia' }); return null; }
    var mk = parseBoxes(u8, dv, mdia.payload, mdia.end, errors);
    var mdhd = child(mk, 'mdhd');
    var hdlr = child(mk, 'hdlr');
    var minf = child(mk, 'minf');
    var timescale = 0, mdhdDuration = 0;
    if (mdhd) {
      var mv = u8[mdhd.payload];
      timescale = mv === 1 ? dv.getUint32(mdhd.payload + 20) : dv.getUint32(mdhd.payload + 12);
      mdhdDuration = mv === 1 ? readU64(dv, mdhd.payload + 24) : dv.getUint32(mdhd.payload + 16);
    }
    if (!timescale) { errors.push({ code: 'MP4_BAD_TIMESCALE', message: '轨道 ' + trackId + ' 的 timescale 为 0' }); timescale = 1; }
    var handler = hdlr ? fourcc(u8, hdlr.payload + 8) : '';
    var kind = handler === 'vide' ? 'video' : (handler === 'soun' ? 'audio' : handler);

    var stbl = null;
    if (minf) {
      var ik = parseBoxes(u8, dv, minf.payload, minf.end, errors);
      stbl = child(ik, 'stbl');
    }
    if (!stbl) { errors.push({ code: 'MP4_NO_STBL', message: '轨道 ' + trackId + ' 缺少 stbl' }); return null; }
    var sb = parseBoxes(u8, dv, stbl.payload, stbl.end, errors);

    // ---- stsd：编码类型 ----
    var codec = '';
    var stsd = child(sb, 'stsd');
    if (stsd && stsd.payload + 16 <= stsd.end) {
      codec = fourcc(u8, stsd.payload + 12);
    }

    // ---- stts：样本时长（DTS 单调性的唯一依据）----
    var stts = child(sb, 'stts');
    var sttsCount = 0;
    var totalDur = 0;
    var maxDelta = 0;
    var gapCount = 0;
    var monotonic = true;
    if (!stts) {
      errors.push({ code: 'MP4_NO_STTS', message: '轨道 ' + trackId + ' 缺少 stts' });
    } else {
      var n = dv.getUint32(stts.payload + 4);
      var p = stts.payload + 8;
      for (var i = 0; i < n && p + 8 <= stts.end; i++, p += 8) {
        var cnt = dv.getUint32(p);
        var delta = dv.getUint32(p + 4);
        sttsCount += cnt;
        if (cnt > 0) {
          if (!(delta > 0)) {
            monotonic = false;
            errors.push({ code: 'MP4_DTS_NOT_MONOTONIC', message: '轨道 ' + trackId + ' 出现非正时长 delta=' + delta });
          }
          if (delta > maxDelta) maxDelta = delta;
          if (delta / timescale > 1) gapCount += cnt;
          totalDur += cnt * delta;
        }
      }
    }

    // ---- ctts：合成偏移条数 ----
    var ctts = child(sb, 'ctts');
    if (ctts) {
      var cn = dv.getUint32(ctts.payload + 4);
      var cCount = 0;
      var cp = ctts.payload + 8;
      for (var ci = 0; ci < cn && cp + 8 <= ctts.end; ci++, cp += 8) cCount += dv.getUint32(cp);
      if (sttsCount && cCount !== sttsCount) {
        errors.push({ code: 'MP4_CTTS_COUNT_MISMATCH', message: '轨道 ' + trackId + ' ctts 条数 ' + cCount + ' != 样本数 ' + sttsCount });
      }
    }

    // ---- stsz：样本数与大小 ----
    var stsz = child(sb, 'stsz');
    var sampleCount = 0;
    var sizes = [];
    var fixedSize = 0;
    if (!stsz) {
      errors.push({ code: 'MP4_NO_STSZ', message: '轨道 ' + trackId + ' 缺少 stsz' });
    } else {
      fixedSize = dv.getUint32(stsz.payload + 4);
      sampleCount = dv.getUint32(stsz.payload + 8);
      if (fixedSize === 0) {
        var sp = stsz.payload + 12;
        for (var si = 0; si < sampleCount; si++) {
          if (sp + 4 > stsz.end) {
            errors.push({ code: 'MP4_STSZ_TRUNCATED', message: '轨道 ' + trackId + ' stsz 表被截断' });
            break;
          }
          sizes.push(dv.getUint32(sp));
          sp += 4;
        }
      }
    }
    if (sttsCount && sampleCount && sttsCount !== sampleCount) {
      errors.push({ code: 'MP4_SAMPLE_COUNT_MISMATCH', message: '轨道 ' + trackId + ' stts 样本数 ' + sttsCount + ' != stsz ' + sampleCount });
    }

    // ---- stsc + stco/co64：chunk 展开与越界检查 ----
    var stsc = child(sb, 'stsc');
    var stco = child(sb, 'stco');
    var co64 = child(sb, 'co64');
    var chunkCount = 0;
    var offsets = [];
    if (stco) {
      chunkCount = dv.getUint32(stco.payload + 4);
      var op = stco.payload + 8;
      for (var oi = 0; oi < chunkCount; oi++) {
        if (op + 4 > stco.end) { errors.push({ code: 'MP4_STCO_TRUNCATED', message: '轨道 ' + trackId + ' stco 被截断' }); break; }
        offsets.push(dv.getUint32(op)); op += 4;
      }
    } else if (co64) {
      chunkCount = dv.getUint32(co64.payload + 4);
      var op2 = co64.payload + 8;
      for (var oj = 0; oj < chunkCount; oj++) {
        if (op2 + 8 > co64.end) { errors.push({ code: 'MP4_STCO_TRUNCATED', message: '轨道 ' + trackId + ' co64 被截断' }); break; }
        offsets.push(readU64(dv, op2)); op2 += 8;
      }
    } else {
      errors.push({ code: 'MP4_NO_CHUNK_OFFSETS', message: '轨道 ' + trackId + ' 缺少 stco/co64' });
    }

    var chunkOrder = [];
    if (stsc && sampleCount) {
      var en = dv.getUint32(stsc.payload + 4);
      var entries = [];
      var ep = stsc.payload + 8;
      for (var ei = 0; ei < en && ep + 12 <= stsc.end; ei++, ep += 12) {
        entries.push({
          firstChunk: dv.getUint32(ep),
          samplesPerChunk: dv.getUint32(ep + 4)
        });
      }
      if (!entries.length || entries[0].firstChunk !== 1) {
        errors.push({ code: 'MP4_BAD_STSC', message: '轨道 ' + trackId + ' stsc 第一条不是从 chunk 1 开始' });
      }
      var sampleCursor = 0;
      var eIdx = 0;
      for (var ch = 1; ch <= chunkCount; ch++) {
        while (eIdx + 1 < entries.length && entries[eIdx + 1].firstChunk <= ch) eIdx++;
        var spc = entries.length ? entries[eIdx].samplesPerChunk : 0;
        if (sampleCursor + spc > sampleCount) {
          errors.push({ code: 'MP4_SAMPLE_COUNT_MISMATCH', message: '轨道 ' + trackId + ' stsc 展开的样本数超过 stsz（' + sampleCount + '）' });
          break;
        }
        var bytes = 0;
        for (var k = 0; k < spc; k++) {
          bytes += fixedSize || sizes[sampleCursor + k] || 0;
        }
        var offv = offsets[ch - 1];
        if (typeof offv === 'number' && chunkCount) {
          var inRange = false;
          for (var mr = 0; mr < mdatRanges.length; mr++) {
            if (offv >= mdatRanges[mr].payload && offv + bytes <= mdatRanges[mr].end) { inRange = true; break; }
          }
          if (!inRange) {
            errors.push({
              code: 'MP4_CHUNK_OFFSET_OOB',
              message: '轨道 ' + trackId + ' chunk ' + ch + ' 偏移越界（offset=' + offv + ', bytes=' + bytes + '）'
            });
            break;
          }
          chunkOrder.push({ off: offv, bytes: bytes, trackId: trackId });
        }
        sampleCursor += spc;
      }
      if (sampleCursor !== sampleCount && !errors.some(function (e) { return e.code === 'MP4_SAMPLE_COUNT_MISMATCH'; })) {
        errors.push({ code: 'MP4_SAMPLE_COUNT_MISMATCH', message: '轨道 ' + trackId + ' stsc 展开样本数 ' + sampleCursor + ' != stsz ' + sampleCount });
      }
    }

    // mdhd 时长与样本时长之和是否一致（超过 100ms 视为 warning）
    var durationMs = totalDur / timescale * 1000;
    if (mdhdDuration) {
      var mdhdMs = mdhdDuration / timescale * 1000;
      if (Math.abs(mdhdMs - durationMs) > 100) {
        warnings.push({ code: 'MP4_MDHD_DURATION_MISMATCH', message: '轨道 ' + trackId + ' mdhd 时长 ' + Math.round(mdhdMs) + 'ms != 样本时长 ' + Math.round(durationMs) + 'ms' });
      }
    }

    return {
      trackId: trackId,
      kind: kind,
      codec: codec,
      timescale: timescale,
      sampleCount: sampleCount,
      chunkCount: chunkCount,
      durationMs: Math.round(durationMs * 100) / 100,
      maxDeltaMs: Math.round(maxDelta / timescale * 1000 * 100) / 100,
      gapCount: gapCount,
      monotonic: monotonic,
      _chunkOrder: chunkOrder
    };
  }

  function validate(input) {
    var errors = [];
    var warnings = [];
    var u8 = toU8(input);
    var report = {
      ok: false, errors: errors, warnings: warnings, tracks: [],
      topBoxes: [], moovBeforeMdat: false, fragmented: false, interleaved: true,
      mdat: null, movieDurationMs: 0
    };
    if (!u8 || u8.length < 8) {
      errors.push({ code: 'MP4_EMPTY', message: '输入为空或过短' });
      return report;
    }
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var top = parseBoxes(u8, dv, 0, u8.length, errors);
    report.topBoxes = top.map(function (b) { return b.type; });

    var ftyp = child(top, 'ftyp');
    var moov = child(top, 'moov');
    var mdats = children(top, 'mdat');
    var moofs = children(top, 'moof');
    if (!ftyp) errors.push({ code: 'MP4_NO_FTYP', message: '缺少 ftyp' });
    if (moofs.length) {
      report.fragmented = true;
      errors.push({ code: 'MP4_FRAGMENTED', message: '出现 ' + moofs.length + ' 个 moof（要求渐进式 MP4）' });
    }
    if (!moov) errors.push({ code: 'MP4_NO_MOOV', message: '缺少 moov' });
    if (!mdats.length) errors.push({ code: 'MP4_NO_MDAT', message: '缺少 mdat' });
    if (moov && mdats.length) {
      report.moovBeforeMdat = moov.start < mdats[0].start;
      if (!report.moovBeforeMdat) errors.push({ code: 'MP4_MOOV_AFTER_MDAT', message: 'moov 位于 mdat 之后（不可流式播放）' });
    }
    if (!mdats.length) return report;

    // 第一块 mdat 的数据区（大文件/多 mdat 都按各自数据区判断）
    var mdatRanges = mdats.map(function (m) { return { payload: m.payload, end: m.end, start: m.start, size: m.size }; });
    report.mdat = { offset: mdats[0].payload, size: mdats[0].end - mdats[0].payload };

    if (moov) {
      var mk = parseBoxes(u8, dv, moov.payload, moov.end, errors);
      var mvhd = child(mk, 'mvhd');
      if (mvhd) {
        var v = u8[mvhd.payload];
        var mts = v === 1 ? dv.getUint32(mvhd.payload + 20) : dv.getUint32(mvhd.payload + 12);
        var mdur = v === 1 ? readU64(dv, mvhd.payload + 24) : dv.getUint32(mvhd.payload + 16);
        report.movieDurationMs = mts ? Math.round(mdur / mts * 1000 * 100) / 100 : 0;
      } else {
        errors.push({ code: 'MP4_NO_MVHD', message: 'moov 缺少 mvhd' });
      }
      var traks = children(mk, 'trak');
      if (!traks.length) errors.push({ code: 'MP4_NO_TRAK', message: 'moov 里没有 trak' });
      var allChunks = [];
      traks.forEach(function (tr) {
        var t = parseTrak(u8, dv, tr, mdatRanges, errors, warnings);
        if (t) {
          if (t._chunkOrder) { allChunks = allChunks.concat(t._chunkOrder); delete t._chunkOrder; }
          report.tracks.push(t);
        }
      });
      // 时长一致性：mvhd 时长应接近最长轨道时长（容差 200ms）
      if (report.movieDurationMs && report.tracks.length) {
        var maxTrackMs = 0;
        report.tracks.forEach(function (t) { if (t.durationMs > maxTrackMs) maxTrackMs = t.durationMs; });
        if (Math.abs(report.movieDurationMs - maxTrackMs) > 200) {
          warnings.push({ code: 'MP4_MVHD_DURATION_MISMATCH', message: 'mvhd 时长 ' + report.movieDurationMs + 'ms 与最长轨道 ' + Math.round(maxTrackMs) + 'ms 偏差较大' });
        }
      }
      // 交织校验：多轨且每条轨多个 chunk 时，不允许"先整条 A 再整条 B"
      var multiTracks = report.tracks.filter(function (t) { return t.chunkCount > 1; });
      if (multiTracks.length >= 2) {
        allChunks.sort(function (a, b) { return a.off - b.off; });
        var runs = 0, prev = null;
        for (var ci = 0; ci < allChunks.length; ci++) {
          if (allChunks[ci].trackId !== prev) { runs++; prev = allChunks[ci].trackId; }
        }
        report.interleaved = runs > report.tracks.length;
        if (!report.interleaved) {
          warnings.push({ code: 'MP4_NOT_INTERLEAVED', message: '音视频 chunk 未交织（按整轨顺序存放）' });
        }
      }
    }
    report.ok = errors.length === 0;
    return report;
  }

  return { validate: validate };
});
