var MCTS = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // mcts-entry.js
  var mcts_entry_exports = {};
  __export(mcts_entry_exports, {
    DemuxErrors: () => demux_errors_default,
    MP4Remuxer: () => mp4_remuxer_default,
    MediaInfo: () => media_info_default,
    TSDemuxer: () => ts_demuxer_default,
    default: () => mcts_entry_default
  });

  // shims/events.js
  var EventEmitter = class {
    constructor() {
      this._map = /* @__PURE__ */ Object.create(null);
    }
    on(ev, fn) {
      (this._map[ev] = this._map[ev] || []).push(fn);
      return this;
    }
    addListener(ev, fn) {
      return this.on(ev, fn);
    }
    once(ev, fn) {
      const wrap = (...a) => {
        this.off(ev, wrap);
        fn(...a);
      };
      return this.on(ev, wrap);
    }
    off(ev, fn) {
      const arr = this._map[ev];
      if (!arr) return this;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
      return this;
    }
    removeListener(ev, fn) {
      return this.off(ev, fn);
    }
    removeAllListeners(ev) {
      if (ev) delete this._map[ev];
      else this._map = /* @__PURE__ */ Object.create(null);
      return this;
    }
    emit(ev, ...args) {
      (this._map[ev] || []).slice().forEach((fn) => {
        try {
          fn(...args);
        } catch (e) {
        }
      });
      return true;
    }
  };
  var events_default = EventEmitter;

  // node_modules/mpegts.js/src/utils/logger.js
  var Log = class _Log {
    static e(tag, msg) {
      if (!tag || _Log.FORCE_GLOBAL_TAG)
        tag = _Log.GLOBAL_TAG;
      let str = `[${tag}] > ${msg}`;
      if (_Log.ENABLE_CALLBACK) {
        _Log.emitter.emit("log", "error", str);
      }
      if (!_Log.ENABLE_ERROR) {
        return;
      }
      if (console.error) {
        console.error(str);
      } else if (console.warn) {
        console.warn(str);
      } else {
        console.log(str);
      }
    }
    static i(tag, msg) {
      if (!tag || _Log.FORCE_GLOBAL_TAG)
        tag = _Log.GLOBAL_TAG;
      let str = `[${tag}] > ${msg}`;
      if (_Log.ENABLE_CALLBACK) {
        _Log.emitter.emit("log", "info", str);
      }
      if (!_Log.ENABLE_INFO) {
        return;
      }
      if (console.info) {
        console.info(str);
      } else {
        console.log(str);
      }
    }
    static w(tag, msg) {
      if (!tag || _Log.FORCE_GLOBAL_TAG)
        tag = _Log.GLOBAL_TAG;
      let str = `[${tag}] > ${msg}`;
      if (_Log.ENABLE_CALLBACK) {
        _Log.emitter.emit("log", "warn", str);
      }
      if (!_Log.ENABLE_WARN) {
        return;
      }
      if (console.warn) {
        console.warn(str);
      } else {
        console.log(str);
      }
    }
    static d(tag, msg) {
      if (!tag || _Log.FORCE_GLOBAL_TAG)
        tag = _Log.GLOBAL_TAG;
      let str = `[${tag}] > ${msg}`;
      if (_Log.ENABLE_CALLBACK) {
        _Log.emitter.emit("log", "debug", str);
      }
      if (!_Log.ENABLE_DEBUG) {
        return;
      }
      if (console.debug) {
        console.debug(str);
      } else {
        console.log(str);
      }
    }
    static v(tag, msg) {
      if (!tag || _Log.FORCE_GLOBAL_TAG)
        tag = _Log.GLOBAL_TAG;
      let str = `[${tag}] > ${msg}`;
      if (_Log.ENABLE_CALLBACK) {
        _Log.emitter.emit("log", "verbose", str);
      }
      if (!_Log.ENABLE_VERBOSE) {
        return;
      }
      console.log(str);
    }
  };
  Log.GLOBAL_TAG = "mpegts.js";
  Log.FORCE_GLOBAL_TAG = false;
  Log.ENABLE_ERROR = true;
  Log.ENABLE_INFO = true;
  Log.ENABLE_WARN = true;
  Log.ENABLE_DEBUG = true;
  Log.ENABLE_VERBOSE = true;
  Log.ENABLE_CALLBACK = false;
  Log.emitter = new events_default();
  var logger_default = Log;

  // node_modules/mpegts.js/src/core/media-info.js
  var MediaInfo = class {
    constructor() {
      this.mimeType = null;
      this.duration = null;
      this.hasAudio = null;
      this.hasVideo = null;
      this.audioCodec = null;
      this.videoCodec = null;
      this.audioDataRate = null;
      this.videoDataRate = null;
      this.audioSampleRate = null;
      this.audioChannelCount = null;
      this.width = null;
      this.height = null;
      this.fps = null;
      this.profile = null;
      this.level = null;
      this.refFrames = null;
      this.chromaFormat = null;
      this.sarNum = null;
      this.sarDen = null;
      this.metadata = null;
      this.segments = null;
      this.segmentCount = null;
      this.hasKeyframesIndex = null;
      this.keyframesIndex = null;
    }
    isComplete() {
      let audioInfoComplete = this.hasAudio === false || this.hasAudio === true && this.audioCodec != null && this.audioSampleRate != null && this.audioChannelCount != null;
      let videoInfoComplete = this.hasVideo === false || this.hasVideo === true && this.videoCodec != null && this.width != null && this.height != null && this.fps != null && this.profile != null && this.level != null && this.refFrames != null && this.chromaFormat != null && this.sarNum != null && this.sarDen != null;
      return this.mimeType != null && audioInfoComplete && videoInfoComplete;
    }
    isSeekable() {
      return this.hasKeyframesIndex === true;
    }
    getNearestKeyframe(milliseconds) {
      if (this.keyframesIndex == null) {
        return null;
      }
      let table = this.keyframesIndex;
      let keyframeIdx = this._search(table.times, milliseconds);
      return {
        index: keyframeIdx,
        milliseconds: table.times[keyframeIdx],
        fileposition: table.filepositions[keyframeIdx]
      };
    }
    _search(list, value) {
      let idx = 0;
      let last = list.length - 1;
      let mid = 0;
      let lbound = 0;
      let ubound = last;
      if (value < list[0]) {
        idx = 0;
        lbound = ubound + 1;
      }
      while (lbound <= ubound) {
        mid = lbound + Math.floor((ubound - lbound) / 2);
        if (mid === last || value >= list[mid] && value < list[mid + 1]) {
          idx = mid;
          break;
        } else if (list[mid] < value) {
          lbound = mid + 1;
        } else {
          ubound = mid - 1;
        }
      }
      return idx;
    }
  };
  var media_info_default = MediaInfo;

  // node_modules/mpegts.js/src/utils/exception.js
  var RuntimeException = class {
    constructor(message) {
      this._message = message;
    }
    get name() {
      return "RuntimeException";
    }
    get message() {
      return this._message;
    }
    toString() {
      return this.name + ": " + this.message;
    }
  };
  var IllegalStateException = class extends RuntimeException {
    constructor(message) {
      super(message);
    }
    get name() {
      return "IllegalStateException";
    }
  };
  var InvalidArgumentException = class extends RuntimeException {
    constructor(message) {
      super(message);
    }
    get name() {
      return "InvalidArgumentException";
    }
  };

  // node_modules/mpegts.js/src/demux/base-demuxer.ts
  var BaseDemuxer = class {
    onError;
    onMediaInfo;
    onMetaDataArrived;
    onTrackMetadata;
    onDataAvailable;
    onTimedID3Metadata;
    onSMPTE2038Metadata;
    onSCTE35Metadata;
    onPESPrivateData;
    onPESPrivateDataDescriptor;
    constructor() {
    }
    destroy() {
      this.onError = null;
      this.onMediaInfo = null;
      this.onMetaDataArrived = null;
      this.onTrackMetadata = null;
      this.onDataAvailable = null;
      this.onTimedID3Metadata = null;
      this.onSMPTE2038Metadata = null;
      this.onSCTE35Metadata = null;
      this.onPESPrivateData = null;
      this.onPESPrivateDataDescriptor = null;
    }
  };

  // node_modules/mpegts.js/src/demux/pat-pmt-pes.ts
  var PAT = class {
    version_number;
    network_pid;
    // program_number -> pmt_pid
    program_pmt_pid = {};
  };
  var PMT = class {
    program_number;
    version_number;
    pcr_pid;
    // pid -> stream_type
    pid_stream_type = {};
    common_pids = {
      h264: void 0,
      h265: void 0,
      adts_aac: void 0,
      loas_aac: void 0,
      opus: void 0,
      ac3: void 0,
      mp3: void 0
    };
    pes_private_data_pids = {};
    timed_id3_pids = {};
    scte_35_pids = {};
    smpte2038_pids = {};
  };
  var PESData = class {
    pid;
    data;
    stream_type;
    file_position;
    random_access_indicator;
  };
  var SectionData = class {
    pid;
    data;
    file_position;
    random_access_indicator;
  };
  var SliceQueue = class {
    slices = [];
    total_length = 0;
    expected_length = 0;
    file_position = 0;
    random_access_indicator;
  };

  // node_modules/mpegts.js/src/demux/h264.ts
  var H264NaluPayload = class {
    type;
    data;
  };
  var H264NaluAVC1 = class {
    type;
    data;
    constructor(nalu) {
      let nalu_size = nalu.data.byteLength;
      this.type = nalu.type;
      this.data = new Uint8Array(4 + nalu_size);
      let v = new DataView(this.data.buffer);
      v.setUint32(0, nalu_size);
      this.data.set(nalu.data, 4);
    }
  };
  var H264AnnexBParser = class {
    TAG = "H264AnnexBParser";
    data_;
    current_startcode_offset_ = 0;
    eof_flag_ = false;
    constructor(data) {
      this.data_ = data;
      this.current_startcode_offset_ = this.findNextStartCodeOffset(0);
      if (this.eof_flag_) {
        logger_default.e(this.TAG, "Could not find H264 startcode until payload end!");
      }
    }
    findNextStartCodeOffset(start_offset) {
      let i = start_offset;
      let data = this.data_;
      while (true) {
        if (i + 3 >= data.byteLength) {
          this.eof_flag_ = true;
          return data.byteLength;
        }
        let uint32 = data[i + 0] << 24 | data[i + 1] << 16 | data[i + 2] << 8 | data[i + 3];
        let uint24 = data[i + 0] << 16 | data[i + 1] << 8 | data[i + 2];
        if (uint32 === 1 || uint24 === 1) {
          return i;
        } else {
          i++;
        }
      }
    }
    readNextNaluPayload() {
      let data = this.data_;
      let nalu_payload = null;
      while (nalu_payload == null) {
        if (this.eof_flag_) {
          break;
        }
        let startcode_offset = this.current_startcode_offset_;
        let offset = startcode_offset;
        let u32 = data[offset] << 24 | data[offset + 1] << 16 | data[offset + 2] << 8 | data[offset + 3];
        if (u32 === 1) {
          offset += 4;
        } else {
          offset += 3;
        }
        let nalu_type = data[offset] & 31;
        let forbidden_bit = (data[offset] & 128) >>> 7;
        let next_startcode_offset = this.findNextStartCodeOffset(offset);
        this.current_startcode_offset_ = next_startcode_offset;
        if (nalu_type >= 14 /* kReserved0 */) {
          continue;
        }
        if (forbidden_bit !== 0) {
          continue;
        }
        let payload_data = data.subarray(offset, next_startcode_offset);
        nalu_payload = new H264NaluPayload();
        nalu_payload.type = nalu_type;
        nalu_payload.data = payload_data;
      }
      return nalu_payload;
    }
  };
  var AVCDecoderConfigurationRecord = class {
    data;
    // sps, pps: require Nalu without 4 byte length-header
    constructor(sps, pps, sps_details) {
      let length = 6 + 2 + sps.byteLength + 1 + 2 + pps.byteLength;
      let need_extra_fields = false;
      if (sps[3] !== 66 && sps[3] !== 77 && sps[3] !== 88) {
        need_extra_fields = true;
        length += 4;
      }
      let data = this.data = new Uint8Array(length);
      data[0] = 1;
      data[1] = sps[1];
      data[2] = sps[2];
      data[3] = sps[3];
      data[4] = 255;
      data[5] = 224 | 1;
      let sps_length = sps.byteLength;
      data[6] = sps_length >>> 8;
      data[7] = sps_length & 255;
      let offset = 8;
      data.set(sps, 8);
      offset += sps_length;
      data[offset] = 1;
      let pps_length = pps.byteLength;
      data[offset + 1] = pps_length >>> 8;
      data[offset + 2] = pps_length & 255;
      data.set(pps, offset + 3);
      offset += 3 + pps_length;
      if (need_extra_fields) {
        data[offset] = 252 | sps_details.chroma_format_idc;
        data[offset + 1] = 248 | sps_details.bit_depth_luma - 8;
        data[offset + 2] = 248 | sps_details.bit_depth_chroma - 8;
        data[offset + 3] = 0;
        offset += 4;
      }
    }
    getData() {
      return this.data;
    }
  };

  // node_modules/mpegts.js/src/demux/exp-golomb.js
  var ExpGolomb = class {
    constructor(uint8array) {
      this.TAG = "ExpGolomb";
      this._buffer = uint8array;
      this._buffer_index = 0;
      this._total_bytes = uint8array.byteLength;
      this._total_bits = uint8array.byteLength * 8;
      this._current_word = 0;
      this._current_word_bits_left = 0;
    }
    destroy() {
      this._buffer = null;
    }
    _fillCurrentWord() {
      let buffer_bytes_left = this._total_bytes - this._buffer_index;
      if (buffer_bytes_left <= 0)
        throw new IllegalStateException("ExpGolomb: _fillCurrentWord() but no bytes available");
      let bytes_read = Math.min(4, buffer_bytes_left);
      let word = new Uint8Array(4);
      word.set(this._buffer.subarray(this._buffer_index, this._buffer_index + bytes_read));
      this._current_word = new DataView(word.buffer).getUint32(0, false);
      this._buffer_index += bytes_read;
      this._current_word_bits_left = bytes_read * 8;
    }
    readBits(bits) {
      if (bits > 32)
        throw new InvalidArgumentException("ExpGolomb: readBits() bits exceeded max 32bits!");
      if (bits <= this._current_word_bits_left) {
        let result3 = this._current_word >>> 32 - bits;
        this._current_word <<= bits;
        this._current_word_bits_left -= bits;
        return result3;
      }
      let result = this._current_word_bits_left ? this._current_word : 0;
      result = result >>> 32 - this._current_word_bits_left;
      let bits_need_left = bits - this._current_word_bits_left;
      this._fillCurrentWord();
      let bits_read_next = Math.min(bits_need_left, this._current_word_bits_left);
      let result2 = this._current_word >>> 32 - bits_read_next;
      this._current_word <<= bits_read_next;
      this._current_word_bits_left -= bits_read_next;
      result = result << bits_read_next | result2;
      return result;
    }
    readBool() {
      return this.readBits(1) === 1;
    }
    readByte() {
      return this.readBits(8);
    }
    _skipLeadingZero() {
      let zero_count;
      for (zero_count = 0; zero_count < this._current_word_bits_left; zero_count++) {
        if (0 !== (this._current_word & 2147483648 >>> zero_count)) {
          this._current_word <<= zero_count;
          this._current_word_bits_left -= zero_count;
          return zero_count;
        }
      }
      this._fillCurrentWord();
      return zero_count + this._skipLeadingZero();
    }
    readUEG() {
      let leading_zeros = this._skipLeadingZero();
      return this.readBits(leading_zeros + 1) - 1;
    }
    readSEG() {
      let value = this.readUEG();
      if (value & 1) {
        return value + 1 >>> 1;
      } else {
        return -1 * (value >>> 1);
      }
    }
  };
  var exp_golomb_default = ExpGolomb;

  // node_modules/mpegts.js/src/demux/sps-parser.js
  var SPSParser = class _SPSParser {
    static _ebsp2rbsp(uint8array) {
      let src = uint8array;
      let src_length = src.byteLength;
      let dst = new Uint8Array(src_length);
      let dst_idx = 0;
      for (let i = 0; i < src_length; i++) {
        if (i >= 2) {
          if (src[i] === 3 && src[i - 1] === 0 && src[i - 2] === 0) {
            continue;
          }
        }
        dst[dst_idx] = src[i];
        dst_idx++;
      }
      return new Uint8Array(dst.buffer, 0, dst_idx);
    }
    static parseSPS(uint8array) {
      let codec_array = uint8array.subarray(1, 4);
      let codec_mimetype = "avc1.";
      for (let j = 0; j < 3; j++) {
        let h = codec_array[j].toString(16);
        if (h.length < 2) {
          h = "0" + h;
        }
        codec_mimetype += h;
      }
      let rbsp = _SPSParser._ebsp2rbsp(uint8array);
      let gb = new exp_golomb_default(rbsp);
      gb.readByte();
      let profile_idc = gb.readByte();
      gb.readByte();
      let level_idc = gb.readByte();
      gb.readUEG();
      let profile_string = _SPSParser.getProfileString(profile_idc);
      let level_string = _SPSParser.getLevelString(level_idc);
      let chroma_format_idc = 1;
      let chroma_format = 420;
      let chroma_format_table = [0, 420, 422, 444];
      let bit_depth_luma = 8;
      let bit_depth_chroma = 8;
      if (profile_idc === 100 || profile_idc === 110 || profile_idc === 122 || profile_idc === 244 || profile_idc === 44 || profile_idc === 83 || profile_idc === 86 || profile_idc === 118 || profile_idc === 128 || profile_idc === 138 || profile_idc === 144) {
        chroma_format_idc = gb.readUEG();
        if (chroma_format_idc === 3) {
          gb.readBits(1);
        }
        if (chroma_format_idc <= 3) {
          chroma_format = chroma_format_table[chroma_format_idc];
        }
        bit_depth_luma = gb.readUEG() + 8;
        bit_depth_chroma = gb.readUEG() + 8;
        gb.readBits(1);
        if (gb.readBool()) {
          let scaling_list_count = chroma_format_idc !== 3 ? 8 : 12;
          for (let i = 0; i < scaling_list_count; i++) {
            if (gb.readBool()) {
              if (i < 6) {
                _SPSParser._skipScalingList(gb, 16);
              } else {
                _SPSParser._skipScalingList(gb, 64);
              }
            }
          }
        }
      }
      gb.readUEG();
      let pic_order_cnt_type = gb.readUEG();
      if (pic_order_cnt_type === 0) {
        gb.readUEG();
      } else if (pic_order_cnt_type === 1) {
        gb.readBits(1);
        gb.readSEG();
        gb.readSEG();
        let num_ref_frames_in_pic_order_cnt_cycle = gb.readUEG();
        for (let i = 0; i < num_ref_frames_in_pic_order_cnt_cycle; i++) {
          gb.readSEG();
        }
      }
      let ref_frames = gb.readUEG();
      gb.readBits(1);
      let pic_width_in_mbs_minus1 = gb.readUEG();
      let pic_height_in_map_units_minus1 = gb.readUEG();
      let frame_mbs_only_flag = gb.readBits(1);
      if (frame_mbs_only_flag === 0) {
        gb.readBits(1);
      }
      gb.readBits(1);
      let frame_crop_left_offset = 0;
      let frame_crop_right_offset = 0;
      let frame_crop_top_offset = 0;
      let frame_crop_bottom_offset = 0;
      let frame_cropping_flag = gb.readBool();
      if (frame_cropping_flag) {
        frame_crop_left_offset = gb.readUEG();
        frame_crop_right_offset = gb.readUEG();
        frame_crop_top_offset = gb.readUEG();
        frame_crop_bottom_offset = gb.readUEG();
      }
      let sar_width = 1, sar_height = 1;
      let fps = 0, fps_fixed = true, fps_num = 0, fps_den = 0;
      let vui_parameters_present_flag = gb.readBool();
      if (vui_parameters_present_flag) {
        if (gb.readBool()) {
          let aspect_ratio_idc = gb.readByte();
          let sar_w_table = [1, 12, 10, 16, 40, 24, 20, 32, 80, 18, 15, 64, 160, 4, 3, 2];
          let sar_h_table = [1, 11, 11, 11, 33, 11, 11, 11, 33, 11, 11, 33, 99, 3, 2, 1];
          if (aspect_ratio_idc > 0 && aspect_ratio_idc < 16) {
            sar_width = sar_w_table[aspect_ratio_idc - 1];
            sar_height = sar_h_table[aspect_ratio_idc - 1];
          } else if (aspect_ratio_idc === 255) {
            sar_width = gb.readByte() << 8 | gb.readByte();
            sar_height = gb.readByte() << 8 | gb.readByte();
          }
        }
        if (gb.readBool()) {
          gb.readBool();
        }
        if (gb.readBool()) {
          gb.readBits(4);
          if (gb.readBool()) {
            gb.readBits(24);
          }
        }
        if (gb.readBool()) {
          gb.readUEG();
          gb.readUEG();
        }
        if (gb.readBool()) {
          let num_units_in_tick = gb.readBits(32);
          let time_scale = gb.readBits(32);
          fps_fixed = gb.readBool();
          fps_num = time_scale;
          fps_den = num_units_in_tick * 2;
          fps = fps_num / fps_den;
        }
      }
      let sarScale = 1;
      if (sar_width !== 1 || sar_height !== 1) {
        sarScale = sar_width / sar_height;
      }
      let crop_unit_x = 0, crop_unit_y = 0;
      if (chroma_format_idc === 0) {
        crop_unit_x = 1;
        crop_unit_y = 2 - frame_mbs_only_flag;
      } else {
        let sub_wc = chroma_format_idc === 3 ? 1 : 2;
        let sub_hc = chroma_format_idc === 1 ? 2 : 1;
        crop_unit_x = sub_wc;
        crop_unit_y = sub_hc * (2 - frame_mbs_only_flag);
      }
      let codec_width = (pic_width_in_mbs_minus1 + 1) * 16;
      let codec_height = (2 - frame_mbs_only_flag) * ((pic_height_in_map_units_minus1 + 1) * 16);
      codec_width -= (frame_crop_left_offset + frame_crop_right_offset) * crop_unit_x;
      codec_height -= (frame_crop_top_offset + frame_crop_bottom_offset) * crop_unit_y;
      let present_width = Math.ceil(codec_width * sarScale);
      gb.destroy();
      gb = null;
      return {
        codec_mimetype,
        profile_idc,
        level_idc,
        profile_string,
        // baseline, high, high10, ...
        level_string,
        // 3, 3.1, 4, 4.1, 5, 5.1, ...
        chroma_format_idc,
        bit_depth: bit_depth_luma,
        // 8bit, 10bit, ...
        bit_depth_luma,
        bit_depth_chroma,
        ref_frames,
        chroma_format,
        // 4:2:0, 4:2:2, ...
        chroma_format_string: _SPSParser.getChromaFormatString(chroma_format),
        frame_rate: {
          fixed: fps_fixed,
          fps,
          fps_den,
          fps_num
        },
        sar_ratio: {
          width: sar_width,
          height: sar_height
        },
        codec_size: {
          width: codec_width,
          height: codec_height
        },
        present_size: {
          width: present_width,
          height: codec_height
        }
      };
    }
    static _skipScalingList(gb, count) {
      let last_scale = 8, next_scale = 8;
      let delta_scale = 0;
      for (let i = 0; i < count; i++) {
        if (next_scale !== 0) {
          delta_scale = gb.readSEG();
          next_scale = (last_scale + delta_scale + 256) % 256;
        }
        last_scale = next_scale === 0 ? last_scale : next_scale;
      }
    }
    static getProfileString(profile_idc) {
      switch (profile_idc) {
        case 66:
          return "Baseline";
        case 77:
          return "Main";
        case 88:
          return "Extended";
        case 100:
          return "High";
        case 110:
          return "High10";
        case 122:
          return "High422";
        case 244:
          return "High444";
        default:
          return "Unknown";
      }
    }
    static getLevelString(level_idc) {
      return (level_idc / 10).toFixed(1);
    }
    static getChromaFormatString(chroma) {
      switch (chroma) {
        case 420:
          return "4:2:0";
        case 422:
          return "4:2:2";
        case 444:
          return "4:4:4";
        default:
          return "Unknown";
      }
    }
  };
  var sps_parser_default = SPSParser;

  // node_modules/mpegts.js/src/demux/mpeg4-audio.ts
  var MPEG4SamplingFrequencies = [
    96e3,
    88200,
    64e3,
    48e3,
    44100,
    32e3,
    24e3,
    22050,
    16e3,
    12e3,
    11025,
    8e3,
    7350
  ];

  // node_modules/mpegts.js/src/demux/aac.ts
  var AACFrame = class {
    audio_object_type;
    sampling_freq_index;
    sampling_frequency;
    channel_config;
    data;
  };
  var LOASAACFrame = class extends AACFrame {
    other_data_present;
  };
  var AACADTSParser = class {
    TAG = "AACADTSParser";
    data_;
    current_syncword_offset_;
    eof_flag_;
    has_last_incomplete_data;
    constructor(data) {
      this.data_ = data;
      this.current_syncword_offset_ = this.findNextSyncwordOffset(0);
      if (this.eof_flag_) {
        logger_default.e(this.TAG, `Could not found ADTS syncword until payload end`);
      }
    }
    findNextSyncwordOffset(syncword_offset) {
      let i = syncword_offset;
      let data = this.data_;
      while (true) {
        if (i + 7 >= data.byteLength) {
          this.eof_flag_ = true;
          return data.byteLength;
        }
        let syncword = (data[i + 0] << 8 | data[i + 1]) >>> 4;
        if (syncword === 4095) {
          return i;
        } else {
          i++;
        }
      }
    }
    readNextAACFrame() {
      let data = this.data_;
      let aac_frame = null;
      while (aac_frame == null) {
        if (this.eof_flag_) {
          break;
        }
        let syncword_offset = this.current_syncword_offset_;
        let offset = syncword_offset;
        let ID = (data[offset + 1] & 8) >>> 3;
        let layer = (data[offset + 1] & 6) >>> 1;
        let protection_absent = data[offset + 1] & 1;
        let profile = (data[offset + 2] & 192) >>> 6;
        let sampling_frequency_index = (data[offset + 2] & 60) >>> 2;
        let channel_configuration = (data[offset + 2] & 1) << 2 | (data[offset + 3] & 192) >>> 6;
        let aac_frame_length = (data[offset + 3] & 3) << 11 | data[offset + 4] << 3 | (data[offset + 5] & 224) >>> 5;
        let number_of_raw_data_blocks_in_frame = data[offset + 6] & 3;
        if (offset + aac_frame_length > this.data_.byteLength) {
          this.eof_flag_ = true;
          this.has_last_incomplete_data = true;
          break;
        }
        let adts_header_length = protection_absent === 1 ? 7 : 9;
        let adts_frame_payload_length = aac_frame_length - adts_header_length;
        offset += adts_header_length;
        let next_syncword_offset = this.findNextSyncwordOffset(offset + adts_frame_payload_length);
        this.current_syncword_offset_ = next_syncword_offset;
        if (ID !== 0 && ID !== 1 || layer !== 0) {
          continue;
        }
        let frame_data = data.subarray(offset, offset + adts_frame_payload_length);
        aac_frame = new AACFrame();
        aac_frame.audio_object_type = profile + 1;
        aac_frame.sampling_freq_index = sampling_frequency_index;
        aac_frame.sampling_frequency = MPEG4SamplingFrequencies[sampling_frequency_index];
        aac_frame.channel_config = channel_configuration;
        aac_frame.data = frame_data;
      }
      return aac_frame;
    }
    hasIncompleteData() {
      return this.has_last_incomplete_data;
    }
    getIncompleteData() {
      if (!this.has_last_incomplete_data) {
        return null;
      }
      return this.data_.subarray(this.current_syncword_offset_);
    }
  };
  var AACLOASParser = class {
    TAG = "AACLOASParser";
    data_;
    current_syncword_offset_;
    eof_flag_;
    has_last_incomplete_data;
    constructor(data) {
      this.data_ = data;
      this.current_syncword_offset_ = this.findNextSyncwordOffset(0);
      if (this.eof_flag_) {
        logger_default.e(this.TAG, `Could not found LOAS syncword until payload end`);
      }
    }
    findNextSyncwordOffset(syncword_offset) {
      let i = syncword_offset;
      let data = this.data_;
      while (true) {
        if (i + 1 >= data.byteLength) {
          this.eof_flag_ = true;
          return data.byteLength;
        }
        let syncword = data[i + 0] << 3 | data[i + 1] >>> 5;
        if (syncword === 695) {
          return i;
        } else {
          i++;
        }
      }
    }
    getLATMValue(gb) {
      let bytesForValue = gb.readBits(2);
      let value = 0;
      for (let i = 0; i <= bytesForValue; i++) {
        value = value << 8;
        value = value | gb.readByte();
      }
      return value;
    }
    readNextAACFrame(privious) {
      let data = this.data_;
      let aac_frame = null;
      while (aac_frame == null) {
        if (this.eof_flag_) {
          break;
        }
        let syncword_offset = this.current_syncword_offset_;
        let offset = syncword_offset;
        let audioMuxLengthBytes = (data[offset + 1] & 31) << 8 | data[offset + 2];
        if (offset + 3 + audioMuxLengthBytes >= this.data_.byteLength) {
          this.eof_flag_ = true;
          this.has_last_incomplete_data = true;
          break;
        }
        let gb = new exp_golomb_default(data.subarray(offset + 3, offset + 3 + audioMuxLengthBytes));
        let useSameStreamMux = gb.readBool();
        let streamMuxConfig = null;
        if (!useSameStreamMux) {
          let audioMuxVersion = gb.readBool();
          let audioMuxVersionA = audioMuxVersion && gb.readBool();
          if (audioMuxVersionA) {
            logger_default.e(this.TAG, "audioMuxVersionA is Not Supported");
            gb.destroy();
            break;
          }
          if (audioMuxVersion) {
            this.getLATMValue(gb);
          }
          let allStreamsSameTimeFraming = gb.readBool();
          if (!allStreamsSameTimeFraming) {
            logger_default.e(this.TAG, "allStreamsSameTimeFraming zero is Not Supported");
            gb.destroy();
            break;
          }
          let numSubFrames = gb.readBits(6);
          if (numSubFrames !== 0) {
            logger_default.e(this.TAG, "more than 2 numSubFrames Not Supported");
            gb.destroy();
            break;
          }
          let numProgram = gb.readBits(4);
          if (numProgram !== 0) {
            logger_default.e(this.TAG, "more than 2 numProgram Not Supported");
            gb.destroy();
            break;
          }
          let numLayer = gb.readBits(3);
          if (numLayer !== 0) {
            logger_default.e(this.TAG, "more than 2 numLayer Not Supported");
            gb.destroy();
            break;
          }
          let fillBits = audioMuxVersion ? this.getLATMValue(gb) : 0;
          let audio_object_type = gb.readBits(5);
          fillBits -= 5;
          let sampling_freq_index = gb.readBits(4);
          fillBits -= 4;
          let channel_config = gb.readBits(4);
          fillBits -= 4;
          gb.readBits(3);
          fillBits -= 3;
          if (fillBits > 0) {
            gb.readBits(fillBits);
          }
          let frameLengthType = gb.readBits(3);
          if (frameLengthType === 0) {
            gb.readByte();
          } else {
            logger_default.e(this.TAG, `frameLengthType = ${frameLengthType}. Only frameLengthType = 0 Supported`);
            gb.destroy();
            break;
          }
          let otherDataPresent = gb.readBool();
          if (otherDataPresent) {
            if (audioMuxVersion) {
              this.getLATMValue(gb);
            } else {
              let otherDataLenBits = 0;
              while (true) {
                otherDataLenBits = otherDataLenBits << 8;
                let otherDataLenEsc = gb.readBool();
                let otherDataLenTmp = gb.readByte();
                otherDataLenBits += otherDataLenTmp;
                if (!otherDataLenEsc) {
                  break;
                }
              }
              console.log(otherDataLenBits);
            }
          }
          let crcCheckPresent = gb.readBool();
          if (crcCheckPresent) {
            gb.readByte();
          }
          streamMuxConfig = new LOASAACFrame();
          streamMuxConfig.audio_object_type = audio_object_type;
          streamMuxConfig.sampling_freq_index = sampling_freq_index;
          streamMuxConfig.sampling_frequency = MPEG4SamplingFrequencies[streamMuxConfig.sampling_freq_index];
          streamMuxConfig.channel_config = channel_config;
          streamMuxConfig.other_data_present = otherDataPresent;
        } else if (privious == null) {
          logger_default.w(this.TAG, "StreamMuxConfig Missing");
          this.current_syncword_offset_ = this.findNextSyncwordOffset(offset + 3 + audioMuxLengthBytes);
          gb.destroy();
          continue;
        } else {
          streamMuxConfig = privious;
        }
        let length = 0;
        while (true) {
          let tmp = gb.readByte();
          length += tmp;
          if (tmp !== 255) {
            break;
          }
        }
        let aac_data = new Uint8Array(length);
        for (let i = 0; i < length; i++) {
          aac_data[i] = gb.readByte();
        }
        aac_frame = new LOASAACFrame();
        aac_frame.audio_object_type = streamMuxConfig.audio_object_type;
        aac_frame.sampling_freq_index = streamMuxConfig.sampling_freq_index;
        aac_frame.sampling_frequency = MPEG4SamplingFrequencies[streamMuxConfig.sampling_freq_index];
        aac_frame.channel_config = streamMuxConfig.channel_config;
        aac_frame.other_data_present = streamMuxConfig.other_data_present;
        aac_frame.data = aac_data;
        this.current_syncword_offset_ = this.findNextSyncwordOffset(offset + 3 + audioMuxLengthBytes);
      }
      return aac_frame;
    }
    hasIncompleteData() {
      return this.has_last_incomplete_data;
    }
    getIncompleteData() {
      if (!this.has_last_incomplete_data) {
        return null;
      }
      return this.data_.subarray(this.current_syncword_offset_);
    }
  };
  var AudioSpecificConfig = class {
    config;
    sampling_rate;
    channel_count;
    codec_mimetype;
    original_codec_mimetype;
    constructor(frame) {
      let config = null;
      let original_audio_object_type = frame.audio_object_type;
      let audio_object_type = frame.audio_object_type;
      let sampling_index = frame.sampling_freq_index;
      let channel_config = frame.channel_config;
      let extension_sampling_index = 0;
      let userAgent = navigator.userAgent.toLowerCase();
      if (userAgent.indexOf("firefox") !== -1) {
        if (sampling_index >= 6) {
          audio_object_type = 5;
          config = new Array(4);
          extension_sampling_index = sampling_index - 3;
        } else {
          audio_object_type = 2;
          config = new Array(2);
          extension_sampling_index = sampling_index;
        }
      } else if (userAgent.indexOf("android") !== -1) {
        audio_object_type = 2;
        config = new Array(2);
        extension_sampling_index = sampling_index;
      } else {
        // LOCAL PATCH: 这个分支是 Chrome/桌面（非 firefox、非 android），原本对**所有**
        // AAC 流无条件写 audioObjectType = 5（HE-AAC/SBR），只有单声道才退回 2。
        // 但 sampling_index < 6（≥32kHz）时它把核心采样率和扩展采样率写成同一个值 ——
        // 一个不存在的 1:1 SBR。解码器于是启用 SBR 工具，实测把 8kHz 以上的高频削掉
        // 8~9 dB，成品听起来发闷、浑浊（"嗡嗡的低频杂音"）。
        // 真正的 HE-AAC 核心必定 ≤24kHz（index ≥ 6），所以只有那条分支才该写 AOT 5。
        // 这里改成与上面 firefox 分支相同的（正确的）判断。
        if (sampling_index >= 6) {
          audio_object_type = 5;
          config = new Array(4);
          extension_sampling_index = sampling_index - 3;
        } else {
          audio_object_type = 2;
          config = new Array(2);
          extension_sampling_index = sampling_index;
        }
      }
      config[0] = audio_object_type << 3;
      config[0] |= (sampling_index & 15) >>> 1;
      config[1] = (sampling_index & 15) << 7;
      config[1] |= (channel_config & 15) << 3;
      if (audio_object_type === 5) {
        config[1] |= (extension_sampling_index & 15) >>> 1;
        config[2] = (extension_sampling_index & 1) << 7;
        config[2] |= 2 << 2;
        config[3] = 0;
      }
      this.config = config;
      this.sampling_rate = MPEG4SamplingFrequencies[sampling_index];
      this.channel_count = channel_config;
      this.codec_mimetype = "mp4a.40." + audio_object_type;
      this.original_codec_mimetype = "mp4a.40." + original_audio_object_type;
    }
  };

  // node_modules/mpegts.js/src/demux/pes-private-data.ts
  var PESPrivateData = class {
    pid;
    stream_id;
    pts;
    dts;
    nearest_pts;
    data;
    len;
  };
  var PESPrivateDataDescriptor = class {
    pid;
    stream_type;
    descriptor;
  };

  // node_modules/mpegts.js/src/demux/scte35.ts
  var parseSpliceTime = (reader) => {
    const time_specified_flag = reader.readBool();
    if (!time_specified_flag) {
      reader.readBits(7);
      return { time_specified_flag };
    } else {
      reader.readBits(6);
      const pts_time = reader.readBits(31) * 4 + reader.readBits(2);
      return {
        time_specified_flag,
        pts_time
      };
    }
  };
  var parseBreakDuration = (reader) => {
    const auto_return = reader.readBool();
    reader.readBits(6);
    const duration = reader.readBits(31) * 4 + reader.readBits(2);
    return {
      auto_return,
      duration
    };
  };
  var parseSpliceInsertComponent = (splice_immediate_flag, reader) => {
    const component_tag = reader.readBits(8);
    if (splice_immediate_flag) {
      return { component_tag };
    }
    const splice_time = parseSpliceTime(reader);
    return {
      component_tag,
      splice_time
    };
  };
  var parseSpliceScheduleEventComponent = (reader) => {
    const component_tag = reader.readBits(8);
    const utc_splice_time = reader.readBits(32);
    return {
      component_tag,
      utc_splice_time
    };
  };
  var parseSpliceScheduleEvent = (reader) => {
    const splice_event_id = reader.readBits(32);
    const splice_event_cancel_indicator = reader.readBool();
    reader.readBits(7);
    const spliceScheduleEvent = {
      splice_event_id,
      splice_event_cancel_indicator
    };
    if (splice_event_cancel_indicator) {
      return spliceScheduleEvent;
    }
    spliceScheduleEvent.out_of_network_indicator = reader.readBool();
    spliceScheduleEvent.program_splice_flag = reader.readBool();
    spliceScheduleEvent.duration_flag = reader.readBool();
    reader.readBits(5);
    if (spliceScheduleEvent.program_splice_flag) {
      spliceScheduleEvent.utc_splice_time = reader.readBits(32);
    } else {
      spliceScheduleEvent.component_count = reader.readBits(8);
      spliceScheduleEvent.components = [];
      for (let i = 0; i < spliceScheduleEvent.component_count; i++) {
        spliceScheduleEvent.components.push(parseSpliceScheduleEventComponent(reader));
      }
    }
    if (spliceScheduleEvent.duration_flag) {
      spliceScheduleEvent.break_duration = parseBreakDuration(reader);
    }
    spliceScheduleEvent.unique_program_id = reader.readBits(16);
    spliceScheduleEvent.avail_num = reader.readBits(8);
    spliceScheduleEvent.avails_expected = reader.readBits(8);
    return spliceScheduleEvent;
  };
  var parseSpliceNull = () => {
    return {};
  };
  var parseSpliceSchedule = (reader) => {
    const splice_count = reader.readBits(8);
    const events = [];
    for (let i = 0; i < splice_count; i++) {
      events.push(parseSpliceScheduleEvent(reader));
    }
    return {
      splice_count,
      events
    };
  };
  var parseSpliceInsert = (reader) => {
    const splice_event_id = reader.readBits(32);
    const splice_event_cancel_indicator = reader.readBool();
    reader.readBits(7);
    const spliceInsert = {
      splice_event_id,
      splice_event_cancel_indicator
    };
    if (splice_event_cancel_indicator) {
      return spliceInsert;
    }
    spliceInsert.out_of_network_indicator = reader.readBool();
    spliceInsert.program_splice_flag = reader.readBool();
    spliceInsert.duration_flag = reader.readBool();
    spliceInsert.splice_immediate_flag = reader.readBool();
    reader.readBits(4);
    if (spliceInsert.program_splice_flag && !spliceInsert.splice_immediate_flag) {
      spliceInsert.splice_time = parseSpliceTime(reader);
    }
    if (!spliceInsert.program_splice_flag) {
      spliceInsert.component_count = reader.readBits(8);
      spliceInsert.components = [];
      for (let i = 0; i < spliceInsert.component_count; i++) {
        spliceInsert.components.push(parseSpliceInsertComponent(spliceInsert.splice_immediate_flag, reader));
      }
    }
    if (spliceInsert.duration_flag) {
      spliceInsert.break_duration = parseBreakDuration(reader);
    }
    spliceInsert.unique_program_id = reader.readBits(16);
    spliceInsert.avail_num = reader.readBits(8);
    spliceInsert.avails_expected = reader.readBits(8);
    return spliceInsert;
  };
  var parseTimeSignal = (reader) => {
    return {
      splice_time: parseSpliceTime(reader)
    };
  };
  var parseBandwidthReservation = () => {
    return {};
  };
  var parsePrivateCommand = (splice_command_length, reader) => {
    const identifier = String.fromCharCode(reader.readBits(8), reader.readBits(8), reader.readBits(8), reader.readBits(8));
    const data = new Uint8Array(splice_command_length - 4);
    for (let i = 0; i < splice_command_length - 4; i++) {
      data[i] = reader.readBits(8);
    }
    return {
      identifier,
      private_data: data.buffer
    };
  };
  var parseAvailDescriptor = (descriptor_tag, descriptor_length, identifier, reader) => {
    const provider_avail_id = reader.readBits(32);
    return {
      descriptor_tag,
      descriptor_length,
      identifier,
      provider_avail_id
    };
  };
  var parseDTMFDescriptor = (descriptor_tag, descriptor_length, identifier, reader) => {
    const preroll = reader.readBits(8);
    const dtmf_count = reader.readBits(3);
    reader.readBits(5);
    let DTMF_char = "";
    for (let i = 0; i < dtmf_count; i++) {
      DTMF_char += String.fromCharCode(reader.readBits(8));
    }
    return {
      descriptor_tag,
      descriptor_length,
      identifier,
      preroll,
      dtmf_count,
      DTMF_char
    };
  };
  var parseSegmentationDescriptorComponent = (reader) => {
    const component_tag = reader.readBits(8);
    reader.readBits(7);
    const pts_offset = reader.readBits(31) * 4 + reader.readBits(2);
    return {
      component_tag,
      pts_offset
    };
  };
  var parseSegmentationDescriptor = (descriptor_tag, descriptor_length, identifier, reader) => {
    const segmentation_event_id = reader.readBits(32);
    const segmentation_event_cancel_indicator = reader.readBool();
    reader.readBits(7);
    const segmentationDescriptor = {
      descriptor_tag,
      descriptor_length,
      identifier,
      segmentation_event_id,
      segmentation_event_cancel_indicator
    };
    if (segmentation_event_cancel_indicator) {
      return segmentationDescriptor;
    }
    segmentationDescriptor.program_segmentation_flag = reader.readBool();
    segmentationDescriptor.segmentation_duration_flag = reader.readBool();
    segmentationDescriptor.delivery_not_restricted_flag = reader.readBool();
    if (!segmentationDescriptor.delivery_not_restricted_flag) {
      segmentationDescriptor.web_delivery_allowed_flag = reader.readBool();
      segmentationDescriptor.no_regional_blackout_flag = reader.readBool();
      segmentationDescriptor.archive_allowed_flag = reader.readBool();
      segmentationDescriptor.device_restrictions = reader.readBits(2);
    } else {
      reader.readBits(5);
    }
    if (!segmentationDescriptor.program_segmentation_flag) {
      segmentationDescriptor.component_count = reader.readBits(8);
      segmentationDescriptor.components = [];
      for (let i = 0; i < segmentationDescriptor.component_count; i++) {
        segmentationDescriptor.components.push(parseSegmentationDescriptorComponent(reader));
      }
    }
    if (segmentationDescriptor.segmentation_duration_flag) {
      segmentationDescriptor.segmentation_duration = reader.readBits(40);
    }
    segmentationDescriptor.segmentation_upid_type = reader.readBits(8);
    segmentationDescriptor.segmentation_upid_length = reader.readBits(8);
    {
      const upid = new Uint8Array(segmentationDescriptor.segmentation_upid_length);
      for (let i = 0; i < segmentationDescriptor.segmentation_upid_length; i++) {
        upid[i] = reader.readBits(8);
      }
      segmentationDescriptor.segmentation_upid = upid.buffer;
    }
    segmentationDescriptor.segmentation_type_id = reader.readBits(8);
    segmentationDescriptor.segment_num = reader.readBits(8);
    segmentationDescriptor.segments_expected = reader.readBits(8);
    if (segmentationDescriptor.segmentation_type_id === 52 || segmentationDescriptor.segmentation_type_id === 54 || segmentationDescriptor.segmentation_type_id === 56 || segmentationDescriptor.segmentation_type_id === 58) {
      segmentationDescriptor.sub_segment_num = reader.readBits(8);
      segmentationDescriptor.sub_segments_expected = reader.readBits(8);
    }
    return segmentationDescriptor;
  };
  var parseTimeDescriptor = (descriptor_tag, descriptor_length, identifier, reader) => {
    const TAI_seconds = reader.readBits(48);
    const TAI_ns = reader.readBits(32);
    const UTC_offset = reader.readBits(16);
    return {
      descriptor_tag,
      descriptor_length,
      identifier,
      TAI_seconds,
      TAI_ns,
      UTC_offset
    };
  };
  var parseAudioDescriptorComponent = (reader) => {
    const component_tag = reader.readBits(8);
    const ISO_code = String.fromCharCode(reader.readBits(8), reader.readBits(8), reader.readBits(8));
    const Bit_Stream_Mode = reader.readBits(3);
    const Num_Channels = reader.readBits(4);
    const Full_Srvc_Audio = reader.readBool();
    return {
      component_tag,
      ISO_code,
      Bit_Stream_Mode,
      Num_Channels,
      Full_Srvc_Audio
    };
  };
  var parseAudioDescriptor = (descriptor_tag, descriptor_length, identifier, reader) => {
    const audio_count = reader.readBits(4);
    const components = [];
    for (let i = 0; i < audio_count; i++) {
      components.push(parseAudioDescriptorComponent(reader));
    }
    return {
      descriptor_tag,
      descriptor_length,
      identifier,
      audio_count,
      components
    };
  };
  var readSCTE35 = (data) => {
    const reader = new exp_golomb_default(data);
    const table_id = reader.readBits(8);
    const section_syntax_indicator = reader.readBool();
    const private_indicator = reader.readBool();
    reader.readBits(2);
    const section_length = reader.readBits(12);
    const protocol_version = reader.readBits(8);
    const encrypted_packet = reader.readBool();
    const encryption_algorithm = reader.readBits(6);
    const pts_adjustment = reader.readBits(31) * 4 + reader.readBits(2);
    const cw_index = reader.readBits(8);
    const tier = reader.readBits(12);
    const splice_command_length = reader.readBits(12);
    const splice_command_type = reader.readBits(8);
    let splice_command = null;
    if (splice_command_type === 0 /* kSpliceNull */) {
      splice_command = parseSpliceNull();
    } else if (splice_command_type === 4 /* kSpliceSchedule */) {
      splice_command = parseSpliceSchedule(reader);
    } else if (splice_command_type === 5 /* kSpliceInsert */) {
      splice_command = parseSpliceInsert(reader);
    } else if (splice_command_type === 6 /* kTimeSignal */) {
      splice_command = parseTimeSignal(reader);
    } else if (splice_command_type === 7 /* kBandwidthReservation */) {
      splice_command = parseBandwidthReservation();
    } else if (splice_command_type === 255 /* kPrivateCommand */) {
      splice_command = parsePrivateCommand(splice_command_length, reader);
    } else {
      reader.readBits(splice_command_length * 8);
    }
    const splice_descriptors = [];
    const descriptor_loop_length = reader.readBits(16);
    for (let length = 0; length < descriptor_loop_length; ) {
      const descriptor_tag = reader.readBits(8);
      const descriptor_length = reader.readBits(8);
      const identifier = String.fromCharCode(reader.readBits(8), reader.readBits(8), reader.readBits(8), reader.readBits(8));
      if (descriptor_tag === 0) {
        splice_descriptors.push(parseAvailDescriptor(descriptor_tag, descriptor_length, identifier, reader));
      } else if (descriptor_tag === 1) {
        splice_descriptors.push(parseDTMFDescriptor(descriptor_tag, descriptor_length, identifier, reader));
      } else if (descriptor_tag === 2) {
        splice_descriptors.push(parseSegmentationDescriptor(descriptor_tag, descriptor_length, identifier, reader));
      } else if (descriptor_tag === 3) {
        splice_descriptors.push(parseTimeDescriptor(descriptor_tag, descriptor_length, identifier, reader));
      } else if (descriptor_tag === 4) {
        splice_descriptors.push(parseAudioDescriptor(descriptor_tag, descriptor_length, identifier, reader));
      } else {
        reader.readBits((descriptor_length - 4) * 8);
      }
      length += 2 + descriptor_length;
    }
    const E_CRC32 = encrypted_packet ? reader.readBits(32) : void 0;
    const CRC32 = reader.readBits(32);
    const detail = {
      table_id,
      section_syntax_indicator,
      private_indicator,
      section_length,
      protocol_version,
      encrypted_packet,
      encryption_algorithm,
      pts_adjustment,
      cw_index,
      tier,
      splice_command_length,
      splice_command_type,
      splice_command,
      descriptor_loop_length,
      splice_descriptors,
      E_CRC32,
      CRC32
    };
    if (splice_command_type === 5 /* kSpliceInsert */) {
      const spliceInsert = splice_command;
      if (spliceInsert.splice_event_cancel_indicator) {
        return {
          splice_command_type,
          detail,
          data
        };
      } else if (spliceInsert.program_splice_flag && !spliceInsert.splice_immediate_flag) {
        const auto_return = spliceInsert.duration_flag ? spliceInsert.break_duration.auto_return : void 0;
        const duraiton = spliceInsert.duration_flag ? spliceInsert.break_duration.duration / 90 : void 0;
        if (spliceInsert.splice_time.time_specified_flag) {
          return {
            splice_command_type,
            pts: (pts_adjustment + spliceInsert.splice_time.pts_time) % 2 ** 33,
            auto_return,
            duraiton,
            detail,
            data
          };
        } else {
          return {
            splice_command_type,
            auto_return,
            duraiton,
            detail,
            data
          };
        }
      } else {
        const auto_return = spliceInsert.duration_flag ? spliceInsert.break_duration.auto_return : void 0;
        const duraiton = spliceInsert.duration_flag ? spliceInsert.break_duration.duration / 90 : void 0;
        return {
          splice_command_type,
          auto_return,
          duraiton,
          detail,
          data
        };
      }
    } else if (splice_command_type === 6 /* kTimeSignal */) {
      const timeSignal = splice_command;
      if (timeSignal.splice_time.time_specified_flag) {
        return {
          splice_command_type,
          pts: (pts_adjustment + timeSignal.splice_time.pts_time) % 2 ** 33,
          detail,
          data
        };
      } else {
        return {
          splice_command_type,
          detail,
          data
        };
      }
    } else {
      return {
        splice_command_type,
        detail,
        data
      };
    }
  };

  // node_modules/mpegts.js/src/demux/h265.ts
  var H265NaluPayload = class {
    type;
    data;
  };
  var H265NaluHVC1 = class {
    type;
    data;
    constructor(nalu) {
      let nalu_size = nalu.data.byteLength;
      this.type = nalu.type;
      this.data = new Uint8Array(4 + nalu_size);
      let v = new DataView(this.data.buffer);
      v.setUint32(0, nalu_size);
      this.data.set(nalu.data, 4);
    }
  };
  var H265AnnexBParser = class {
    TAG = "H265AnnexBParser";
    data_;
    current_startcode_offset_ = 0;
    eof_flag_ = false;
    constructor(data) {
      this.data_ = data;
      this.current_startcode_offset_ = this.findNextStartCodeOffset(0);
      if (this.eof_flag_) {
        logger_default.e(this.TAG, "Could not find H265 startcode until payload end!");
      }
    }
    findNextStartCodeOffset(start_offset) {
      let i = start_offset;
      let data = this.data_;
      while (true) {
        if (i + 3 >= data.byteLength) {
          this.eof_flag_ = true;
          return data.byteLength;
        }
        let uint32 = data[i + 0] << 24 | data[i + 1] << 16 | data[i + 2] << 8 | data[i + 3];
        let uint24 = data[i + 0] << 16 | data[i + 1] << 8 | data[i + 2];
        if (uint32 === 1 || uint24 === 1) {
          return i;
        } else {
          i++;
        }
      }
    }
    readNextNaluPayload() {
      let data = this.data_;
      let nalu_payload = null;
      while (nalu_payload == null) {
        if (this.eof_flag_) {
          break;
        }
        let startcode_offset = this.current_startcode_offset_;
        let offset = startcode_offset;
        let u32 = data[offset] << 24 | data[offset + 1] << 16 | data[offset + 2] << 8 | data[offset + 3];
        if (u32 === 1) {
          offset += 4;
        } else {
          offset += 3;
        }
        let nalu_type = data[offset] >> 1 & 63;
        let forbidden_bit = (data[offset] & 128) >>> 7;
        let next_startcode_offset = this.findNextStartCodeOffset(offset);
        this.current_startcode_offset_ = next_startcode_offset;
        if (forbidden_bit !== 0) {
          continue;
        }
        let payload_data = data.subarray(offset, next_startcode_offset);
        nalu_payload = new H265NaluPayload();
        nalu_payload.type = nalu_type;
        nalu_payload.data = payload_data;
      }
      return nalu_payload;
    }
  };
  var HEVCDecoderConfigurationRecord = class {
    data;
    // sps, pps: require Nalu without 4 byte length-header
    constructor(vps, sps, pps, detail) {
      let length = 23 + (3 + 2 + vps.byteLength) + (3 + 2 + sps.byteLength) + (3 + 2 + pps.byteLength);
      let data = this.data = new Uint8Array(length);
      data[0] = 1;
      data[1] = (detail.general_profile_space & 3) << 6 | (detail.general_tier_flag ? 1 : 0) << 5 | detail.general_profile_idc & 31;
      data[2] = detail.general_profile_compatibility_flags_1;
      data[3] = detail.general_profile_compatibility_flags_2;
      data[4] = detail.general_profile_compatibility_flags_3;
      data[5] = detail.general_profile_compatibility_flags_4;
      data[6] = detail.general_constraint_indicator_flags_1;
      data[7] = detail.general_constraint_indicator_flags_2;
      data[8] = detail.general_constraint_indicator_flags_3;
      data[9] = detail.general_constraint_indicator_flags_4;
      data[10] = detail.general_constraint_indicator_flags_5;
      data[11] = detail.general_constraint_indicator_flags_6;
      data[12] = detail.general_level_idc;
      data[13] = 240 | (detail.min_spatial_segmentation_idc & 3840) >> 8;
      data[14] = detail.min_spatial_segmentation_idc & 255;
      data[15] = 252 | detail.parallelismType & 3;
      data[16] = 252 | detail.chroma_format_idc & 3;
      data[17] = 248 | detail.bit_depth_luma_minus8 & 7;
      data[18] = 248 | detail.bit_depth_chroma_minus8 & 7;
      data[19] = 0;
      data[20] = 0;
      data[21] = (detail.constant_frame_rate & 3) << 6 | (detail.num_temporal_layers & 7) << 3 | (detail.temporal_id_nested ? 1 : 0) << 2 | 3;
      data[22] = 3;
      data[23 + 0 + 0] = 128 | 32 /* kSliceVPS */;
      data[23 + 0 + 1] = 0;
      data[23 + 0 + 2] = 1;
      data[23 + 0 + 3] = (vps.byteLength & 65280) >> 8;
      data[23 + 0 + 4] = (vps.byteLength & 255) >> 0;
      data.set(vps, 23 + 0 + 5);
      data[23 + (5 + vps.byteLength) + 0] = 128 | 33 /* kSliceSPS */;
      data[23 + (5 + vps.byteLength) + 1] = 0;
      data[23 + (5 + vps.byteLength) + 2] = 1;
      data[23 + (5 + vps.byteLength) + 3] = (sps.byteLength & 65280) >> 8;
      data[23 + (5 + vps.byteLength) + 4] = (sps.byteLength & 255) >> 0;
      data.set(sps, 23 + (5 + vps.byteLength) + 5);
      data[23 + (5 + vps.byteLength + 5 + sps.byteLength) + 0] = 128 | 34 /* kSlicePPS */;
      data[23 + (5 + vps.byteLength + 5 + sps.byteLength) + 1] = 0;
      data[23 + (5 + vps.byteLength + 5 + sps.byteLength) + 2] = 1;
      data[23 + (5 + vps.byteLength + 5 + sps.byteLength) + 3] = (pps.byteLength & 65280) >> 8;
      data[23 + (5 + vps.byteLength + 5 + sps.byteLength) + 4] = (pps.byteLength & 255) >> 0;
      data.set(pps, 23 + (5 + vps.byteLength + 5 + sps.byteLength) + 5);
    }
    getData() {
      return this.data;
    }
  };

  // node_modules/mpegts.js/src/demux/h265-parser.js
  var H265NaluParser = class _H265NaluParser {
    static _ebsp2rbsp(uint8array) {
      let src = uint8array;
      let src_length = src.byteLength;
      let dst = new Uint8Array(src_length);
      let dst_idx = 0;
      for (let i = 0; i < src_length; i++) {
        if (i >= 2) {
          if (src[i] === 3 && src[i - 1] === 0 && src[i - 2] === 0) {
            continue;
          }
        }
        dst[dst_idx] = src[i];
        dst_idx++;
      }
      return new Uint8Array(dst.buffer, 0, dst_idx);
    }
    static parseVPS(uint8array) {
      let rbsp = _H265NaluParser._ebsp2rbsp(uint8array);
      let gb = new exp_golomb_default(rbsp);
      gb.readByte();
      gb.readByte();
      let video_parameter_set_id = gb.readBits(4);
      gb.readBits(2);
      let max_layers_minus1 = gb.readBits(6);
      let max_sub_layers_minus1 = gb.readBits(3);
      let temporal_id_nesting_flag = gb.readBool();
      return {
        num_temporal_layers: max_sub_layers_minus1 + 1,
        temporal_id_nested: temporal_id_nesting_flag
      };
    }
    static parseSPS(uint8array) {
      let rbsp = _H265NaluParser._ebsp2rbsp(uint8array);
      let gb = new exp_golomb_default(rbsp);
      gb.readByte();
      gb.readByte();
      let left_offset = 0, right_offset = 0, top_offset = 0, bottom_offset = 0;
      let video_paramter_set_id = gb.readBits(4);
      let max_sub_layers_minus1 = gb.readBits(3);
      let temporal_id_nesting_flag = gb.readBool();
      let general_profile_space = gb.readBits(2);
      let general_tier_flag = gb.readBool();
      let general_profile_idc = gb.readBits(5);
      let general_profile_compatibility_flags_1 = gb.readByte();
      let general_profile_compatibility_flags_2 = gb.readByte();
      let general_profile_compatibility_flags_3 = gb.readByte();
      let general_profile_compatibility_flags_4 = gb.readByte();
      let general_constraint_indicator_flags_1 = gb.readByte();
      let general_constraint_indicator_flags_2 = gb.readByte();
      let general_constraint_indicator_flags_3 = gb.readByte();
      let general_constraint_indicator_flags_4 = gb.readByte();
      let general_constraint_indicator_flags_5 = gb.readByte();
      let general_constraint_indicator_flags_6 = gb.readByte();
      let general_level_idc = gb.readByte();
      let sub_layer_profile_present_flag = [];
      let sub_layer_level_present_flag = [];
      for (let i = 0; i < max_sub_layers_minus1; i++) {
        sub_layer_profile_present_flag.push(gb.readBool());
        sub_layer_level_present_flag.push(gb.readBool());
      }
      if (max_sub_layers_minus1 > 0) {
        for (let i = max_sub_layers_minus1; i < 8; i++) {
          gb.readBits(2);
        }
      }
      for (let i = 0; i < max_sub_layers_minus1; i++) {
        if (sub_layer_profile_present_flag[i]) {
          gb.readByte();
          gb.readByte();
          gb.readByte();
          gb.readByte();
          gb.readByte();
          gb.readByte();
          gb.readByte();
          gb.readByte();
          gb.readByte();
          gb.readByte();
          gb.readByte();
        }
        if (sub_layer_level_present_flag[i]) {
          gb.readByte();
        }
      }
      let seq_parameter_set_id = gb.readUEG();
      let chroma_format_idc = gb.readUEG();
      if (chroma_format_idc == 3) {
        gb.readBits(1);
      }
      let pic_width_in_luma_samples = gb.readUEG();
      let pic_height_in_luma_samples = gb.readUEG();
      let conformance_window_flag = gb.readBool();
      if (conformance_window_flag) {
        left_offset += gb.readUEG();
        right_offset += gb.readUEG();
        top_offset += gb.readUEG();
        bottom_offset += gb.readUEG();
      }
      let bit_depth_luma_minus8 = gb.readUEG();
      let bit_depth_chroma_minus8 = gb.readUEG();
      let log2_max_pic_order_cnt_lsb_minus4 = gb.readUEG();
      let sub_layer_ordering_info_present_flag = gb.readBool();
      for (let i = sub_layer_ordering_info_present_flag ? 0 : max_sub_layers_minus1; i <= max_sub_layers_minus1; i++) {
        gb.readUEG();
        gb.readUEG();
        gb.readUEG();
      }
      let log2_min_luma_coding_block_size_minus3 = gb.readUEG();
      let log2_diff_max_min_luma_coding_block_size = gb.readUEG();
      let log2_min_transform_block_size_minus2 = gb.readUEG();
      let log2_diff_max_min_transform_block_size = gb.readUEG();
      let max_transform_hierarchy_depth_inter = gb.readUEG();
      let max_transform_hierarchy_depth_intra = gb.readUEG();
      let scaling_list_enabled_flag = gb.readBool();
      if (scaling_list_enabled_flag) {
        let sps_scaling_list_data_present_flag = gb.readBool();
        if (sps_scaling_list_data_present_flag) {
          for (let sizeId = 0; sizeId < 4; sizeId++) {
            for (let matrixId = 0; matrixId < (sizeId === 3 ? 2 : 6); matrixId++) {
              let scaling_list_pred_mode_flag = gb.readBool();
              if (!scaling_list_pred_mode_flag) {
                gb.readUEG();
              } else {
                let coefNum = Math.min(64, 1 << 4 + (sizeId << 1));
                if (sizeId > 1) {
                  gb.readSEG();
                }
                for (let i = 0; i < coefNum; i++) {
                  gb.readSEG();
                }
              }
            }
          }
        }
      }
      let amp_enabled_flag = gb.readBool();
      let sample_adaptive_offset_enabled_flag = gb.readBool();
      let pcm_enabled_flag = gb.readBool();
      if (pcm_enabled_flag) {
        gb.readByte();
        gb.readUEG();
        gb.readUEG();
        gb.readBool();
      }
      let num_short_term_ref_pic_sets = gb.readUEG();
      let num_delta_pocs = 0;
      for (let i = 0; i < num_short_term_ref_pic_sets; i++) {
        let inter_ref_pic_set_prediction_flag = false;
        if (i !== 0) {
          inter_ref_pic_set_prediction_flag = gb.readBool();
        }
        if (inter_ref_pic_set_prediction_flag) {
          if (i === num_short_term_ref_pic_sets) {
            gb.readUEG();
          }
          gb.readBool();
          gb.readUEG();
          let next_num_delta_pocs = 0;
          for (let j = 0; j <= num_delta_pocs; j++) {
            let used_by_curr_pic_flag = gb.readBool();
            let use_delta_flag = false;
            if (!used_by_curr_pic_flag) {
              use_delta_flag = gb.readBool();
            }
            if (used_by_curr_pic_flag || use_delta_flag) {
              next_num_delta_pocs++;
            }
          }
          num_delta_pocs = next_num_delta_pocs;
        } else {
          let num_negative_pics = gb.readUEG();
          let num_positive_pics = gb.readUEG();
          num_delta_pocs = num_negative_pics + num_positive_pics;
          for (let j = 0; j < num_negative_pics; j++) {
            gb.readUEG();
            gb.readBool();
          }
          for (let j = 0; j < num_positive_pics; j++) {
            gb.readUEG();
            gb.readBool();
          }
        }
      }
      let long_term_ref_pics_present_flag = gb.readBool();
      if (long_term_ref_pics_present_flag) {
        let num_long_term_ref_pics_sps = gb.readUEG();
        for (let i = 0; i < num_long_term_ref_pics_sps; i++) {
          for (let j = 0; j < log2_max_pic_order_cnt_lsb_minus4 + 4; j++) {
            gb.readBits(1);
          }
          gb.readBits(1);
        }
      }
      let default_display_window_flag = false;
      let min_spatial_segmentation_idc = 0;
      let sar_width = 1, sar_height = 1;
      let fps_fixed = false, fps_den = 1, fps_num = 1;
      let sps_temporal_mvp_enabled_flag = gb.readBool();
      let strong_intra_smoothing_enabled_flag = gb.readBool();
      let vui_parameters_present_flag = gb.readBool();
      if (vui_parameters_present_flag) {
        let aspect_ratio_info_present_flag = gb.readBool();
        if (aspect_ratio_info_present_flag) {
          let aspect_ratio_idc = gb.readByte();
          let sar_w_table = [1, 12, 10, 16, 40, 24, 20, 32, 80, 18, 15, 64, 160, 4, 3, 2];
          let sar_h_table = [1, 11, 11, 11, 33, 11, 11, 11, 33, 11, 11, 33, 99, 3, 2, 1];
          if (aspect_ratio_idc > 0 && aspect_ratio_idc <= 16) {
            sar_width = sar_w_table[aspect_ratio_idc - 1];
            sar_height = sar_h_table[aspect_ratio_idc - 1];
          } else if (aspect_ratio_idc === 255) {
            sar_width = gb.readBits(16);
            sar_height = gb.readBits(16);
          }
        }
        let overscan_info_present_flag = gb.readBool();
        if (overscan_info_present_flag) {
          gb.readBool();
        }
        let video_signal_type_present_flag = gb.readBool();
        if (video_signal_type_present_flag) {
          gb.readBits(3);
          gb.readBool();
          let colour_description_present_flag = gb.readBool();
          if (colour_description_present_flag) {
            gb.readByte();
            gb.readByte();
            gb.readByte();
          }
        }
        let chroma_loc_info_present_flag = gb.readBool();
        if (chroma_loc_info_present_flag) {
          gb.readUEG();
          gb.readUEG();
        }
        let neutral_chroma_indication_flag = gb.readBool();
        let field_seq_flag = gb.readBool();
        let frame_field_info_present_flag = gb.readBool();
        default_display_window_flag = gb.readBool();
        if (default_display_window_flag) {
          gb.readUEG();
          gb.readUEG();
          gb.readUEG();
          gb.readUEG();
        }
        let vui_timing_info_present_flag = gb.readBool();
        if (vui_timing_info_present_flag) {
          fps_den = gb.readBits(32);
          fps_num = gb.readBits(32);
          let vui_poc_proportional_to_timing_flag = gb.readBool();
          if (vui_poc_proportional_to_timing_flag) {
            gb.readUEG();
            let vui_hrd_parameters_present_flag = gb.readBool();
            if (vui_hrd_parameters_present_flag) {
              let commonInfPresentFlag = 1;
              let nal_hrd_parameters_present_flag = false;
              let vcl_hrd_parameters_present_flag = false;
              let sub_pic_hrd_params_present_flag = false;
              if (commonInfPresentFlag) {
                nal_hrd_parameters_present_flag = gb.readBool();
                vcl_hrd_parameters_present_flag = gb.readBool();
                if (nal_hrd_parameters_present_flag || vcl_hrd_parameters_present_flag) {
                  sub_pic_hrd_params_present_flag = gb.readBool();
                  if (sub_pic_hrd_params_present_flag) {
                    gb.readByte();
                    gb.readBits(5);
                    gb.readBool();
                    gb.readBits(5);
                  }
                  let bit_rate_scale = gb.readBits(4);
                  let cpb_size_scale = gb.readBits(4);
                  if (sub_pic_hrd_params_present_flag) {
                    gb.readBits(4);
                  }
                  gb.readBits(5);
                  gb.readBits(5);
                  gb.readBits(5);
                }
              }
              for (let i = 0; i <= max_sub_layers_minus1; i++) {
                let fixed_pic_rate_general_flag = gb.readBool();
                fps_fixed = fixed_pic_rate_general_flag;
                let fixed_pic_rate_within_cvs_flag = false;
                let cpbCnt = 1;
                if (!fixed_pic_rate_general_flag) {
                  fixed_pic_rate_within_cvs_flag = gb.readBool();
                }
                let low_delay_hrd_flag = false;
                if (fixed_pic_rate_within_cvs_flag) {
                  gb.readSEG();
                } else {
                  low_delay_hrd_flag = gb.readBool();
                }
                if (!low_delay_hrd_flag) {
                  cpbCnt = gb.readUEG() + 1;
                }
                if (nal_hrd_parameters_present_flag) {
                  for (let j = 0; j < cpbCnt; j++) {
                    gb.readUEG();
                    gb.readUEG();
                    if (sub_pic_hrd_params_present_flag) {
                      gb.readUEG();
                      gb.readUEG();
                    }
                  }
                }
                if (vcl_hrd_parameters_present_flag) {
                  for (let j = 0; j < cpbCnt; j++) {
                    gb.readUEG();
                    gb.readUEG();
                    if (sub_pic_hrd_params_present_flag) {
                      gb.readUEG();
                      gb.readUEG();
                    }
                  }
                }
              }
            }
          }
        }
        let bitstream_restriction_flag = gb.readBool();
        if (bitstream_restriction_flag) {
          let tiles_fixed_structure_flag = gb.readBool();
          let motion_vectors_over_pic_boundaries_flag = gb.readBool();
          let restricted_ref_pic_lists_flag = gb.readBool();
          min_spatial_segmentation_idc = gb.readUEG();
          let max_bytes_per_pic_denom = gb.readUEG();
          let max_bits_per_min_cu_denom = gb.readUEG();
          let log2_max_mv_length_horizontal = gb.readUEG();
          let log2_max_mv_length_vertical = gb.readUEG();
        }
      }
      let sps_extension_flag = gb.readBool();
      let codec_mimetype = `hvc1.${general_profile_idc}.1.L${general_level_idc}.B0`;
      let sub_wc = chroma_format_idc === 1 || chroma_format_idc === 2 ? 2 : 1;
      let sub_hc = chroma_format_idc === 1 ? 2 : 1;
      let codec_width = pic_width_in_luma_samples - (left_offset + right_offset) * sub_wc;
      let codec_height = pic_height_in_luma_samples - (top_offset + bottom_offset) * sub_hc;
      let sar_scale = 1;
      if (sar_width !== 1 && sar_height !== 1) {
        sar_scale = sar_width / sar_height;
      }
      gb.destroy();
      gb = null;
      return {
        codec_mimetype,
        level_string: _H265NaluParser.getLevelString(general_level_idc),
        profile_idc: general_profile_idc,
        bit_depth: bit_depth_luma_minus8 + 8,
        ref_frames: 1,
        // FIXME!!!
        chroma_format: chroma_format_idc,
        chroma_format_string: _H265NaluParser.getChromaFormatString(chroma_format_idc),
        general_level_idc,
        general_profile_space,
        general_tier_flag,
        general_profile_idc,
        general_profile_compatibility_flags_1,
        general_profile_compatibility_flags_2,
        general_profile_compatibility_flags_3,
        general_profile_compatibility_flags_4,
        general_constraint_indicator_flags_1,
        general_constraint_indicator_flags_2,
        general_constraint_indicator_flags_3,
        general_constraint_indicator_flags_4,
        general_constraint_indicator_flags_5,
        general_constraint_indicator_flags_6,
        min_spatial_segmentation_idc,
        constant_frame_rate: 0,
        chroma_format_idc,
        bit_depth_luma_minus8,
        bit_depth_chroma_minus8,
        frame_rate: {
          fixed: fps_fixed,
          fps: fps_num / fps_den,
          fps_den,
          fps_num
        },
        sar_ratio: {
          width: sar_width,
          height: sar_height
        },
        codec_size: {
          width: codec_width,
          height: codec_height
        },
        present_size: {
          width: codec_width * sar_scale,
          height: codec_height
        }
      };
    }
    static parsePPS(uint8array) {
      let rbsp = _H265NaluParser._ebsp2rbsp(uint8array);
      let gb = new exp_golomb_default(rbsp);
      gb.readByte();
      gb.readByte();
      let pic_parameter_set_id = gb.readUEG();
      let seq_parameter_set_id = gb.readUEG();
      let dependent_slice_segments_enabled_flag = gb.readBool();
      let output_flag_present_flag = gb.readBool();
      let num_extra_slice_header_bits = gb.readBits(3);
      let sign_data_hiding_enabled_flag = gb.readBool();
      let cabac_init_present_flag = gb.readBool();
      let num_ref_idx_l0_default_active_minus1 = gb.readUEG();
      let num_ref_idx_l1_default_active_minus1 = gb.readUEG();
      let init_qp_minus26 = gb.readSEG();
      let constrained_intra_pred_flag = gb.readBool();
      let transform_skip_enabled_flag = gb.readBool();
      let cu_qp_delta_enabled_flag = gb.readBool();
      if (cu_qp_delta_enabled_flag) {
        let diff_cu_qp_delta_depth = gb.readUEG();
      }
      let cb_qp_offset = gb.readSEG();
      let cr_qp_offset = gb.readSEG();
      let pps_slice_chroma_qp_offsets_present_flag = gb.readBool();
      let weighted_pred_flag = gb.readBool();
      let weighted_bipred_flag = gb.readBool();
      let transquant_bypass_enabled_flag = gb.readBool();
      let tiles_enabled_flag = gb.readBool();
      let entropy_coding_sync_enabled_flag = gb.readBool();
      let parallelismType = 1;
      if (entropy_coding_sync_enabled_flag && tiles_enabled_flag) {
        parallelismType = 0;
      } else if (entropy_coding_sync_enabled_flag) {
        parallelismType = 3;
      } else if (tiles_enabled_flag) {
        parallelismType = 2;
      }
      return {
        parallelismType
      };
    }
    static getChromaFormatString(chroma_idc) {
      switch (chroma_idc) {
        case 0:
          return "4:0:0";
        case 1:
          return "4:2:0";
        case 2:
          return "4:2:2";
        case 3:
          return "4:4:4";
        default:
          return "Unknown";
      }
    }
    static getProfileString(profile_idc) {
      switch (profile_idc) {
        case 1:
          return "Main";
        case 2:
          return "Main10";
        case 3:
          return "MainSP";
        case 4:
          return "Rext";
        case 9:
          return "SCC";
        default:
          return "Unknown";
      }
    }
    static getLevelString(level_idc) {
      return (level_idc / 30).toFixed(1);
    }
  };
  var h265_parser_default = H265NaluParser;

  // node_modules/mpegts.js/src/demux/smpte2038.ts
  var SMPTE2038Data = class {
    pid;
    stream_id;
    pts;
    dts;
    nearest_pts;
    ancillaries;
    data;
    len;
  };
  var smpte2038parse = (data) => {
    let gb = new exp_golomb_default(data);
    let readBits = 0;
    let ancillaries = [];
    while (true) {
      let zero = gb.readBits(6);
      readBits += 6;
      if (zero !== 0) {
        break;
      }
      let YC_indicator = gb.readBool();
      readBits += 1;
      let line_number = gb.readBits(11);
      readBits += 11;
      let horizontal_offset = gb.readBits(12);
      readBits += 12;
      let data_ID = gb.readBits(10) & 255;
      readBits += 10;
      let data_SDID = gb.readBits(10) & 255;
      readBits += 10;
      let data_count = gb.readBits(10) & 255;
      readBits += 10;
      let user_data = new Uint8Array(data_count);
      for (let i = 0; i < data_count; i++) {
        let user_data_word = gb.readBits(10) & 255;
        readBits += 10;
        user_data[i] = user_data_word;
      }
      let checksum_word = gb.readBits(10);
      readBits += 10;
      let description = "User Defined";
      let information = {};
      if (data_ID === 65) {
        if (data_SDID === 7) {
          description = "SCTE-104";
        }
      } else if (data_ID === 95) {
        if (data_SDID === 220) {
          description = "ARIB STD-B37 (1SEG)";
        } else if (data_SDID === 221) {
          description = "ARIB STD-B37 (ANALOG)";
        } else if (data_SDID === 222) {
          description = "ARIB STD-B37 (SD)";
        } else if (data_SDID === 223) {
          description = "ARIB STD-B37 (HD)";
        }
      } else if (data_ID === 97) {
        if (data_SDID === 1) {
          description = "EIA-708";
        } else if (data_SDID === 2) {
          description = "EIA-608";
        }
      }
      ancillaries.push({
        yc_indicator: YC_indicator,
        line_number,
        horizontal_offset,
        did: data_ID,
        sdid: data_SDID,
        user_data,
        description,
        information
      });
      gb.readBits(8 - (readBits - Math.floor(readBits / 8)) % 8);
      readBits += (8 - (readBits - Math.floor(readBits / 8))) % 8;
    }
    gb.destroy();
    gb = null;
    return ancillaries;
  };

  // node_modules/mpegts.js/src/demux/mp3.ts
  var MP3Data = class {
    object_type;
    sample_rate;
    channel_count;
    data;
  };

  // node_modules/mpegts.js/src/demux/ac3.ts
  var AC3Frame = class {
    sampling_frequency;
    sampling_rate_code;
    bit_stream_identification;
    bit_stream_mode;
    low_frequency_effects_channel_on;
    frame_size_code;
    channel_count;
    channel_mode;
    data;
  };
  var frame_size_code_table = [
    [
      64,
      64,
      80,
      80,
      96,
      96,
      112,
      112,
      128,
      128,
      160,
      160,
      192,
      192,
      224,
      224,
      256,
      256,
      320,
      320,
      384,
      384,
      448,
      448,
      512,
      512,
      640,
      640,
      768,
      768,
      896,
      896,
      1024,
      1024,
      1152,
      1152,
      1280,
      1280
    ],
    [
      69,
      70,
      87,
      88,
      104,
      105,
      121,
      122,
      139,
      140,
      174,
      175,
      208,
      209,
      243,
      244,
      278,
      279,
      348,
      349,
      417,
      418,
      487,
      488,
      557,
      558,
      696,
      697,
      835,
      836,
      975,
      976,
      1114,
      1115,
      1253,
      1254,
      1393,
      1394
    ],
    [
      96,
      96,
      120,
      120,
      144,
      144,
      168,
      168,
      192,
      192,
      240,
      240,
      288,
      288,
      336,
      336,
      384,
      384,
      480,
      480,
      576,
      576,
      672,
      672,
      768,
      768,
      960,
      960,
      1152,
      1152,
      1344,
      1344,
      1536,
      1536,
      1728,
      1728,
      1920,
      1920
    ]
  ];
  var AC3Parser = class {
    TAG = "AC3Parser";
    data_;
    current_syncword_offset_;
    eof_flag_;
    has_last_incomplete_data;
    constructor(data) {
      this.data_ = data;
      this.current_syncword_offset_ = this.findNextSyncwordOffset(0);
      if (this.eof_flag_) {
        logger_default.e(this.TAG, `Could not found AC3 syncword until payload end`);
      }
    }
    findNextSyncwordOffset(syncword_offset) {
      let i = syncword_offset;
      let data = this.data_;
      while (true) {
        if (i + 7 >= data.byteLength) {
          this.eof_flag_ = true;
          return data.byteLength;
        }
        let syncword = data[i + 0] << 8 | data[i + 1] << 0;
        if (syncword === 2935) {
          return i;
        } else {
          i++;
        }
      }
    }
    readNextAC3Frame() {
      let data = this.data_;
      let ac3_frame = null;
      while (ac3_frame == null) {
        if (this.eof_flag_) {
          break;
        }
        let syncword_offset = this.current_syncword_offset_;
        let offset = syncword_offset;
        let sampling_rate_code = data[offset + 4] >> 6;
        let sampling_frequency = [48e3, 44200, 33e3][sampling_rate_code];
        let frame_size_code = data[offset + 4] & 63;
        let frame_size = frame_size_code_table[sampling_rate_code][frame_size_code] * 2;
        if (offset + frame_size > this.data_.byteLength) {
          this.eof_flag_ = true;
          this.has_last_incomplete_data = true;
          break;
        }
        let next_syncword_offset = this.findNextSyncwordOffset(offset + frame_size);
        this.current_syncword_offset_ = next_syncword_offset;
        let bit_stream_identification = data[offset + 5] >> 3;
        let bit_stream_mode = data[offset + 5] & 7;
        let channel_mode = data[offset + 6] >> 5;
        let lfe_skip = 0;
        if ((channel_mode & 1) !== 0 && channel_mode !== 1) {
          lfe_skip += 2;
        }
        if ((channel_mode & 4) !== 0) {
          lfe_skip += 2;
        }
        if (channel_mode === 2) {
          lfe_skip += 2;
        }
        let low_frequency_effects_channel_on = (data[offset + 6] << 8 | data[offset + 7] << 0) >> 12 - lfe_skip & 1;
        let channel_count = [2, 1, 2, 3, 3, 4, 4, 5][channel_mode] + low_frequency_effects_channel_on;
        ac3_frame = new AC3Frame();
        ac3_frame.sampling_frequency = sampling_frequency;
        ac3_frame.channel_count = channel_count;
        ac3_frame.channel_mode = channel_mode;
        ac3_frame.bit_stream_identification = bit_stream_identification;
        ac3_frame.low_frequency_effects_channel_on = low_frequency_effects_channel_on;
        ac3_frame.bit_stream_mode = bit_stream_mode;
        ac3_frame.frame_size_code = frame_size_code;
        ac3_frame.data = data.subarray(offset, offset + frame_size);
      }
      return ac3_frame;
    }
    hasIncompleteData() {
      return this.has_last_incomplete_data;
    }
    getIncompleteData() {
      if (!this.has_last_incomplete_data) {
        return null;
      }
      return this.data_.subarray(this.current_syncword_offset_);
    }
  };
  var AC3Config = class {
    config;
    sampling_rate;
    bit_stream_identification;
    bit_stream_mode;
    low_frequency_effects_channel_on;
    channel_count;
    channel_mode;
    codec_mimetype;
    original_codec_mimetype;
    constructor(frame) {
      let config = null;
      config = [
        frame.sampling_rate_code << 6 | frame.bit_stream_identification << 1 | frame.bit_stream_mode >> 2,
        (frame.bit_stream_mode & 3) << 6 | frame.channel_mode << 3 | frame.low_frequency_effects_channel_on << 2 | frame.frame_size_code >> 4,
        frame.frame_size_code << 4 & 224
      ];
      this.config = config;
      this.sampling_rate = frame.sampling_frequency;
      this.bit_stream_identification = frame.bit_stream_identification;
      this.bit_stream_mode = frame.bit_stream_mode;
      this.low_frequency_effects_channel_on = frame.low_frequency_effects_channel_on;
      this.channel_count = frame.channel_count;
      this.channel_mode = frame.channel_mode;
      this.codec_mimetype = "ac-3";
      this.original_codec_mimetype = "ac-3";
    }
  };

  // node_modules/mpegts.js/src/demux/ts-demuxer.ts
  var TSDemuxer = class extends BaseDemuxer {
    TAG = "TSDemuxer";
    config_;
    ts_packet_size_;
    sync_offset_;
    first_parse_ = true;
    media_info_ = new media_info_default();
    timescale_ = 90;
    duration_ = 0;
    pat_;
    current_program_;
    current_pmt_pid_ = -1;
    pmt_;
    program_pmt_map_ = {};
    pes_slice_queues_ = {};
    section_slice_queues_ = {};
    video_metadata_ = {
      vps: void 0,
      sps: void 0,
      pps: void 0,
      details: void 0
    };
    audio_metadata_ = {
      codec: void 0,
      audio_object_type: void 0,
      sampling_freq_index: void 0,
      sampling_frequency: void 0,
      channel_config: void 0
    };
    aac_last_sample_pts_ = void 0;
    aac_last_incomplete_data_ = null;
    has_video_ = false;
    has_audio_ = false;
    video_init_segment_dispatched_ = false;
    audio_init_segment_dispatched_ = false;
    video_metadata_changed_ = false;
    audio_metadata_changed_ = false;
    loas_previous_frame = null;
    video_track_ = { type: "video", id: 1, sequenceNumber: 0, samples: [], length: 0 };
    audio_track_ = { type: "audio", id: 2, sequenceNumber: 0, samples: [], length: 0 };
    constructor(probe_data, config) {
      super();
      this.ts_packet_size_ = probe_data.ts_packet_size;
      this.sync_offset_ = probe_data.sync_offset;
      this.config_ = config;
    }
    destroy() {
      this.media_info_ = null;
      this.pes_slice_queues_ = null;
      this.section_slice_queues_ = null;
      this.video_metadata_ = null;
      this.audio_metadata_ = null;
      this.aac_last_incomplete_data_ = null;
      this.video_track_ = null;
      this.audio_track_ = null;
      super.destroy();
    }
    static probe(buffer) {
      let data = new Uint8Array(buffer);
      let sync_offset = -1;
      let ts_packet_size = 188;
      if (data.byteLength <= 3 * ts_packet_size) {
        return { needMoreData: true };
      }
      while (sync_offset === -1) {
        let scan_window = Math.min(1e3, data.byteLength - 3 * ts_packet_size);
        for (let i = 0; i < scan_window; ) {
          if (data[i] === 71 && data[i + ts_packet_size] === 71 && data[i + 2 * ts_packet_size] === 71) {
            sync_offset = i;
            break;
          } else {
            i++;
          }
        }
        if (sync_offset === -1) {
          if (ts_packet_size === 188) {
            ts_packet_size = 192;
          } else if (ts_packet_size === 192) {
            ts_packet_size = 204;
          } else {
            break;
          }
        }
      }
      if (sync_offset === -1) {
        return { match: false };
      }
      if (ts_packet_size === 192 && sync_offset >= 4) {
        logger_default.v("TSDemuxer", `ts_packet_size = 192, m2ts mode`);
        sync_offset -= 4;
      } else if (ts_packet_size === 204) {
        logger_default.v("TSDemuxer", `ts_packet_size = 204, RS encoded MPEG2-TS stream`);
      }
      return {
        match: true,
        consumed: 0,
        ts_packet_size,
        sync_offset
      };
    }
    bindDataSource(loader) {
      loader.onDataArrival = this.parseChunks.bind(this);
      return this;
    }
    resetMediaInfo() {
      this.media_info_ = new media_info_default();
    }
    parseChunks(chunk, byte_start) {
      if (!this.onError || !this.onMediaInfo || !this.onTrackMetadata || !this.onDataAvailable) {
        throw new IllegalStateException("onError & onMediaInfo & onTrackMetadata & onDataAvailable callback must be specified");
      }
      let offset = 0;
      if (this.first_parse_) {
        this.first_parse_ = false;
        offset = this.sync_offset_;
      }
      while (offset + this.ts_packet_size_ <= chunk.byteLength) {
        let file_position = byte_start + offset;
        if (this.ts_packet_size_ === 192) {
          offset += 4;
        }
        let data = new Uint8Array(chunk, offset, 188);
        let sync_byte = data[0];
        if (sync_byte !== 71) {
          logger_default.e(this.TAG, `sync_byte = ${sync_byte}, not 0x47`);
          break;
        }
        let payload_unit_start_indicator = (data[1] & 64) >>> 6;
        let transport_priority = (data[1] & 32) >>> 5;
        let pid = (data[1] & 31) << 8 | data[2];
        let adaptation_field_control = (data[3] & 48) >>> 4;
        let continuity_conunter = data[3] & 15;
        let adaptation_field_info = {};
        let ts_payload_start_index = 4;
        if (adaptation_field_control == 2 || adaptation_field_control == 3) {
          let adaptation_field_length = data[4];
          if (5 + adaptation_field_length === 188) {
            offset += 188;
            if (this.ts_packet_size_ === 204) {
              offset += 16;
            }
            continue;
          } else {
            if (adaptation_field_length > 0) {
              adaptation_field_info = this.parseAdaptationField(
                chunk,
                offset + 4,
                1 + adaptation_field_length
              );
            }
            ts_payload_start_index = 4 + 1 + adaptation_field_length;
          }
        }
        if (adaptation_field_control == 1 || adaptation_field_control == 3) {
          if (pid === 0 || pid === this.current_pmt_pid_ || this.pmt_ != void 0 && this.pmt_.pid_stream_type[pid] === 134 /* kSCTE35 */) {
            let ts_payload_length = 188 - ts_payload_start_index;
            this.handleSectionSlice(
              chunk,
              offset + ts_payload_start_index,
              ts_payload_length,
              {
                pid,
                file_position,
                payload_unit_start_indicator,
                continuity_conunter,
                random_access_indicator: adaptation_field_info.random_access_indicator
              }
            );
          } else if (this.pmt_ != void 0 && this.pmt_.pid_stream_type[pid] != void 0) {
            let ts_payload_length = 188 - ts_payload_start_index;
            let stream_type = this.pmt_.pid_stream_type[pid];
            if (pid === this.pmt_.common_pids.h264 || pid === this.pmt_.common_pids.h265 || pid === this.pmt_.common_pids.adts_aac || pid === this.pmt_.common_pids.loas_aac || pid === this.pmt_.common_pids.ac3 || pid === this.pmt_.common_pids.opus || pid === this.pmt_.common_pids.mp3 || this.pmt_.pes_private_data_pids[pid] === true || this.pmt_.timed_id3_pids[pid] === true) {
              this.handlePESSlice(
                chunk,
                offset + ts_payload_start_index,
                ts_payload_length,
                {
                  pid,
                  stream_type,
                  file_position,
                  payload_unit_start_indicator,
                  continuity_conunter,
                  random_access_indicator: adaptation_field_info.random_access_indicator
                }
              );
            }
          }
        }
        offset += 188;
        if (this.ts_packet_size_ === 204) {
          offset += 16;
        }
      }
      this.dispatchAudioVideoMediaSegment();
      return offset;
    }
    parseAdaptationField(buffer, offset, length) {
      let data = new Uint8Array(buffer, offset, length);
      let adaptation_field_length = data[0];
      if (adaptation_field_length > 0) {
        if (adaptation_field_length > 183) {
          logger_default.w(this.TAG, `Illegal adaptation_field_length: ${adaptation_field_length}`);
          return {};
        }
        let discontinuity_indicator = (data[1] & 128) >>> 7;
        let random_access_indicator = (data[1] & 64) >>> 6;
        let elementary_stream_priority_indicator = (data[1] & 32) >>> 5;
        return {
          discontinuity_indicator,
          random_access_indicator,
          elementary_stream_priority_indicator
        };
      }
      return {};
    }
    handleSectionSlice(buffer, offset, length, misc) {
      let data = new Uint8Array(buffer, offset, length);
      let slice_queue = this.section_slice_queues_[misc.pid];
      if (misc.payload_unit_start_indicator) {
        let pointer_field = data[0];
        if (slice_queue != void 0 && slice_queue.total_length !== 0) {
          let remain_section = new Uint8Array(buffer, offset + 1, Math.min(length, pointer_field));
          slice_queue.slices.push(remain_section);
          slice_queue.total_length += remain_section.byteLength;
          if (slice_queue.total_length === slice_queue.expected_length) {
            this.emitSectionSlices(slice_queue, misc);
          } else {
            this.clearSlices(slice_queue, misc);
          }
        }
        for (let i = 1 + pointer_field; i < data.byteLength; ) {
          let table_id = data[i + 0];
          if (table_id === 255) {
            break;
          }
          let section_length = (data[i + 1] & 15) << 8 | data[i + 2];
          this.section_slice_queues_[misc.pid] = new SliceQueue();
          slice_queue = this.section_slice_queues_[misc.pid];
          slice_queue.expected_length = section_length + 3;
          slice_queue.file_position = misc.file_position;
          slice_queue.random_access_indicator = misc.random_access_indicator;
          let remain_section = new Uint8Array(buffer, offset + i, Math.min(length - i, slice_queue.expected_length - slice_queue.total_length));
          slice_queue.slices.push(remain_section);
          slice_queue.total_length += remain_section.byteLength;
          if (slice_queue.total_length === slice_queue.expected_length) {
            this.emitSectionSlices(slice_queue, misc);
          } else if (slice_queue.total_length >= slice_queue.expected_length) {
            this.clearSlices(slice_queue, misc);
          }
          i += remain_section.byteLength;
        }
      } else if (slice_queue != void 0 && slice_queue.total_length !== 0) {
        let remain_section = new Uint8Array(buffer, offset, Math.min(length, slice_queue.expected_length - slice_queue.total_length));
        slice_queue.slices.push(remain_section);
        slice_queue.total_length += remain_section.byteLength;
        if (slice_queue.total_length === slice_queue.expected_length) {
          this.emitSectionSlices(slice_queue, misc);
        } else if (slice_queue.total_length >= slice_queue.expected_length) {
          this.clearSlices(slice_queue, misc);
        }
      }
    }
    handlePESSlice(buffer, offset, length, misc) {
      let data = new Uint8Array(buffer, offset, length);
      let packet_start_code_prefix = data[0] << 16 | data[1] << 8 | data[2];
      let stream_id = data[3];
      let PES_packet_length = data[4] << 8 | data[5];
      if (misc.payload_unit_start_indicator) {
        if (packet_start_code_prefix !== 1) {
          logger_default.e(this.TAG, `handlePESSlice: packet_start_code_prefix should be 1 but with value ${packet_start_code_prefix}`);
          return;
        }
        let slice_queue2 = this.pes_slice_queues_[misc.pid];
        if (slice_queue2) {
          if (slice_queue2.expected_length === 0 || slice_queue2.expected_length === slice_queue2.total_length) {
            this.emitPESSlices(slice_queue2, misc);
          } else {
            this.clearSlices(slice_queue2, misc);
          }
        }
        this.pes_slice_queues_[misc.pid] = new SliceQueue();
        this.pes_slice_queues_[misc.pid].file_position = misc.file_position;
        this.pes_slice_queues_[misc.pid].random_access_indicator = misc.random_access_indicator;
      }
      if (this.pes_slice_queues_[misc.pid] == void 0) {
        return;
      }
      let slice_queue = this.pes_slice_queues_[misc.pid];
      slice_queue.slices.push(data);
      if (misc.payload_unit_start_indicator) {
        slice_queue.expected_length = PES_packet_length === 0 ? 0 : PES_packet_length + 6;
      }
      slice_queue.total_length += data.byteLength;
      if (slice_queue.expected_length > 0 && slice_queue.expected_length === slice_queue.total_length) {
        this.emitPESSlices(slice_queue, misc);
      } else if (slice_queue.expected_length > 0 && slice_queue.expected_length < slice_queue.total_length) {
        this.clearSlices(slice_queue, misc);
      }
    }
    emitSectionSlices(slice_queue, misc) {
      let data = new Uint8Array(slice_queue.total_length);
      for (let i = 0, offset = 0; i < slice_queue.slices.length; i++) {
        let slice = slice_queue.slices[i];
        data.set(slice, offset);
        offset += slice.byteLength;
      }
      slice_queue.slices = [];
      slice_queue.expected_length = -1;
      slice_queue.total_length = 0;
      let section_data = new SectionData();
      section_data.pid = misc.pid;
      section_data.data = data;
      section_data.file_position = slice_queue.file_position;
      section_data.random_access_indicator = slice_queue.random_access_indicator;
      this.parseSection(section_data);
    }
    emitPESSlices(slice_queue, misc) {
      let data = new Uint8Array(slice_queue.total_length);
      for (let i = 0, offset = 0; i < slice_queue.slices.length; i++) {
        let slice = slice_queue.slices[i];
        data.set(slice, offset);
        offset += slice.byteLength;
      }
      slice_queue.slices = [];
      slice_queue.expected_length = -1;
      slice_queue.total_length = 0;
      let pes_data = new PESData();
      pes_data.pid = misc.pid;
      pes_data.data = data;
      pes_data.stream_type = misc.stream_type;
      pes_data.file_position = slice_queue.file_position;
      pes_data.random_access_indicator = slice_queue.random_access_indicator;
      this.parsePES(pes_data);
    }
    clearSlices(slice_queue, misc) {
      slice_queue.slices = [];
      slice_queue.expected_length = -1;
      slice_queue.total_length = 0;
    }
    parseSection(section_data) {
      let data = section_data.data;
      let pid = section_data.pid;
      if (pid === 0) {
        this.parsePAT(data);
      } else if (pid === this.current_pmt_pid_) {
        this.parsePMT(data);
      } else if (this.pmt_ != void 0 && this.pmt_.scte_35_pids[pid]) {
        this.parseSCTE35(data);
      }
    }
    parsePES(pes_data) {
      let data = pes_data.data;
      let packet_start_code_prefix = data[0] << 16 | data[1] << 8 | data[2];
      let stream_id = data[3];
      let PES_packet_length = data[4] << 8 | data[5];
      if (packet_start_code_prefix !== 1) {
        logger_default.e(this.TAG, `parsePES: packet_start_code_prefix should be 1 but with value ${packet_start_code_prefix}`);
        return;
      }
      if (stream_id !== 188 && stream_id !== 190 && stream_id !== 191 && stream_id !== 240 && stream_id !== 241 && stream_id !== 255 && stream_id !== 242 && stream_id !== 248) {
        let PES_scrambling_control = (data[6] & 48) >>> 4;
        let PTS_DTS_flags = (data[7] & 192) >>> 6;
        let PES_header_data_length = data[8];
        let pts;
        let dts;
        if (PTS_DTS_flags === 2 || PTS_DTS_flags === 3) {
          pts = (data[9] & 14) * 536870912 + // 1 << 29
          (data[10] & 255) * 4194304 + // 1 << 22
          (data[11] & 254) * 16384 + // 1 << 14
          (data[12] & 255) * 128 + // 1 << 7
          (data[13] & 254) / 2;
          if (PTS_DTS_flags === 3) {
            dts = (data[14] & 14) * 536870912 + // 1 << 29
            (data[15] & 255) * 4194304 + // 1 << 22
            (data[16] & 254) * 16384 + // 1 << 14
            (data[17] & 255) * 128 + // 1 << 7
            (data[18] & 254) / 2;
          } else {
            dts = pts;
          }
        }
        let payload_start_index = 6 + 3 + PES_header_data_length;
        let payload_length;
        if (PES_packet_length !== 0) {
          if (PES_packet_length < 3 + PES_header_data_length) {
            logger_default.v(this.TAG, `Malformed PES: PES_packet_length < 3 + PES_header_data_length`);
            return;
          }
          payload_length = PES_packet_length - 3 - PES_header_data_length;
        } else {
          payload_length = data.byteLength - payload_start_index;
        }
        let payload = data.subarray(payload_start_index, payload_start_index + payload_length);
        switch (pes_data.stream_type) {
          case 3 /* kMPEG1Audio */:
          case 4 /* kMPEG2Audio */:
            this.parseMP3Payload(payload, pts);
            break;
          case 6 /* kPESPrivateData */:
            if (this.pmt_.common_pids.opus === pes_data.pid) {
              this.parseOpusPayload(payload, pts);
            } else if (this.pmt_.common_pids.ac3 === pes_data.pid) {
              this.parseAC3Payload(payload, pts);
            } else if (this.pmt_.smpte2038_pids[pes_data.pid]) {
              this.parseSMPTE2038MetadataPayload(payload, pts, dts, pes_data.pid, stream_id);
            } else {
              this.parsePESPrivateDataPayload(payload, pts, dts, pes_data.pid, stream_id);
            }
            break;
          case 15 /* kADTSAAC */:
            this.parseADTSAACPayload(payload, pts);
            break;
          case 17 /* kLOASAAC */:
            this.parseLOASAACPayload(payload, pts);
            break;
          case 129 /* kAC3 */:
            this.parseAC3Payload(payload, pts);
            break;
          case 21 /* kID3 */:
            this.parseTimedID3MetadataPayload(payload, pts, dts, pes_data.pid, stream_id);
            break;
          case 27 /* kH264 */:
            this.parseH264Payload(payload, pts, dts, pes_data.file_position, pes_data.random_access_indicator);
            break;
          case 36 /* kH265 */:
            this.parseH265Payload(payload, pts, dts, pes_data.file_position, pes_data.random_access_indicator);
            break;
          default:
            break;
        }
      } else if (stream_id === 188 || stream_id === 191 || stream_id === 240 || stream_id === 241 || stream_id === 255 || stream_id === 242 || stream_id === 248) {
        if (pes_data.stream_type === 6 /* kPESPrivateData */) {
          let payload_start_index = 6;
          let payload_length;
          if (PES_packet_length !== 0) {
            payload_length = PES_packet_length;
          } else {
            payload_length = data.byteLength - payload_start_index;
          }
          let payload = data.subarray(payload_start_index, payload_start_index + payload_length);
          this.parsePESPrivateDataPayload(payload, void 0, void 0, pes_data.pid, stream_id);
        }
      }
    }
    parsePAT(data) {
      let table_id = data[0];
      if (table_id !== 0) {
        logger_default.e(this.TAG, `parsePAT: table_id ${table_id} is not corresponded to PAT!`);
        return;
      }
      let section_length = (data[1] & 15) << 8 | data[2];
      let transport_stream_id = data[3] << 8 | data[4];
      let version_number = (data[5] & 62) >>> 1;
      let current_next_indicator = data[5] & 1;
      let section_number = data[6];
      let last_section_number = data[7];
      let pat = null;
      if (current_next_indicator === 1 && section_number === 0) {
        pat = new PAT();
        pat.version_number = version_number;
      } else {
        pat = this.pat_;
        if (pat == void 0) {
          return;
        }
      }
      let program_start_index = 8;
      let program_bytes = section_length - 5 - 4;
      let first_program_number = -1;
      let first_pmt_pid = -1;
      for (let i = program_start_index; i < program_start_index + program_bytes; i += 4) {
        let program_number = data[i] << 8 | data[i + 1];
        let pid = (data[i + 2] & 31) << 8 | data[i + 3];
        if (program_number === 0) {
          pat.network_pid = pid;
        } else {
          pat.program_pmt_pid[program_number] = pid;
          if (first_program_number === -1) {
            first_program_number = program_number;
          }
          if (first_pmt_pid === -1) {
            first_pmt_pid = pid;
          }
        }
      }
      if (current_next_indicator === 1 && section_number === 0) {
        if (this.pat_ == void 0) {
          logger_default.v(this.TAG, `Parsed first PAT: ${JSON.stringify(pat)}`);
        }
        this.pat_ = pat;
        this.current_program_ = first_program_number;
        this.current_pmt_pid_ = first_pmt_pid;
      }
    }
    parsePMT(data) {
      let table_id = data[0];
      if (table_id !== 2) {
        logger_default.e(this.TAG, `parsePMT: table_id ${table_id} is not corresponded to PMT!`);
        return;
      }
      let section_length = (data[1] & 15) << 8 | data[2];
      let program_number = data[3] << 8 | data[4];
      let version_number = (data[5] & 62) >>> 1;
      let current_next_indicator = data[5] & 1;
      let section_number = data[6];
      let last_section_number = data[7];
      let pmt = null;
      if (current_next_indicator === 1 && section_number === 0) {
        pmt = new PMT();
        pmt.program_number = program_number;
        pmt.version_number = version_number;
        this.program_pmt_map_[program_number] = pmt;
      } else {
        pmt = this.program_pmt_map_[program_number];
        if (pmt == void 0) {
          return;
        }
      }
      let PCR_PID = (data[8] & 31) << 8 | data[9];
      let program_info_length = (data[10] & 15) << 8 | data[11];
      let info_start_index = 12 + program_info_length;
      let info_bytes = section_length - 9 - program_info_length - 4;
      for (let i = info_start_index; i < info_start_index + info_bytes; ) {
        let stream_type = data[i];
        let elementary_PID = (data[i + 1] & 31) << 8 | data[i + 2];
        let ES_info_length = (data[i + 3] & 15) << 8 | data[i + 4];
        pmt.pid_stream_type[elementary_PID] = stream_type;
        let already_has_video = pmt.common_pids.h264 || pmt.common_pids.h265;
        let already_has_audio = pmt.common_pids.adts_aac || pmt.common_pids.loas_aac || pmt.common_pids.ac3 || pmt.common_pids.opus || pmt.common_pids.mp3;
        if (stream_type === 27 /* kH264 */ && !already_has_video) {
          pmt.common_pids.h264 = elementary_PID;
        } else if (stream_type === 36 /* kH265 */ && !already_has_video) {
          pmt.common_pids.h265 = elementary_PID;
        } else if (stream_type === 15 /* kADTSAAC */ && !already_has_audio) {
          pmt.common_pids.adts_aac = elementary_PID;
        } else if (stream_type === 17 /* kLOASAAC */ && !already_has_audio) {
          pmt.common_pids.loas_aac = elementary_PID;
        } else if (stream_type === 129 /* kAC3 */ && !already_has_audio) {
          pmt.common_pids.ac3 = elementary_PID;
        } else if ((stream_type === 3 /* kMPEG1Audio */ || stream_type === 4 /* kMPEG2Audio */) && !already_has_audio) {
          pmt.common_pids.mp3 = elementary_PID;
        } else if (stream_type === 6 /* kPESPrivateData */) {
          pmt.pes_private_data_pids[elementary_PID] = true;
          if (ES_info_length > 0) {
            for (let offset = i + 5; offset < i + 5 + ES_info_length; ) {
              let tag = data[offset + 0];
              let length = data[offset + 1];
              if (tag === 5) {
                let registration = String.fromCharCode(...Array.from(data.subarray(offset + 2, offset + 2 + length)));
                if (registration === "VANC") {
                  pmt.smpte2038_pids[elementary_PID] = true;
                } else if (registration === "Opus") {
                  pmt.common_pids.opus = elementary_PID;
                }
              } else if (tag === 127) {
                if (elementary_PID === pmt.common_pids.opus) {
                  let ext_desc_tag = data[offset + 2];
                  let channel_config_code = null;
                  if (ext_desc_tag === 128) {
                    channel_config_code = data[offset + 3];
                  }
                  if (channel_config_code == null) {
                    logger_default.e(this.TAG, `Not Supported Opus channel count.`);
                    continue;
                  }
                  const meta = {
                    codec: "opus",
                    channel_count: (channel_config_code & 15) === 0 ? 2 : channel_config_code & 15,
                    channel_config_code,
                    sample_rate: 48e3
                  };
                  const sample = {
                    codec: "opus",
                    meta
                  };
                  if (this.audio_init_segment_dispatched_ == false) {
                    this.audio_metadata_ = meta;
                    this.dispatchAudioInitSegment(sample);
                  } else if (this.detectAudioMetadataChange(sample)) {
                    this.dispatchAudioMediaSegment();
                    this.dispatchAudioInitSegment(sample);
                  }
                }
              }
              offset += 2 + length;
            }
            let descriptors = data.subarray(i + 5, i + 5 + ES_info_length);
            this.dispatchPESPrivateDataDescriptor(elementary_PID, stream_type, descriptors);
          }
        } else if (stream_type === 21 /* kID3 */) {
          pmt.timed_id3_pids[elementary_PID] = true;
        } else if (stream_type === 134 /* kSCTE35 */) {
          pmt.scte_35_pids[elementary_PID] = true;
        }
        i += 5 + ES_info_length;
      }
      if (program_number === this.current_program_) {
        if (this.pmt_ == void 0) {
          logger_default.v(this.TAG, `Parsed first PMT: ${JSON.stringify(pmt)}`);
        }
        this.pmt_ = pmt;
        if (pmt.common_pids.h264 || pmt.common_pids.h265) {
          this.has_video_ = true;
        }
        if (pmt.common_pids.adts_aac || pmt.common_pids.loas_aac || pmt.common_pids.ac3 || pmt.common_pids.opus || pmt.common_pids.mp3) {
          this.has_audio_ = true;
        }
      }
    }
    parseSCTE35(data) {
      const scte35 = readSCTE35(data);
      if (scte35.pts != void 0) {
        let pts_ms = Math.floor(scte35.pts / this.timescale_);
        scte35.pts = pts_ms;
      } else {
        scte35.nearest_pts = this.aac_last_sample_pts_;
      }
      if (this.onSCTE35Metadata) {
        this.onSCTE35Metadata(scte35);
      }
    }
    parseH264Payload(data, pts, dts, file_position, random_access_indicator) {
      let annexb_parser = new H264AnnexBParser(data);
      let nalu_payload = null;
      let units = [];
      let length = 0;
      let keyframe = false;
      while ((nalu_payload = annexb_parser.readNextNaluPayload()) != null) {
        let nalu_avc1 = new H264NaluAVC1(nalu_payload);
        if (nalu_avc1.type === 7 /* kSliceSPS */) {
          let details = sps_parser_default.parseSPS(nalu_payload.data);
          if (!this.video_init_segment_dispatched_) {
            this.video_metadata_.sps = nalu_avc1;
            this.video_metadata_.details = details;
          } else if (this.detectVideoMetadataChange(nalu_avc1, details) === true) {
            logger_default.v(this.TAG, `H264: Critical h264 metadata has been changed, attempt to re-generate InitSegment`);
            this.video_metadata_changed_ = true;
            this.video_metadata_ = { vps: void 0, sps: nalu_avc1, pps: void 0, details };
          }
        } else if (nalu_avc1.type === 8 /* kSlicePPS */) {
          if (!this.video_init_segment_dispatched_ || this.video_metadata_changed_) {
            this.video_metadata_.pps = nalu_avc1;
            if (this.video_metadata_.sps && this.video_metadata_.pps) {
              if (this.video_metadata_changed_) {
                this.dispatchVideoMediaSegment();
              }
              this.dispatchVideoInitSegment();
            }
          }
        } else if (nalu_avc1.type === 5 /* kSliceIDR */) {
          keyframe = true;
        } else if (nalu_avc1.type === 1 /* kSliceNonIDR */ && random_access_indicator === 1) {
          keyframe = true;
        }
        if (this.video_init_segment_dispatched_) {
          units.push(nalu_avc1);
          length += nalu_avc1.data.byteLength;
        }
      }
      let pts_ms = Math.floor(pts / this.timescale_);
      let dts_ms = Math.floor(dts / this.timescale_);
      if (units.length) {
        let track = this.video_track_;
        let avc_sample = {
          units,
          length,
          isKeyframe: keyframe,
          dts: dts_ms,
          pts: pts_ms,
          cts: pts_ms - dts_ms,
          file_position
        };
        track.samples.push(avc_sample);
        track.length += length;
      }
    }
    parseH265Payload(data, pts, dts, file_position, random_access_indicator) {
      let annexb_parser = new H265AnnexBParser(data);
      let nalu_payload = null;
      let units = [];
      let length = 0;
      let keyframe = false;
      while ((nalu_payload = annexb_parser.readNextNaluPayload()) != null) {
        let nalu_hvc1 = new H265NaluHVC1(nalu_payload);
        if (nalu_hvc1.type === 32 /* kSliceVPS */) {
          if (!this.video_init_segment_dispatched_) {
            let details = h265_parser_default.parseVPS(nalu_payload.data);
            this.video_metadata_.vps = nalu_hvc1;
            this.video_metadata_.details = {
              ...this.video_metadata_.details,
              ...details
            };
          }
        } else if (nalu_hvc1.type === 33 /* kSliceSPS */) {
          let details = h265_parser_default.parseSPS(nalu_payload.data);
          if (!this.video_init_segment_dispatched_) {
            this.video_metadata_.sps = nalu_hvc1;
            this.video_metadata_.details = {
              ...this.video_metadata_.details,
              ...details
            };
          } else if (this.detectVideoMetadataChange(nalu_hvc1, details) === true) {
            logger_default.v(this.TAG, `H265: Critical h265 metadata has been changed, attempt to re-generate InitSegment`);
            this.video_metadata_changed_ = true;
            this.video_metadata_ = { vps: void 0, sps: nalu_hvc1, pps: void 0, details };
          }
        } else if (nalu_hvc1.type === 34 /* kSlicePPS */) {
          if (!this.video_init_segment_dispatched_ || this.video_metadata_changed_) {
            let details = h265_parser_default.parsePPS(nalu_payload.data);
            this.video_metadata_.pps = nalu_hvc1;
            this.video_metadata_.details = {
              ...this.video_metadata_.details,
              ...details
            };
            if (this.video_metadata_.vps && this.video_metadata_.sps && this.video_metadata_.pps) {
              if (this.video_metadata_changed_) {
                this.dispatchVideoMediaSegment();
              }
              this.dispatchVideoInitSegment();
            }
          }
        } else if (nalu_hvc1.type === 19 /* kSliceIDR_W_RADL */ || nalu_hvc1.type === 20 /* kSliceIDR_N_LP */ || nalu_hvc1.type === 21 /* kSliceCRA_NUT */) {
          keyframe = true;
        }
        if (this.video_init_segment_dispatched_) {
          units.push(nalu_hvc1);
          length += nalu_hvc1.data.byteLength;
        }
      }
      let pts_ms = Math.floor(pts / this.timescale_);
      let dts_ms = Math.floor(dts / this.timescale_);
      if (units.length) {
        let track = this.video_track_;
        let hvc_sample = {
          units,
          length,
          isKeyframe: keyframe,
          dts: dts_ms,
          pts: pts_ms,
          cts: pts_ms - dts_ms,
          file_position
        };
        track.samples.push(hvc_sample);
        track.length += length;
      }
    }
    detectVideoMetadataChange(new_sps, new_details) {
      if (new_details.codec_mimetype !== this.video_metadata_.details.codec_mimetype) {
        logger_default.v(this.TAG, `Video: Codec mimeType changed from ${this.video_metadata_.details.codec_mimetype} to ${new_details.codec_mimetype}`);
        return true;
      }
      if (new_details.codec_size.width !== this.video_metadata_.details.codec_size.width || new_details.codec_size.height !== this.video_metadata_.details.codec_size.height) {
        let old_size = this.video_metadata_.details.codec_size;
        let new_size = new_details.codec_size;
        logger_default.v(this.TAG, `Video: Coded Resolution changed from ${old_size.width}x${old_size.height} to ${new_size.width}x${new_size.height}`);
        return true;
      }
      if (new_details.present_size.width !== this.video_metadata_.details.present_size.width) {
        logger_default.v(this.TAG, `Video: Present resolution width changed from ${this.video_metadata_.details.present_size.width} to ${new_details.present_size.width}`);
        return true;
      }
      return false;
    }
    isInitSegmentDispatched() {
      if (this.has_video_ && this.has_audio_) {
        return this.video_init_segment_dispatched_ && this.audio_init_segment_dispatched_;
      }
      if (this.has_video_ && !this.has_audio_) {
        return this.video_init_segment_dispatched_;
      }
      if (!this.has_video_ && this.has_audio_) {
        return this.audio_init_segment_dispatched_;
      }
      return false;
    }
    dispatchVideoInitSegment() {
      let details = this.video_metadata_.details;
      let meta = {};
      meta.type = "video";
      meta.id = this.video_track_.id;
      meta.timescale = 1e3;
      meta.duration = this.duration_;
      meta.codecWidth = details.codec_size.width;
      meta.codecHeight = details.codec_size.height;
      meta.presentWidth = details.present_size.width;
      meta.presentHeight = details.present_size.height;
      meta.profile = details.profile_string;
      meta.level = details.level_string;
      meta.bitDepth = details.bit_depth;
      meta.chromaFormat = details.chroma_format;
      meta.sarRatio = details.sar_ratio;
      meta.frameRate = details.frame_rate;
      let fps_den = meta.frameRate.fps_den;
      let fps_num = meta.frameRate.fps_num;
      meta.refSampleDuration = 1e3 * (fps_den / fps_num);
      meta.codec = details.codec_mimetype;
      if (this.video_metadata_.vps) {
        let vps_without_header = this.video_metadata_.vps.data.subarray(4);
        let sps_without_header = this.video_metadata_.sps.data.subarray(4);
        let pps_without_header = this.video_metadata_.pps.data.subarray(4);
        let hvcc = new HEVCDecoderConfigurationRecord(vps_without_header, sps_without_header, pps_without_header, details);
        meta.hvcc = hvcc.getData();
        if (this.video_init_segment_dispatched_ == false) {
          logger_default.v(this.TAG, `Generated first HEVCDecoderConfigurationRecord for mimeType: ${meta.codec}`);
        }
      } else {
        let sps_without_header = this.video_metadata_.sps.data.subarray(4);
        let pps_without_header = this.video_metadata_.pps.data.subarray(4);
        let avcc = new AVCDecoderConfigurationRecord(sps_without_header, pps_without_header, details);
        meta.avcc = avcc.getData();
        if (this.video_init_segment_dispatched_ == false) {
          logger_default.v(this.TAG, `Generated first AVCDecoderConfigurationRecord for mimeType: ${meta.codec}`);
        }
      }
      this.onTrackMetadata("video", meta);
      this.video_init_segment_dispatched_ = true;
      this.video_metadata_changed_ = false;
      let mi = this.media_info_;
      mi.hasVideo = true;
      mi.width = meta.codecWidth;
      mi.height = meta.codecHeight;
      mi.fps = meta.frameRate.fps;
      mi.profile = meta.profile;
      mi.level = meta.level;
      mi.refFrames = details.ref_frames;
      mi.chromaFormat = details.chroma_format_string;
      mi.sarNum = meta.sarRatio.width;
      mi.sarDen = meta.sarRatio.height;
      mi.videoCodec = meta.codec;
      if (mi.hasAudio && mi.audioCodec) {
        mi.mimeType = `video/mp2t; codecs="${mi.videoCodec},${mi.audioCodec}"`;
      } else {
        mi.mimeType = `video/mp2t; codecs="${mi.videoCodec}"`;
      }
      if (mi.isComplete()) {
        this.onMediaInfo(mi);
      }
    }
    dispatchVideoMediaSegment() {
      if (this.isInitSegmentDispatched()) {
        if (this.video_track_.length) {
          this.onDataAvailable(null, this.video_track_);
        }
      }
    }
    dispatchAudioMediaSegment() {
      if (this.isInitSegmentDispatched()) {
        if (this.audio_track_.length) {
          this.onDataAvailable(this.audio_track_, null);
        }
      }
    }
    dispatchAudioVideoMediaSegment() {
      if (this.isInitSegmentDispatched()) {
        if (this.audio_track_.length || this.video_track_.length) {
          this.onDataAvailable(this.audio_track_, this.video_track_);
        }
      }
    }
    parseADTSAACPayload(data, pts) {
      if (this.has_video_ && !this.video_init_segment_dispatched_) {
        return;
      }
      if (this.aac_last_incomplete_data_) {
        let buf = new Uint8Array(data.byteLength + this.aac_last_incomplete_data_.byteLength);
        buf.set(this.aac_last_incomplete_data_, 0);
        buf.set(data, this.aac_last_incomplete_data_.byteLength);
        data = buf;
      }
      let ref_sample_duration;
      let base_pts_ms;
      if (pts != void 0) {
        base_pts_ms = pts / this.timescale_;
      }
      if (this.audio_metadata_.codec === "aac") {
        if (pts == void 0 && this.aac_last_sample_pts_ != void 0) {
          ref_sample_duration = 1024 / this.audio_metadata_.sampling_frequency * 1e3;
          base_pts_ms = this.aac_last_sample_pts_ + ref_sample_duration;
        } else if (pts == void 0) {
          logger_default.w(this.TAG, `AAC: Unknown pts`);
          return;
        }
        if (this.aac_last_incomplete_data_ && this.aac_last_sample_pts_) {
          ref_sample_duration = 1024 / this.audio_metadata_.sampling_frequency * 1e3;
          let new_pts_ms = this.aac_last_sample_pts_ + ref_sample_duration;
          if (Math.abs(new_pts_ms - base_pts_ms) > 1) {
            logger_default.w(this.TAG, `AAC: Detected pts overlapped, expected: ${new_pts_ms}ms, PES pts: ${base_pts_ms}ms`);
            base_pts_ms = new_pts_ms;
          }
        }
      }
      let adts_parser = new AACADTSParser(data);
      let aac_frame = null;
      let sample_pts_ms = base_pts_ms;
      let last_sample_pts_ms;
      while ((aac_frame = adts_parser.readNextAACFrame()) != null) {
        ref_sample_duration = 1024 / aac_frame.sampling_frequency * 1e3;
        const audio_sample = {
          codec: "aac",
          data: aac_frame
        };
        if (this.audio_init_segment_dispatched_ == false) {
          this.audio_metadata_ = {
            codec: "aac",
            audio_object_type: aac_frame.audio_object_type,
            sampling_freq_index: aac_frame.sampling_freq_index,
            sampling_frequency: aac_frame.sampling_frequency,
            channel_config: aac_frame.channel_config
          };
          this.dispatchAudioInitSegment(audio_sample);
        } else if (this.detectAudioMetadataChange(audio_sample)) {
          this.dispatchAudioMediaSegment();
          this.dispatchAudioInitSegment(audio_sample);
        }
        last_sample_pts_ms = sample_pts_ms;
        let sample_pts_ms_int = Math.floor(sample_pts_ms);
        let aac_sample = {
          unit: aac_frame.data,
          length: aac_frame.data.byteLength,
          pts: sample_pts_ms_int,
          dts: sample_pts_ms_int
        };
        this.audio_track_.samples.push(aac_sample);
        this.audio_track_.length += aac_frame.data.byteLength;
        sample_pts_ms += ref_sample_duration;
      }
      if (adts_parser.hasIncompleteData()) {
        this.aac_last_incomplete_data_ = adts_parser.getIncompleteData();
      }
      if (last_sample_pts_ms) {
        this.aac_last_sample_pts_ = last_sample_pts_ms;
      }
    }
    parseLOASAACPayload(data, pts) {
      if (this.has_video_ && !this.video_init_segment_dispatched_) {
        return;
      }
      if (this.aac_last_incomplete_data_) {
        let buf = new Uint8Array(data.byteLength + this.aac_last_incomplete_data_.byteLength);
        buf.set(this.aac_last_incomplete_data_, 0);
        buf.set(data, this.aac_last_incomplete_data_.byteLength);
        data = buf;
      }
      let ref_sample_duration;
      let base_pts_ms;
      if (pts != void 0) {
        base_pts_ms = pts / this.timescale_;
      }
      if (this.audio_metadata_.codec === "aac") {
        if (pts == void 0 && this.aac_last_sample_pts_ != void 0) {
          ref_sample_duration = 1024 / this.audio_metadata_.sampling_frequency * 1e3;
          base_pts_ms = this.aac_last_sample_pts_ + ref_sample_duration;
        } else if (pts == void 0) {
          logger_default.w(this.TAG, `AAC: Unknown pts`);
          return;
        }
        if (this.aac_last_incomplete_data_ && this.aac_last_sample_pts_) {
          ref_sample_duration = 1024 / this.audio_metadata_.sampling_frequency * 1e3;
          let new_pts_ms = this.aac_last_sample_pts_ + ref_sample_duration;
          if (Math.abs(new_pts_ms - base_pts_ms) > 1) {
            logger_default.w(this.TAG, `AAC: Detected pts overlapped, expected: ${new_pts_ms}ms, PES pts: ${base_pts_ms}ms`);
            base_pts_ms = new_pts_ms;
          }
        }
      }
      let loas_parser = new AACLOASParser(data);
      let aac_frame = null;
      let sample_pts_ms = base_pts_ms;
      let last_sample_pts_ms;
      while ((aac_frame = loas_parser.readNextAACFrame(this.loas_previous_frame ?? void 0)) != null) {
        this.loas_previous_frame = aac_frame;
        ref_sample_duration = 1024 / aac_frame.sampling_frequency * 1e3;
        const audio_sample = {
          codec: "aac",
          data: aac_frame
        };
        if (this.audio_init_segment_dispatched_ == false) {
          this.audio_metadata_ = {
            codec: "aac",
            audio_object_type: aac_frame.audio_object_type,
            sampling_freq_index: aac_frame.sampling_freq_index,
            sampling_frequency: aac_frame.sampling_frequency,
            channel_config: aac_frame.channel_config
          };
          this.dispatchAudioInitSegment(audio_sample);
        } else if (this.detectAudioMetadataChange(audio_sample)) {
          this.dispatchAudioMediaSegment();
          this.dispatchAudioInitSegment(audio_sample);
        }
        last_sample_pts_ms = sample_pts_ms;
        let sample_pts_ms_int = Math.floor(sample_pts_ms);
        let aac_sample = {
          unit: aac_frame.data,
          length: aac_frame.data.byteLength,
          pts: sample_pts_ms_int,
          dts: sample_pts_ms_int
        };
        this.audio_track_.samples.push(aac_sample);
        this.audio_track_.length += aac_frame.data.byteLength;
        sample_pts_ms += ref_sample_duration;
      }
      if (loas_parser.hasIncompleteData()) {
        this.aac_last_incomplete_data_ = loas_parser.getIncompleteData();
      }
      if (last_sample_pts_ms) {
        this.aac_last_sample_pts_ = last_sample_pts_ms;
      }
    }
    parseAC3Payload(data, pts) {
      if (this.has_video_ && !this.video_init_segment_dispatched_) {
        return;
      }
      let ref_sample_duration;
      let base_pts_ms;
      if (pts != void 0) {
        base_pts_ms = pts / this.timescale_;
      }
      if (this.audio_metadata_.codec === "ac-3") {
        if (pts == void 0 && this.aac_last_sample_pts_ != void 0) {
          ref_sample_duration = 1536 / this.audio_metadata_.sampling_frequency * 1e3;
          ;
          base_pts_ms = this.aac_last_sample_pts_ + ref_sample_duration;
        } else if (pts == void 0) {
          logger_default.w(this.TAG, `Opus: Unknown pts`);
          return;
        }
      }
      let adts_parser = new AC3Parser(data);
      let ac3_frame = null;
      let sample_pts_ms = base_pts_ms;
      let last_sample_pts_ms;
      while ((ac3_frame = adts_parser.readNextAC3Frame()) != null) {
        ref_sample_duration = 1536 / ac3_frame.sampling_frequency * 1e3;
        const audio_sample = {
          codec: "ac-3",
          data: ac3_frame
        };
        if (this.audio_init_segment_dispatched_ == false) {
          this.audio_metadata_ = {
            codec: "ac-3",
            sampling_frequency: ac3_frame.sampling_frequency,
            bit_stream_identification: ac3_frame.bit_stream_identification,
            bit_stream_mode: ac3_frame.bit_stream_mode,
            low_frequency_effects_channel_on: ac3_frame.low_frequency_effects_channel_on,
            channel_mode: ac3_frame.channel_mode
          };
          console.log(JSON.stringify(this.audio_metadata_));
          this.dispatchAudioInitSegment(audio_sample);
        } else if (this.detectAudioMetadataChange(audio_sample)) {
          this.dispatchAudioMediaSegment();
          this.dispatchAudioInitSegment(audio_sample);
        }
        last_sample_pts_ms = sample_pts_ms;
        let sample_pts_ms_int = Math.floor(sample_pts_ms);
        let ac3_sample = {
          unit: ac3_frame.data,
          length: ac3_frame.data.byteLength,
          pts: sample_pts_ms_int,
          dts: sample_pts_ms_int
        };
        this.audio_track_.samples.push(ac3_sample);
        this.audio_track_.length += ac3_frame.data.byteLength;
        sample_pts_ms += ref_sample_duration;
      }
      if (last_sample_pts_ms) {
        this.aac_last_sample_pts_ = last_sample_pts_ms;
      }
    }
    parseOpusPayload(data, pts) {
      if (this.has_video_ && !this.video_init_segment_dispatched_) {
        return;
      }
      let ref_sample_duration;
      let base_pts_ms;
      if (pts != void 0) {
        base_pts_ms = pts / this.timescale_;
      }
      if (this.audio_metadata_.codec === "opus") {
        if (pts == void 0 && this.aac_last_sample_pts_ != void 0) {
          ref_sample_duration = 20;
          base_pts_ms = this.aac_last_sample_pts_ + ref_sample_duration;
        } else if (pts == void 0) {
          logger_default.w(this.TAG, `Opus: Unknown pts`);
          return;
        }
      }
      let sample_pts_ms = base_pts_ms;
      let last_sample_pts_ms;
      for (let offset = 0; offset < data.length; ) {
        ref_sample_duration = 20;
        const opus_pending_trim_start = (data[offset + 1] & 16) !== 0;
        const trim_end = (data[offset + 1] & 8) !== 0;
        let index = offset + 2;
        let size = 0;
        while (data[index] === 255) {
          size += 255;
          index += 1;
        }
        size += data[index];
        index += 1;
        index += opus_pending_trim_start ? 2 : 0;
        index += trim_end ? 2 : 0;
        last_sample_pts_ms = sample_pts_ms;
        let sample_pts_ms_int = Math.floor(sample_pts_ms);
        let sample = data.slice(index, index + size);
        let opus_sample = {
          unit: sample,
          length: sample.byteLength,
          pts: sample_pts_ms_int,
          dts: sample_pts_ms_int
        };
        this.audio_track_.samples.push(opus_sample);
        this.audio_track_.length += sample.byteLength;
        sample_pts_ms += ref_sample_duration;
        offset = index + size;
      }
      if (last_sample_pts_ms) {
        this.aac_last_sample_pts_ = last_sample_pts_ms;
      }
    }
    parseMP3Payload(data, pts) {
      if (this.has_video_ && !this.video_init_segment_dispatched_) {
        return;
      }
      let _mpegAudioV10SampleRateTable = [44100, 48e3, 32e3, 0];
      let _mpegAudioV20SampleRateTable = [22050, 24e3, 16e3, 0];
      let _mpegAudioV25SampleRateTable = [11025, 12e3, 8e3, 0];
      let _mpegAudioL1BitRateTable = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, -1];
      let _mpegAudioL2BitRateTable = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, -1];
      let _mpegAudioL3BitRateTable = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, -1];
      let ver = data[1] >>> 3 & 3;
      let layer = (data[1] & 6) >> 1;
      let bitrate_index = (data[2] & 240) >>> 4;
      let sampling_freq_index = (data[2] & 12) >>> 2;
      let channel_mode = data[3] >>> 6 & 3;
      let channel_count = channel_mode !== 3 ? 2 : 1;
      let sample_rate = 0;
      let bit_rate = 0;
      let object_type = 34;
      let codec = "mp3";
      switch (ver) {
        case 0:
          sample_rate = _mpegAudioV25SampleRateTable[sampling_freq_index];
          break;
        case 2:
          sample_rate = _mpegAudioV20SampleRateTable[sampling_freq_index];
          break;
        case 3:
          sample_rate = _mpegAudioV10SampleRateTable[sampling_freq_index];
          break;
      }
      switch (layer) {
        case 1:
          object_type = 34;
          if (bitrate_index < _mpegAudioL3BitRateTable.length) {
            bit_rate = _mpegAudioL3BitRateTable[bitrate_index];
          }
          break;
        case 2:
          object_type = 33;
          if (bitrate_index < _mpegAudioL2BitRateTable.length) {
            bit_rate = _mpegAudioL2BitRateTable[bitrate_index];
          }
          break;
        case 3:
          object_type = 32;
          if (bitrate_index < _mpegAudioL1BitRateTable.length) {
            bit_rate = _mpegAudioL1BitRateTable[bitrate_index];
          }
          break;
      }
      const sample = new MP3Data();
      sample.object_type = object_type;
      sample.sample_rate = sample_rate;
      sample.channel_count = channel_count;
      sample.data = data;
      const audio_sample = {
        codec: "mp3",
        data: sample
      };
      if (this.audio_init_segment_dispatched_ == false) {
        this.audio_metadata_ = {
          codec: "mp3",
          object_type,
          sample_rate,
          channel_count
        };
        this.dispatchAudioInitSegment(audio_sample);
      } else if (this.detectAudioMetadataChange(audio_sample)) {
        this.dispatchAudioMediaSegment();
        this.dispatchAudioInitSegment(audio_sample);
      }
      let mp3_sample = {
        unit: data,
        length: data.byteLength,
        pts: pts / this.timescale_,
        dts: pts / this.timescale_
      };
      this.audio_track_.samples.push(mp3_sample);
      this.audio_track_.length += data.byteLength;
    }
    detectAudioMetadataChange(sample) {
      if (sample.codec !== this.audio_metadata_.codec) {
        logger_default.v(this.TAG, `Audio: Audio Codecs changed from ${this.audio_metadata_.codec} to ${sample.codec}`);
        return true;
      }
      if (sample.codec === "aac" && this.audio_metadata_.codec === "aac") {
        const frame = sample.data;
        if (frame.audio_object_type !== this.audio_metadata_.audio_object_type) {
          logger_default.v(this.TAG, `AAC: AudioObjectType changed from ${this.audio_metadata_.audio_object_type} to ${frame.audio_object_type}`);
          return true;
        }
        if (frame.sampling_freq_index !== this.audio_metadata_.sampling_freq_index) {
          logger_default.v(this.TAG, `AAC: SamplingFrequencyIndex changed from ${this.audio_metadata_.sampling_freq_index} to ${frame.sampling_freq_index}`);
          return true;
        }
        if (frame.channel_config !== this.audio_metadata_.channel_config) {
          logger_default.v(this.TAG, `AAC: Channel configuration changed from ${this.audio_metadata_.channel_config} to ${frame.channel_config}`);
          return true;
        }
      } else if (sample.codec === "ac-3" && this.audio_metadata_.codec === "ac-3") {
        const frame = sample.data;
        if (frame.sampling_frequency !== this.audio_metadata_.sampling_frequency) {
          logger_default.v(this.TAG, `AC3: Sampling Frequency changed from ${this.audio_metadata_.sampling_frequency} to ${frame.sampling_frequency}`);
          return true;
        }
        if (frame.bit_stream_identification !== this.audio_metadata_.bit_stream_identification) {
          logger_default.v(this.TAG, `AC3: Bit Stream Identification changed from ${this.audio_metadata_.bit_stream_identification} to ${frame.bit_stream_identification}`);
          return true;
        }
        if (frame.bit_stream_mode !== this.audio_metadata_.bit_stream_mode) {
          logger_default.v(this.TAG, `AC3: BitStream Mode changed from ${this.audio_metadata_.bit_stream_mode} to ${frame.bit_stream_mode}`);
          return true;
        }
        if (frame.channel_mode !== this.audio_metadata_.channel_mode) {
          logger_default.v(this.TAG, `AC3: Channel Mode changed from ${this.audio_metadata_.channel_mode} to ${frame.channel_mode}`);
          return true;
        }
        if (frame.low_frequency_effects_channel_on !== this.audio_metadata_.low_frequency_effects_channel_on) {
          logger_default.v(this.TAG, `AC3: Low Frequency Effects Channel On changed from ${this.audio_metadata_.low_frequency_effects_channel_on} to ${frame.low_frequency_effects_channel_on}`);
          return true;
        }
      } else if (sample.codec === "opus" && this.audio_metadata_.codec === "opus") {
        const data = sample.meta;
        if (data.sample_rate !== this.audio_metadata_.sample_rate) {
          logger_default.v(this.TAG, `Opus: SamplingFrequencyIndex changed from ${this.audio_metadata_.sample_rate} to ${data.sample_rate}`);
          return true;
        }
        if (data.channel_count !== this.audio_metadata_.channel_count) {
          logger_default.v(this.TAG, `Opus: Channel count changed from ${this.audio_metadata_.channel_count} to ${data.channel_count}`);
          return true;
        }
      } else if (sample.codec === "mp3" && this.audio_metadata_.codec === "mp3") {
        const data = sample.data;
        if (data.object_type !== this.audio_metadata_.object_type) {
          logger_default.v(this.TAG, `MP3: AudioObjectType changed from ${this.audio_metadata_.object_type} to ${data.object_type}`);
          return true;
        }
        if (data.sample_rate !== this.audio_metadata_.sample_rate) {
          logger_default.v(this.TAG, `MP3: SamplingFrequencyIndex changed from ${this.audio_metadata_.sample_rate} to ${data.sample_rate}`);
          return true;
        }
        if (data.channel_count !== this.audio_metadata_.channel_count) {
          logger_default.v(this.TAG, `MP3: Channel count changed from ${this.audio_metadata_.channel_count} to ${data.channel_count}`);
          return true;
        }
      }
      return false;
    }
    dispatchAudioInitSegment(sample) {
      let meta = {};
      meta.type = "audio";
      meta.id = this.audio_track_.id;
      meta.timescale = 1e3;
      meta.duration = this.duration_;
      if (this.audio_metadata_.codec === "aac") {
        let aac_frame = sample.codec === "aac" ? sample.data : null;
        let audio_specific_config = new AudioSpecificConfig(aac_frame);
        meta.audioSampleRate = audio_specific_config.sampling_rate;
        meta.channelCount = audio_specific_config.channel_count;
        meta.codec = audio_specific_config.codec_mimetype;
        meta.originalCodec = audio_specific_config.original_codec_mimetype;
        meta.config = audio_specific_config.config;
        meta.refSampleDuration = 1024 / meta.audioSampleRate * meta.timescale;
      } else if (this.audio_metadata_.codec === "ac-3") {
        let ac3_frame = sample.codec === "ac-3" ? sample.data : null;
        let ac3_config = new AC3Config(ac3_frame);
        meta.audioSampleRate = ac3_config.sampling_rate;
        meta.channelCount = ac3_config.channel_count;
        meta.codec = ac3_config.codec_mimetype;
        meta.originalCodec = ac3_config.original_codec_mimetype;
        meta.config = ac3_config.config;
        meta.refSampleDuration = 1536 / meta.audioSampleRate * meta.timescale;
      } else if (this.audio_metadata_.codec === "opus") {
        meta.audioSampleRate = this.audio_metadata_.sample_rate;
        meta.channelCount = this.audio_metadata_.channel_count;
        meta.channelConfigCode = this.audio_metadata_.channel_config_code;
        meta.codec = "opus";
        meta.originalCodec = "opus";
        meta.config = void 0;
        meta.refSampleDuration = 20;
      } else if (this.audio_metadata_.codec === "mp3") {
        meta.audioSampleRate = this.audio_metadata_.sample_rate;
        meta.channelCount = this.audio_metadata_.channel_count;
        meta.codec = "mp3";
        meta.originalCodec = "mp3";
        meta.config = void 0;
      }
      if (this.audio_init_segment_dispatched_ == false) {
        logger_default.v(this.TAG, `Generated first AudioSpecificConfig for mimeType: ${meta.codec}`);
      }
      this.onTrackMetadata("audio", meta);
      this.audio_init_segment_dispatched_ = true;
      this.video_metadata_changed_ = false;
      let mi = this.media_info_;
      mi.hasAudio = true;
      mi.audioCodec = meta.originalCodec;
      mi.audioSampleRate = meta.audioSampleRate;
      mi.audioChannelCount = meta.channelCount;
      if (mi.hasVideo && mi.videoCodec) {
        mi.mimeType = `video/mp2t; codecs="${mi.videoCodec},${mi.audioCodec}"`;
      } else {
        mi.mimeType = `video/mp2t; codecs="${mi.audioCodec}"`;
      }
      if (mi.isComplete()) {
        this.onMediaInfo(mi);
      }
    }
    dispatchPESPrivateDataDescriptor(pid, stream_type, descriptor) {
      let desc = new PESPrivateDataDescriptor();
      desc.pid = pid;
      desc.stream_type = stream_type;
      desc.descriptor = descriptor;
      if (this.onPESPrivateDataDescriptor) {
        this.onPESPrivateDataDescriptor(desc);
      }
    }
    parsePESPrivateDataPayload(data, pts, dts, pid, stream_id) {
      let private_data = new PESPrivateData();
      private_data.pid = pid;
      private_data.stream_id = stream_id;
      private_data.len = data.byteLength;
      private_data.data = data;
      if (pts != void 0) {
        let pts_ms = Math.floor(pts / this.timescale_);
        private_data.pts = pts_ms;
      } else {
        private_data.nearest_pts = this.aac_last_sample_pts_;
      }
      if (dts != void 0) {
        let dts_ms = Math.floor(dts / this.timescale_);
        private_data.dts = dts_ms;
      }
      if (this.onPESPrivateData) {
        this.onPESPrivateData(private_data);
      }
    }
    parseTimedID3MetadataPayload(data, pts, dts, pid, stream_id) {
      let timed_id3_metadata = new PESPrivateData();
      timed_id3_metadata.pid = pid;
      timed_id3_metadata.stream_id = stream_id;
      timed_id3_metadata.len = data.byteLength;
      timed_id3_metadata.data = data;
      if (pts != void 0) {
        let pts_ms = Math.floor(pts / this.timescale_);
        timed_id3_metadata.pts = pts_ms;
      }
      if (dts != void 0) {
        let dts_ms = Math.floor(dts / this.timescale_);
        timed_id3_metadata.dts = dts_ms;
      }
      if (this.onTimedID3Metadata) {
        this.onTimedID3Metadata(timed_id3_metadata);
      }
    }
    parseSMPTE2038MetadataPayload(data, pts, dts, pid, stream_id) {
      let smpte2038_data = new SMPTE2038Data();
      smpte2038_data.pid = pid;
      smpte2038_data.stream_id = stream_id;
      smpte2038_data.len = data.byteLength;
      smpte2038_data.data = data;
      if (pts != void 0) {
        let pts_ms = Math.floor(pts / this.timescale_);
        smpte2038_data.pts = pts_ms;
      }
      smpte2038_data.nearest_pts = this.aac_last_sample_pts_;
      if (dts != void 0) {
        let dts_ms = Math.floor(dts / this.timescale_);
        smpte2038_data.dts = dts_ms;
      }
      smpte2038_data.ancillaries = smpte2038parse(data);
      if (this.onSMPTE2038Metadata) {
        this.onSMPTE2038Metadata(smpte2038_data);
      }
    }
  };
  var ts_demuxer_default = TSDemuxer;

  // node_modules/mpegts.js/src/remux/mp4-generator.js
  var MP4 = class _MP4 {
    static init() {
      _MP4.types = {
        avc1: [],
        avcC: [],
        btrt: [],
        dinf: [],
        dref: [],
        esds: [],
        ftyp: [],
        hdlr: [],
        hvc1: [],
        hvcC: [],
        mdat: [],
        mdhd: [],
        mdia: [],
        mfhd: [],
        minf: [],
        moof: [],
        moov: [],
        mp4a: [],
        mvex: [],
        mvhd: [],
        sdtp: [],
        stbl: [],
        stco: [],
        stsc: [],
        stsd: [],
        stsz: [],
        stts: [],
        tfdt: [],
        tfhd: [],
        traf: [],
        trak: [],
        trun: [],
        trex: [],
        tkhd: [],
        vmhd: [],
        smhd: [],
        ".mp3": [],
        Opus: [],
        dOps: [],
        "ac-3": [],
        dac3: []
      };
      for (let name in _MP4.types) {
        if (_MP4.types.hasOwnProperty(name)) {
          _MP4.types[name] = [
            name.charCodeAt(0),
            name.charCodeAt(1),
            name.charCodeAt(2),
            name.charCodeAt(3)
          ];
        }
      }
      let constants = _MP4.constants = {};
      constants.FTYP = new Uint8Array([
        105,
        115,
        111,
        109,
        // major_brand: isom
        0,
        0,
        0,
        1,
        // minor_version: 0x01
        105,
        115,
        111,
        109,
        // isom
        97,
        118,
        99,
        49
        // avc1
      ]);
      constants.STSD_PREFIX = new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) + flags
        0,
        0,
        0,
        1
        // entry_count
      ]);
      constants.STTS = new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) + flags
        0,
        0,
        0,
        0
        // entry_count
      ]);
      constants.STSC = constants.STCO = constants.STTS;
      constants.STSZ = new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) + flags
        0,
        0,
        0,
        0,
        // sample_size
        0,
        0,
        0,
        0
        // sample_count
      ]);
      constants.HDLR_VIDEO = new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) + flags
        0,
        0,
        0,
        0,
        // pre_defined
        118,
        105,
        100,
        101,
        // handler_type: 'vide'
        0,
        0,
        0,
        0,
        // reserved: 3 * 4 bytes
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        86,
        105,
        100,
        101,
        111,
        72,
        97,
        110,
        100,
        108,
        101,
        114,
        0
        // name: VideoHandler
      ]);
      constants.HDLR_AUDIO = new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) + flags
        0,
        0,
        0,
        0,
        // pre_defined
        115,
        111,
        117,
        110,
        // handler_type: 'soun'
        0,
        0,
        0,
        0,
        // reserved: 3 * 4 bytes
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        83,
        111,
        117,
        110,
        100,
        72,
        97,
        110,
        100,
        108,
        101,
        114,
        0
        // name: SoundHandler
      ]);
      constants.DREF = new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) + flags
        0,
        0,
        0,
        1,
        // entry_count
        0,
        0,
        0,
        12,
        // entry_size
        117,
        114,
        108,
        32,
        // type 'url '
        0,
        0,
        0,
        1
        // version(0) + flags
      ]);
      constants.SMHD = new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) + flags
        0,
        0,
        0,
        0
        // balance(2) + reserved(2)
      ]);
      constants.VMHD = new Uint8Array([
        0,
        0,
        0,
        1,
        // version(0) + flags
        0,
        0,
        // graphicsmode: 2 bytes
        0,
        0,
        0,
        0,
        // opcolor: 3 * 2 bytes
        0,
        0
      ]);
    }
    // Generate a box
    static box(type) {
      let size = 8;
      let result = null;
      let datas = Array.prototype.slice.call(arguments, 1);
      let arrayCount = datas.length;
      for (let i = 0; i < arrayCount; i++) {
        size += datas[i].byteLength;
      }
      result = new Uint8Array(size);
      result[0] = size >>> 24 & 255;
      result[1] = size >>> 16 & 255;
      result[2] = size >>> 8 & 255;
      result[3] = size & 255;
      result.set(type, 4);
      let offset = 8;
      for (let i = 0; i < arrayCount; i++) {
        result.set(datas[i], offset);
        offset += datas[i].byteLength;
      }
      return result;
    }
    // emit ftyp & moov
    static generateInitSegment(meta) {
      let ftyp = _MP4.box(_MP4.types.ftyp, _MP4.constants.FTYP);
      let moov = _MP4.moov(meta);
      let result = new Uint8Array(ftyp.byteLength + moov.byteLength);
      result.set(ftyp, 0);
      result.set(moov, ftyp.byteLength);
      return result;
    }
    // Movie metadata box
    static moov(meta) {
      let mvhd = _MP4.mvhd(meta.timescale, meta.duration);
      let trak = _MP4.trak(meta);
      let mvex = _MP4.mvex(meta);
      return _MP4.box(_MP4.types.moov, mvhd, trak, mvex);
    }
    // Movie header box
    static mvhd(timescale, duration) {
      return _MP4.box(_MP4.types.mvhd, new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) + flags
        0,
        0,
        0,
        0,
        // creation_time
        0,
        0,
        0,
        0,
        // modification_time
        timescale >>> 24 & 255,
        // timescale: 4 bytes
        timescale >>> 16 & 255,
        timescale >>> 8 & 255,
        timescale & 255,
        duration >>> 24 & 255,
        // duration: 4 bytes
        duration >>> 16 & 255,
        duration >>> 8 & 255,
        duration & 255,
        0,
        1,
        0,
        0,
        // Preferred rate: 1.0
        1,
        0,
        0,
        0,
        // PreferredVolume(1.0, 2bytes) + reserved(2bytes)
        0,
        0,
        0,
        0,
        // reserved: 4 + 4 bytes
        0,
        0,
        0,
        0,
        0,
        1,
        0,
        0,
        // ----begin composition matrix----
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        1,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        64,
        0,
        0,
        0,
        // ----end composition matrix----
        0,
        0,
        0,
        0,
        // ----begin pre_defined 6 * 4 bytes----
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        // ----end pre_defined 6 * 4 bytes----
        255,
        255,
        255,
        255
        // next_track_ID
      ]));
    }
    // Track box
    static trak(meta) {
      return _MP4.box(_MP4.types.trak, _MP4.tkhd(meta), _MP4.mdia(meta));
    }
    // Track header box
    static tkhd(meta) {
      let trackId = meta.id, duration = meta.duration;
      let width = meta.presentWidth, height = meta.presentHeight;
      return _MP4.box(_MP4.types.tkhd, new Uint8Array([
        0,
        0,
        0,
        7,
        // version(0) + flags
        0,
        0,
        0,
        0,
        // creation_time
        0,
        0,
        0,
        0,
        // modification_time
        trackId >>> 24 & 255,
        // track_ID: 4 bytes
        trackId >>> 16 & 255,
        trackId >>> 8 & 255,
        trackId & 255,
        0,
        0,
        0,
        0,
        // reserved: 4 bytes
        duration >>> 24 & 255,
        // duration: 4 bytes
        duration >>> 16 & 255,
        duration >>> 8 & 255,
        duration & 255,
        0,
        0,
        0,
        0,
        // reserved: 2 * 4 bytes
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        // layer(2bytes) + alternate_group(2bytes)
        0,
        0,
        0,
        0,
        // volume(2bytes) + reserved(2bytes)
        0,
        1,
        0,
        0,
        // ----begin composition matrix----
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        1,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        64,
        0,
        0,
        0,
        // ----end composition matrix----
        width >>> 8 & 255,
        // width and height
        width & 255,
        0,
        0,
        height >>> 8 & 255,
        height & 255,
        0,
        0
      ]));
    }
    // Media Box
    static mdia(meta) {
      return _MP4.box(_MP4.types.mdia, _MP4.mdhd(meta), _MP4.hdlr(meta), _MP4.minf(meta));
    }
    // Media header box
    static mdhd(meta) {
      let timescale = meta.timescale;
      let duration = meta.duration;
      return _MP4.box(_MP4.types.mdhd, new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) + flags
        0,
        0,
        0,
        0,
        // creation_time
        0,
        0,
        0,
        0,
        // modification_time
        timescale >>> 24 & 255,
        // timescale: 4 bytes
        timescale >>> 16 & 255,
        timescale >>> 8 & 255,
        timescale & 255,
        duration >>> 24 & 255,
        // duration: 4 bytes
        duration >>> 16 & 255,
        duration >>> 8 & 255,
        duration & 255,
        85,
        196,
        // language: und (undetermined)
        0,
        0
        // pre_defined = 0
      ]));
    }
    // Media handler reference box
    static hdlr(meta) {
      let data = null;
      if (meta.type === "audio") {
        data = _MP4.constants.HDLR_AUDIO;
      } else {
        data = _MP4.constants.HDLR_VIDEO;
      }
      return _MP4.box(_MP4.types.hdlr, data);
    }
    // Media infomation box
    static minf(meta) {
      let xmhd = null;
      if (meta.type === "audio") {
        xmhd = _MP4.box(_MP4.types.smhd, _MP4.constants.SMHD);
      } else {
        xmhd = _MP4.box(_MP4.types.vmhd, _MP4.constants.VMHD);
      }
      return _MP4.box(_MP4.types.minf, xmhd, _MP4.dinf(), _MP4.stbl(meta));
    }
    // Data infomation box
    static dinf() {
      let result = _MP4.box(
        _MP4.types.dinf,
        _MP4.box(_MP4.types.dref, _MP4.constants.DREF)
      );
      return result;
    }
    // Sample table box
    static stbl(meta) {
      let result = _MP4.box(
        _MP4.types.stbl,
        // type: stbl
        _MP4.stsd(meta),
        // Sample Description Table
        _MP4.box(_MP4.types.stts, _MP4.constants.STTS),
        // Time-To-Sample
        _MP4.box(_MP4.types.stsc, _MP4.constants.STSC),
        // Sample-To-Chunk
        _MP4.box(_MP4.types.stsz, _MP4.constants.STSZ),
        // Sample size
        _MP4.box(_MP4.types.stco, _MP4.constants.STCO)
        // Chunk offset
      );
      return result;
    }
    // Sample description box
    static stsd(meta) {
      if (meta.type === "audio") {
        if (meta.codec === "mp3") {
          return _MP4.box(_MP4.types.stsd, _MP4.constants.STSD_PREFIX, _MP4.mp3(meta));
        } else if (meta.codec === "ac-3") {
          return _MP4.box(_MP4.types.stsd, _MP4.constants.STSD_PREFIX, _MP4.ac3(meta));
        } else if (meta.codec === "opus") {
          return _MP4.box(_MP4.types.stsd, _MP4.constants.STSD_PREFIX, _MP4.Opus(meta));
        }
        return _MP4.box(_MP4.types.stsd, _MP4.constants.STSD_PREFIX, _MP4.mp4a(meta));
      } else if (meta.type === "video" && meta.codec.startsWith("hvc1")) {
        return _MP4.box(_MP4.types.stsd, _MP4.constants.STSD_PREFIX, _MP4.hvc1(meta));
      } else {
        return _MP4.box(_MP4.types.stsd, _MP4.constants.STSD_PREFIX, _MP4.avc1(meta));
      }
    }
    static mp3(meta) {
      let channelCount = meta.channelCount;
      let sampleRate = meta.audioSampleRate;
      let data = new Uint8Array([
        0,
        0,
        0,
        0,
        // reserved(4)
        0,
        0,
        0,
        1,
        // reserved(2) + data_reference_index(2)
        0,
        0,
        0,
        0,
        // reserved: 2 * 4 bytes
        0,
        0,
        0,
        0,
        0,
        channelCount,
        // channelCount(2)
        0,
        16,
        // sampleSize(2)
        0,
        0,
        0,
        0,
        // reserved(4)
        sampleRate >>> 8 & 255,
        // Audio sample rate
        sampleRate & 255,
        0,
        0
      ]);
      return _MP4.box(_MP4.types[".mp3"], data);
    }
    static mp4a(meta) {
      let channelCount = meta.channelCount;
      let sampleRate = meta.audioSampleRate;
      let data = new Uint8Array([
        0,
        0,
        0,
        0,
        // reserved(4)
        0,
        0,
        0,
        1,
        // reserved(2) + data_reference_index(2)
        0,
        0,
        0,
        0,
        // reserved: 2 * 4 bytes
        0,
        0,
        0,
        0,
        0,
        channelCount,
        // channelCount(2)
        0,
        16,
        // sampleSize(2)
        0,
        0,
        0,
        0,
        // reserved(4)
        sampleRate >>> 8 & 255,
        // Audio sample rate
        sampleRate & 255,
        0,
        0
      ]);
      return _MP4.box(_MP4.types.mp4a, data, _MP4.esds(meta));
    }
    static ac3(meta) {
      let channelCount = meta.channelCount;
      let sampleRate = meta.audioSampleRate;
      let data = new Uint8Array([
        0,
        0,
        0,
        0,
        // reserved(4)
        0,
        0,
        0,
        1,
        // reserved(2) + data_reference_index(2)
        0,
        0,
        0,
        0,
        // reserved: 2 * 4 bytes
        0,
        0,
        0,
        0,
        0,
        channelCount,
        // channelCount(2)
        0,
        16,
        // sampleSize(2)
        0,
        0,
        0,
        0,
        // reserved(4)
        sampleRate >>> 8 & 255,
        // Audio sample rate
        sampleRate & 255,
        0,
        0
      ]);
      return _MP4.box(_MP4.types["ac-3"], data, _MP4.box(_MP4.types.dac3, new Uint8Array(meta.config)));
    }
    static esds(meta) {
      let config = meta.config || [];
      let configSize = config.length;
      let data = new Uint8Array([
        0,
        0,
        0,
        0,
        // version 0 + flags
        3,
        // descriptor_type
        23 + configSize,
        // length3
        0,
        1,
        // es_id
        0,
        // stream_priority
        4,
        // descriptor_type
        15 + configSize,
        // length
        64,
        // codec: mpeg4_audio
        21,
        // stream_type: Audio
        0,
        0,
        0,
        // buffer_size
        0,
        0,
        0,
        0,
        // maxBitrate
        0,
        0,
        0,
        0,
        // avgBitrate
        5
        // descriptor_type
      ].concat([
        configSize
      ]).concat(
        config
      ).concat([
        6,
        1,
        2
        // GASpecificConfig
      ]));
      return _MP4.box(_MP4.types.esds, data);
    }
    static Opus(meta) {
      let channelCount = meta.channelCount;
      let sampleRate = meta.audioSampleRate;
      let data = new Uint8Array([
        0,
        0,
        0,
        0,
        // reserved(4)
        0,
        0,
        0,
        1,
        // reserved(2) + data_reference_index(2)
        0,
        0,
        0,
        0,
        // reserved: 2 * 4 bytes
        0,
        0,
        0,
        0,
        0,
        channelCount,
        // channelCount(2)
        0,
        16,
        // sampleSize(2)
        0,
        0,
        0,
        0,
        // reserved(4)
        sampleRate >>> 8 & 255,
        // Audio sample rate
        sampleRate & 255,
        0,
        0
      ]);
      return _MP4.box(_MP4.types.Opus, data, _MP4.dOps(meta));
    }
    static dOps(meta) {
      let channelCount = meta.channelCount;
      let channelConfigCode = meta.channelConfigCode;
      let sampleRate = meta.audioSampleRate;
      if (meta.config) {
        return _MP4.box(_MP4.types.dOps, data);
      }
      let mapping = [];
      switch (channelConfigCode) {
        case 1:
        case 2:
          mapping = [0];
          break;
        case 0:
          mapping = [255, 1, 1, 0, 1];
          break;
        case 128:
          mapping = [255, 2, 0, 0, 1];
          break;
        case 3:
          mapping = [1, 2, 1, 0, 2, 1];
          break;
        case 4:
          mapping = [1, 2, 2, 0, 1, 2, 3];
          break;
        case 5:
          mapping = [1, 3, 2, 0, 4, 1, 2, 3];
          break;
        case 6:
          mapping = [1, 4, 2, 0, 4, 1, 2, 3, 5];
          break;
        case 7:
          mapping = [1, 4, 2, 0, 4, 1, 2, 3, 5, 6];
          break;
        case 8:
          mapping = [1, 5, 3, 0, 6, 1, 2, 3, 4, 5, 7];
          break;
        case 130:
          mapping = [1, 1, 2, 0, 1];
          break;
        case 131:
          mapping = [1, 1, 3, 0, 1, 2];
          break;
        case 132:
          mapping = [1, 1, 4, 0, 1, 2, 3];
          break;
        case 133:
          mapping = [1, 1, 5, 0, 1, 2, 3, 4];
          break;
        case 134:
          mapping = [1, 1, 6, 0, 1, 2, 3, 4, 5];
          break;
        case 135:
          mapping = [1, 1, 7, 0, 1, 2, 3, 4, 5, 6];
          break;
        case 136:
          mapping = [1, 1, 8, 0, 1, 2, 3, 4, 5, 6, 7];
          break;
      }
      let data = new Uint8Array([
        0,
        // Version (1)
        channelCount,
        // OutputChannelCount: 2
        0,
        0,
        // PreSkip: 2
        sampleRate >>> 24 & 255,
        // Audio sample rate: 4
        sampleRate >>> 17 & 255,
        sampleRate >>> 8 & 255,
        sampleRate >>> 0 & 255,
        0,
        0,
        // Global Gain : 2
        ...mapping
      ]);
      return _MP4.box(_MP4.types.dOps, data);
    }
    static avc1(meta) {
      let avcc = meta.avcc;
      let width = meta.codecWidth, height = meta.codecHeight;
      let data = new Uint8Array([
        0,
        0,
        0,
        0,
        // reserved(4)
        0,
        0,
        0,
        1,
        // reserved(2) + data_reference_index(2)
        0,
        0,
        0,
        0,
        // pre_defined(2) + reserved(2)
        0,
        0,
        0,
        0,
        // pre_defined: 3 * 4 bytes
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        width >>> 8 & 255,
        // width: 2 bytes
        width & 255,
        height >>> 8 & 255,
        // height: 2 bytes
        height & 255,
        0,
        72,
        0,
        0,
        // horizresolution: 4 bytes
        0,
        72,
        0,
        0,
        // vertresolution: 4 bytes
        0,
        0,
        0,
        0,
        // reserved: 4 bytes
        0,
        1,
        // frame_count
        10,
        // strlen
        120,
        113,
        113,
        47,
        // compressorname: 32 bytes
        102,
        108,
        118,
        46,
        106,
        115,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        24,
        // depth
        255,
        255
        // pre_defined = -1
      ]);
      return _MP4.box(_MP4.types.avc1, data, _MP4.box(_MP4.types.avcC, avcc));
    }
    static hvc1(meta) {
      let hvcc = meta.hvcc;
      let width = meta.codecWidth, height = meta.codecHeight;
      let data = new Uint8Array([
        0,
        0,
        0,
        0,
        // reserved(4)
        0,
        0,
        0,
        1,
        // reserved(2) + data_reference_index(2)
        0,
        0,
        0,
        0,
        // pre_defined(2) + reserved(2)
        0,
        0,
        0,
        0,
        // pre_defined: 3 * 4 bytes
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        width >>> 8 & 255,
        // width: 2 bytes
        width & 255,
        height >>> 8 & 255,
        // height: 2 bytes
        height & 255,
        0,
        72,
        0,
        0,
        // horizresolution: 4 bytes
        0,
        72,
        0,
        0,
        // vertresolution: 4 bytes
        0,
        0,
        0,
        0,
        // reserved: 4 bytes
        0,
        1,
        // frame_count
        10,
        // strlen
        120,
        113,
        113,
        47,
        // compressorname: 32 bytes
        102,
        108,
        118,
        46,
        106,
        115,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        24,
        // depth
        255,
        255
        // pre_defined = -1
      ]);
      return _MP4.box(_MP4.types.hvc1, data, _MP4.box(_MP4.types.hvcC, hvcc));
    }
    // Movie Extends box
    static mvex(meta) {
      return _MP4.box(_MP4.types.mvex, _MP4.trex(meta));
    }
    // Track Extends box
    static trex(meta) {
      let trackId = meta.id;
      let data = new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) + flags
        trackId >>> 24 & 255,
        // track_ID
        trackId >>> 16 & 255,
        trackId >>> 8 & 255,
        trackId & 255,
        0,
        0,
        0,
        1,
        // default_sample_description_index
        0,
        0,
        0,
        0,
        // default_sample_duration
        0,
        0,
        0,
        0,
        // default_sample_size
        0,
        1,
        0,
        1
        // default_sample_flags
      ]);
      return _MP4.box(_MP4.types.trex, data);
    }
    // Movie fragment box
    static moof(track, baseMediaDecodeTime) {
      return _MP4.box(_MP4.types.moof, _MP4.mfhd(track.sequenceNumber), _MP4.traf(track, baseMediaDecodeTime));
    }
    static mfhd(sequenceNumber) {
      let data = new Uint8Array([
        0,
        0,
        0,
        0,
        sequenceNumber >>> 24 & 255,
        // sequence_number: int32
        sequenceNumber >>> 16 & 255,
        sequenceNumber >>> 8 & 255,
        sequenceNumber & 255
      ]);
      return _MP4.box(_MP4.types.mfhd, data);
    }
    // Track fragment box
    static traf(track, baseMediaDecodeTime) {
      let trackId = track.id;
      let tfhd = _MP4.box(_MP4.types.tfhd, new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) & flags
        trackId >>> 24 & 255,
        // track_ID
        trackId >>> 16 & 255,
        trackId >>> 8 & 255,
        trackId & 255
      ]));
      let tfdt = _MP4.box(_MP4.types.tfdt, new Uint8Array([
        0,
        0,
        0,
        0,
        // version(0) & flags
        baseMediaDecodeTime >>> 24 & 255,
        // baseMediaDecodeTime: int32
        baseMediaDecodeTime >>> 16 & 255,
        baseMediaDecodeTime >>> 8 & 255,
        baseMediaDecodeTime & 255
      ]));
      let sdtp = _MP4.sdtp(track);
      let trun = _MP4.trun(track, sdtp.byteLength + 16 + 16 + 8 + 16 + 8 + 8);
      return _MP4.box(_MP4.types.traf, tfhd, tfdt, trun, sdtp);
    }
    // Sample Dependency Type box
    static sdtp(track) {
      let samples = track.samples || [];
      let sampleCount = samples.length;
      let data = new Uint8Array(4 + sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        let flags = samples[i].flags;
        data[i + 4] = flags.isLeading << 6 | flags.dependsOn << 4 | flags.isDependedOn << 2 | flags.hasRedundancy;
      }
      return _MP4.box(_MP4.types.sdtp, data);
    }
    // Track fragment run box
    static trun(track, offset) {
      let samples = track.samples || [];
      let sampleCount = samples.length;
      let dataSize = 12 + 16 * sampleCount;
      let data = new Uint8Array(dataSize);
      offset += 8 + dataSize;
      data.set([
        0,
        0,
        15,
        1,
        // version(0) & flags
        sampleCount >>> 24 & 255,
        // sample_count
        sampleCount >>> 16 & 255,
        sampleCount >>> 8 & 255,
        sampleCount & 255,
        offset >>> 24 & 255,
        // data_offset
        offset >>> 16 & 255,
        offset >>> 8 & 255,
        offset & 255
      ], 0);
      for (let i = 0; i < sampleCount; i++) {
        let duration = samples[i].duration;
        let size = samples[i].size;
        let flags = samples[i].flags;
        let cts = samples[i].cts;
        data.set([
          duration >>> 24 & 255,
          // sample_duration
          duration >>> 16 & 255,
          duration >>> 8 & 255,
          duration & 255,
          size >>> 24 & 255,
          // sample_size
          size >>> 16 & 255,
          size >>> 8 & 255,
          size & 255,
          flags.isLeading << 2 | flags.dependsOn,
          // sample_flags
          flags.isDependedOn << 6 | flags.hasRedundancy << 4 | flags.isNonSync,
          0,
          0,
          // sample_degradation_priority
          cts >>> 24 & 255,
          // sample_composition_time_offset
          cts >>> 16 & 255,
          cts >>> 8 & 255,
          cts & 255
        ], 12 + 16 * i);
      }
      return _MP4.box(_MP4.types.trun, data);
    }
    static mdat(data) {
      return _MP4.box(_MP4.types.mdat, data);
    }
  };
  MP4.init();
  var mp4_generator_default = MP4;

  // node_modules/mpegts.js/src/remux/aac-silent.js
  var AAC = class {
    static getSilentFrame(codec, channelCount) {
      if (codec === "mp4a.40.2") {
        if (channelCount === 1) {
          return new Uint8Array([0, 200, 0, 128, 35, 128]);
        } else if (channelCount === 2) {
          return new Uint8Array([33, 0, 73, 144, 2, 25, 0, 35, 128]);
        } else if (channelCount === 3) {
          return new Uint8Array([0, 200, 0, 128, 32, 132, 1, 38, 64, 8, 100, 0, 142]);
        } else if (channelCount === 4) {
          return new Uint8Array([0, 200, 0, 128, 32, 132, 1, 38, 64, 8, 100, 0, 128, 44, 128, 8, 2, 56]);
        } else if (channelCount === 5) {
          return new Uint8Array([0, 200, 0, 128, 32, 132, 1, 38, 64, 8, 100, 0, 130, 48, 4, 153, 0, 33, 144, 2, 56]);
        } else if (channelCount === 6) {
          return new Uint8Array([0, 200, 0, 128, 32, 132, 1, 38, 64, 8, 100, 0, 130, 48, 4, 153, 0, 33, 144, 2, 0, 178, 0, 32, 8, 224]);
        }
      } else {
        if (channelCount === 1) {
          return new Uint8Array([1, 64, 34, 128, 163, 78, 230, 128, 186, 8, 0, 0, 0, 28, 6, 241, 193, 10, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 94]);
        } else if (channelCount === 2) {
          return new Uint8Array([1, 64, 34, 128, 163, 94, 230, 128, 186, 8, 0, 0, 0, 0, 149, 0, 6, 241, 161, 10, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 94]);
        } else if (channelCount === 3) {
          return new Uint8Array([1, 64, 34, 128, 163, 94, 230, 128, 186, 8, 0, 0, 0, 0, 149, 0, 6, 241, 161, 10, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 94]);
        }
      }
      return null;
    }
  };
  var aac_silent_default = AAC;

  // node_modules/mpegts.js/src/utils/browser.js
  var Browser = {};
  function detect() {
    let ua = self.navigator.userAgent.toLowerCase();
    let match = /(edge)\/([\w.]+)/.exec(ua) || /(opr)[\/]([\w.]+)/.exec(ua) || /(chrome)[ \/]([\w.]+)/.exec(ua) || /(iemobile)[\/]([\w.]+)/.exec(ua) || /(version)(applewebkit)[ \/]([\w.]+).*(safari)[ \/]([\w.]+)/.exec(ua) || /(webkit)[ \/]([\w.]+).*(version)[ \/]([\w.]+).*(safari)[ \/]([\w.]+)/.exec(ua) || /(webkit)[ \/]([\w.]+)/.exec(ua) || /(opera)(?:.*version|)[ \/]([\w.]+)/.exec(ua) || /(msie) ([\w.]+)/.exec(ua) || ua.indexOf("trident") >= 0 && /(rv)(?::| )([\w.]+)/.exec(ua) || ua.indexOf("compatible") < 0 && /(firefox)[ \/]([\w.]+)/.exec(ua) || [];
    let platform_match = /(ipad)/.exec(ua) || /(ipod)/.exec(ua) || /(windows phone)/.exec(ua) || /(iphone)/.exec(ua) || /(kindle)/.exec(ua) || /(android)/.exec(ua) || /(windows)/.exec(ua) || /(mac)/.exec(ua) || /(linux)/.exec(ua) || /(cros)/.exec(ua) || [];
    let matched = {
      browser: match[5] || match[3] || match[1] || "",
      version: match[2] || match[4] || "0",
      majorVersion: match[4] || match[2] || "0",
      platform: platform_match[0] || ""
    };
    let browser = {};
    if (matched.browser) {
      browser[matched.browser] = true;
      let versionArray = matched.majorVersion.split(".");
      browser.version = {
        major: parseInt(matched.majorVersion, 10),
        string: matched.version
      };
      if (versionArray.length > 1) {
        browser.version.minor = parseInt(versionArray[1], 10);
      }
      if (versionArray.length > 2) {
        browser.version.build = parseInt(versionArray[2], 10);
      }
    }
    if (matched.platform) {
      browser[matched.platform] = true;
    }
    if (browser.chrome || browser.opr || browser.safari) {
      browser.webkit = true;
    }
    if (browser.rv || browser.iemobile) {
      if (browser.rv) {
        delete browser.rv;
      }
      let msie = "msie";
      matched.browser = msie;
      browser[msie] = true;
    }
    if (browser.edge) {
      delete browser.edge;
      let msedge = "msedge";
      matched.browser = msedge;
      browser[msedge] = true;
    }
    if (browser.opr) {
      let opera = "opera";
      matched.browser = opera;
      browser[opera] = true;
    }
    if (browser.safari && browser.android) {
      let android = "android";
      matched.browser = android;
      browser[android] = true;
    }
    browser.name = matched.browser;
    browser.platform = matched.platform;
    for (let key in Browser) {
      if (Browser.hasOwnProperty(key)) {
        delete Browser[key];
      }
    }
    Object.assign(Browser, browser);
  }
  detect();
  var browser_default = Browser;

  // node_modules/mpegts.js/src/core/media-segment-info.js
  var SampleInfo = class {
    constructor(dts, pts, duration, originalDts, isSync) {
      this.dts = dts;
      this.pts = pts;
      this.duration = duration;
      this.originalDts = originalDts;
      this.isSyncPoint = isSync;
      this.fileposition = null;
    }
  };
  var MediaSegmentInfo = class {
    constructor() {
      this.beginDts = 0;
      this.endDts = 0;
      this.beginPts = 0;
      this.endPts = 0;
      this.originalBeginDts = 0;
      this.originalEndDts = 0;
      this.syncPoints = [];
      this.firstSample = null;
      this.lastSample = null;
    }
    appendSyncPoint(sampleInfo) {
      sampleInfo.isSyncPoint = true;
      this.syncPoints.push(sampleInfo);
    }
  };
  var MediaSegmentInfoList = class {
    constructor(type) {
      this._type = type;
      this._list = [];
      this._lastAppendLocation = -1;
    }
    get type() {
      return this._type;
    }
    get length() {
      return this._list.length;
    }
    isEmpty() {
      return this._list.length === 0;
    }
    clear() {
      this._list = [];
      this._lastAppendLocation = -1;
    }
    _searchNearestSegmentBefore(originalBeginDts) {
      let list = this._list;
      if (list.length === 0) {
        return -2;
      }
      let last = list.length - 1;
      let mid = 0;
      let lbound = 0;
      let ubound = last;
      let idx = 0;
      if (originalBeginDts < list[0].originalBeginDts) {
        idx = -1;
        return idx;
      }
      while (lbound <= ubound) {
        mid = lbound + Math.floor((ubound - lbound) / 2);
        if (mid === last || originalBeginDts > list[mid].lastSample.originalDts && originalBeginDts < list[mid + 1].originalBeginDts) {
          idx = mid;
          break;
        } else if (list[mid].originalBeginDts < originalBeginDts) {
          lbound = mid + 1;
        } else {
          ubound = mid - 1;
        }
      }
      return idx;
    }
    _searchNearestSegmentAfter(originalBeginDts) {
      return this._searchNearestSegmentBefore(originalBeginDts) + 1;
    }
    append(mediaSegmentInfo) {
      let list = this._list;
      let msi = mediaSegmentInfo;
      let lastAppendIdx = this._lastAppendLocation;
      let insertIdx = 0;
      if (lastAppendIdx !== -1 && lastAppendIdx < list.length && msi.originalBeginDts >= list[lastAppendIdx].lastSample.originalDts && (lastAppendIdx === list.length - 1 || lastAppendIdx < list.length - 1 && msi.originalBeginDts < list[lastAppendIdx + 1].originalBeginDts)) {
        insertIdx = lastAppendIdx + 1;
      } else {
        if (list.length > 0) {
          insertIdx = this._searchNearestSegmentBefore(msi.originalBeginDts) + 1;
        }
      }
      this._lastAppendLocation = insertIdx;
      this._list.splice(insertIdx, 0, msi);
    }
    getLastSegmentBefore(originalBeginDts) {
      let idx = this._searchNearestSegmentBefore(originalBeginDts);
      if (idx >= 0) {
        return this._list[idx];
      } else {
        return null;
      }
    }
    getLastSampleBefore(originalBeginDts) {
      let segment = this.getLastSegmentBefore(originalBeginDts);
      if (segment != null) {
        return segment.lastSample;
      } else {
        return null;
      }
    }
    getLastSyncPointBefore(originalBeginDts) {
      let segmentIdx = this._searchNearestSegmentBefore(originalBeginDts);
      let syncPoints = this._list[segmentIdx].syncPoints;
      while (syncPoints.length === 0 && segmentIdx > 0) {
        segmentIdx--;
        syncPoints = this._list[segmentIdx].syncPoints;
      }
      if (syncPoints.length > 0) {
        return syncPoints[syncPoints.length - 1];
      } else {
        return null;
      }
    }
  };

  // node_modules/mpegts.js/src/remux/mp4-remuxer.js
  var MP4Remuxer = class {
    constructor(config) {
      this.TAG = "MP4Remuxer";
      this._config = config;
      this._isLive = config.isLive === true ? true : false;
      this._dtsBase = -1;
      this._dtsBaseInited = false;
      this._audioDtsBase = Infinity;
      this._videoDtsBase = Infinity;
      this._audioNextDts = void 0;
      this._videoNextDts = void 0;
      this._audioStashedLastSample = null;
      this._videoStashedLastSample = null;
      this._audioMeta = null;
      this._videoMeta = null;
      this._audioSegmentInfoList = new MediaSegmentInfoList("audio");
      this._videoSegmentInfoList = new MediaSegmentInfoList("video");
      this._onInitSegment = null;
      this._onMediaSegment = null;
      this._forceFirstIDR = browser_default.chrome && (browser_default.version.major < 50 || browser_default.version.major === 50 && browser_default.version.build < 2661) ? true : false;
      this._fillSilentAfterSeek = browser_default.msedge || browser_default.msie;
      this._mp3UseMpegAudio = !browser_default.firefox;
      this._fillAudioTimestampGap = this._config.fixAudioTimestampGap;
    }
    destroy() {
      this._dtsBase = -1;
      this._dtsBaseInited = false;
      this._audioMeta = null;
      this._videoMeta = null;
      this._audioSegmentInfoList.clear();
      this._audioSegmentInfoList = null;
      this._videoSegmentInfoList.clear();
      this._videoSegmentInfoList = null;
      this._onInitSegment = null;
      this._onMediaSegment = null;
    }
    bindDataSource(producer) {
      producer.onDataAvailable = this.remux.bind(this);
      producer.onTrackMetadata = this._onTrackMetadataReceived.bind(this);
      return this;
    }
    /* prototype: function onInitSegment(type: string, initSegment: ArrayBuffer): void
       InitSegment: {
           type: string,
           data: ArrayBuffer,
           codec: string,
           container: string
       }
    */
    get onInitSegment() {
      return this._onInitSegment;
    }
    set onInitSegment(callback) {
      this._onInitSegment = callback;
    }
    /* prototype: function onMediaSegment(type: string, mediaSegment: MediaSegment): void
       MediaSegment: {
           type: string,
           data: ArrayBuffer,
           sampleCount: int32
           info: MediaSegmentInfo
       }
    */
    get onMediaSegment() {
      return this._onMediaSegment;
    }
    set onMediaSegment(callback) {
      this._onMediaSegment = callback;
    }
    insertDiscontinuity() {
      this._audioNextDts = this._videoNextDts = void 0;
    }
    seek(originalDts) {
      this._audioStashedLastSample = null;
      this._videoStashedLastSample = null;
      this._videoSegmentInfoList.clear();
      this._audioSegmentInfoList.clear();
    }
    remux(audioTrack, videoTrack) {
      if (!this._onMediaSegment) {
        throw new IllegalStateException("MP4Remuxer: onMediaSegment callback must be specificed!");
      }
      if (!this._dtsBaseInited) {
        this._calculateDtsBase(audioTrack, videoTrack);
      }
      if (videoTrack) {
        this._remuxVideo(videoTrack);
      }
      if (audioTrack) {
        this._remuxAudio(audioTrack);
      }
    }
    _onTrackMetadataReceived(type, metadata) {
      let metabox = null;
      let container = "mp4";
      let codec = metadata.codec;
      if (type === "audio") {
        this._audioMeta = metadata;
        if (metadata.codec === "mp3" && this._mp3UseMpegAudio) {
          container = "mpeg";
          codec = "";
          metabox = new Uint8Array();
        } else {
          metabox = mp4_generator_default.generateInitSegment(metadata);
        }
      } else if (type === "video") {
        this._videoMeta = metadata;
        metabox = mp4_generator_default.generateInitSegment(metadata);
      } else {
        return;
      }
      if (!this._onInitSegment) {
        throw new IllegalStateException("MP4Remuxer: onInitSegment callback must be specified!");
      }
      this._onInitSegment(type, {
        type,
        data: metabox.buffer,
        codec,
        container: `${type}/${container}`,
        mediaDuration: metadata.duration
        // in timescale 1000 (milliseconds)
      });
    }
    _calculateDtsBase(audioTrack, videoTrack) {
      if (this._dtsBaseInited) {
        return;
      }
      if (audioTrack && audioTrack.samples && audioTrack.samples.length) {
        this._audioDtsBase = audioTrack.samples[0].dts;
      }
      if (videoTrack && videoTrack.samples && videoTrack.samples.length) {
        this._videoDtsBase = videoTrack.samples[0].dts;
      }
      this._dtsBase = Math.min(this._audioDtsBase, this._videoDtsBase);
      this._dtsBaseInited = true;
    }
    getTimestampBase() {
      if (!this._dtsBaseInited) {
        return void 0;
      }
      return this._dtsBase;
    }
    flushStashedSamples() {
      let videoSample = this._videoStashedLastSample;
      let audioSample = this._audioStashedLastSample;
      let videoTrack = {
        type: "video",
        id: 1,
        sequenceNumber: 0,
        samples: [],
        length: 0
      };
      if (videoSample != null) {
        videoTrack.samples.push(videoSample);
        videoTrack.length = videoSample.length;
      }
      let audioTrack = {
        type: "audio",
        id: 2,
        sequenceNumber: 0,
        samples: [],
        length: 0
      };
      if (audioSample != null) {
        audioTrack.samples.push(audioSample);
        audioTrack.length = audioSample.length;
      }
      this._videoStashedLastSample = null;
      this._audioStashedLastSample = null;
      this._remuxVideo(videoTrack, true);
      this._remuxAudio(audioTrack, true);
    }
    _remuxAudio(audioTrack, force) {
      if (this._audioMeta == null) {
        return;
      }
      let track = audioTrack;
      let samples = track.samples;
      let dtsCorrection = void 0;
      let firstDts = -1, lastDts = -1, lastPts = -1;
      let refSampleDuration = this._audioMeta.refSampleDuration;
      let mpegRawTrack = this._audioMeta.codec === "mp3" && this._mp3UseMpegAudio;
      let firstSegmentAfterSeek = this._dtsBaseInited && this._audioNextDts === void 0;
      let insertPrefixSilentFrame = false;
      if (!samples || samples.length === 0) {
        return;
      }
      if (samples.length === 1 && !force) {
        return;
      }
      let offset = 0;
      let mdatbox = null;
      let mdatBytes = 0;
      if (mpegRawTrack) {
        offset = 0;
        mdatBytes = track.length;
      } else {
        offset = 8;
        mdatBytes = 8 + track.length;
      }
      let lastSample = null;
      if (samples.length > 1) {
        lastSample = samples.pop();
        mdatBytes -= lastSample.length;
      }
      if (this._audioStashedLastSample != null) {
        let sample = this._audioStashedLastSample;
        this._audioStashedLastSample = null;
        samples.unshift(sample);
        mdatBytes += sample.length;
      }
      if (lastSample != null) {
        this._audioStashedLastSample = lastSample;
      }
      let firstSampleOriginalDts = samples[0].dts - this._dtsBase;
      if (this._audioNextDts) {
        dtsCorrection = firstSampleOriginalDts - this._audioNextDts;
      } else {
        if (this._audioSegmentInfoList.isEmpty()) {
          dtsCorrection = 0;
          if (this._fillSilentAfterSeek && !this._videoSegmentInfoList.isEmpty()) {
            if (this._audioMeta.originalCodec !== "mp3") {
              insertPrefixSilentFrame = true;
            }
          }
        } else {
          let lastSample2 = this._audioSegmentInfoList.getLastSampleBefore(firstSampleOriginalDts);
          if (lastSample2 != null) {
            let distance = firstSampleOriginalDts - (lastSample2.originalDts + lastSample2.duration);
            if (distance <= 3) {
              distance = 0;
            }
            let expectedDts = lastSample2.dts + lastSample2.duration + distance;
            dtsCorrection = firstSampleOriginalDts - expectedDts;
          } else {
            dtsCorrection = 0;
          }
        }
      }
      if (insertPrefixSilentFrame) {
        let firstSampleDts = firstSampleOriginalDts - dtsCorrection;
        let videoSegment = this._videoSegmentInfoList.getLastSegmentBefore(firstSampleOriginalDts);
        if (videoSegment != null && videoSegment.beginDts < firstSampleDts) {
          let silentUnit = aac_silent_default.getSilentFrame(this._audioMeta.originalCodec, this._audioMeta.channelCount);
          if (silentUnit) {
            let dts = videoSegment.beginDts;
            let silentFrameDuration = firstSampleDts - videoSegment.beginDts;
            logger_default.v(this.TAG, `InsertPrefixSilentAudio: dts: ${dts}, duration: ${silentFrameDuration}`);
            samples.unshift({ unit: silentUnit, dts, pts: dts });
            mdatBytes += silentUnit.byteLength;
          }
        } else {
          insertPrefixSilentFrame = false;
        }
      }
      let mp4Samples = [];
      for (let i = 0; i < samples.length; i++) {
        let sample = samples[i];
        let unit = sample.unit;
        let originalDts = sample.dts - this._dtsBase;
        let dts = originalDts;
        let needFillSilentFrames = false;
        let silentFrames = null;
        let sampleDuration = 0;
        if (originalDts < -1e-3) {
          continue;
        }
        if (this._audioMeta.codec !== "mp3") {
          let curRefDts = originalDts;
          const maxAudioFramesDrift = 3;
          if (this._audioNextDts) {
            curRefDts = this._audioNextDts;
          }
          dtsCorrection = originalDts - curRefDts;
          if (dtsCorrection <= -maxAudioFramesDrift * refSampleDuration) {
            logger_default.w(this.TAG, `Dropping 1 audio frame (originalDts: ${originalDts} ms ,curRefDts: ${curRefDts} ms)  due to dtsCorrection: ${dtsCorrection} ms overlap.`);
            continue;
          } else if (dtsCorrection >= maxAudioFramesDrift * refSampleDuration && this._fillAudioTimestampGap && !browser_default.safari) {
            needFillSilentFrames = true;
            let frameCount = Math.floor(dtsCorrection / refSampleDuration);
            logger_default.w(this.TAG, `Large audio timestamp gap detected, may cause AV sync to drift. Silent frames will be generated to avoid unsync.
originalDts: ${originalDts} ms, curRefDts: ${curRefDts} ms, dtsCorrection: ${Math.round(dtsCorrection)} ms, generate: ${frameCount} frames`);
            dts = Math.floor(curRefDts);
            sampleDuration = Math.floor(curRefDts + refSampleDuration) - dts;
            let silentUnit = aac_silent_default.getSilentFrame(this._audioMeta.originalCodec, this._audioMeta.channelCount);
            if (silentUnit == null) {
              logger_default.w(this.TAG, `Unable to generate silent frame for ${this._audioMeta.originalCodec} with ${this._audioMeta.channelCount} channels, repeat last frame`);
              silentUnit = unit;
            }
            silentFrames = [];
            for (let j = 0; j < frameCount; j++) {
              curRefDts = curRefDts + refSampleDuration;
              let intDts = Math.floor(curRefDts);
              let intDuration = Math.floor(curRefDts + refSampleDuration) - intDts;
              let frame = {
                dts: intDts,
                pts: intDts,
                cts: 0,
                unit: silentUnit,
                size: silentUnit.byteLength,
                duration: intDuration,
                // wait for next sample
                originalDts,
                flags: {
                  isLeading: 0,
                  dependsOn: 1,
                  isDependedOn: 0,
                  hasRedundancy: 0
                }
              };
              silentFrames.push(frame);
              mdatBytes += frame.size;
              ;
            }
            this._audioNextDts = curRefDts + refSampleDuration;
          } else {
            dts = Math.floor(curRefDts);
            sampleDuration = Math.floor(curRefDts + refSampleDuration) - dts;
            this._audioNextDts = curRefDts + refSampleDuration;
          }
        } else {
          dts = originalDts - dtsCorrection;
          if (i !== samples.length - 1) {
            let nextDts = samples[i + 1].dts - this._dtsBase - dtsCorrection;
            sampleDuration = nextDts - dts;
            // LOCAL PATCH: 源时间戳回跳时 nextDts < dts，这里会算出负时长。MP4Box 把它写进
            // trun 的 uint32 sample_duration 后会变成 2^32-|d|，再被 muxer 的
            // fixFragmentTimestamps 累加进之后每一个 tfdt，整条时间轴报废。
            // 回跳处补一个常规帧时长即可，后面的样本会由 dtsCorrection 接上。
            if (!(sampleDuration >= 0)) sampleDuration = Math.floor(refSampleDuration);
          } else {
            if (lastSample != null) {
              let nextDts = lastSample.dts - this._dtsBase - dtsCorrection;
              sampleDuration = nextDts - dts;
              if (!(sampleDuration >= 0)) sampleDuration = Math.floor(refSampleDuration);
            } else if (mp4Samples.length >= 1) {
              sampleDuration = mp4Samples[mp4Samples.length - 1].duration;
            } else {
              sampleDuration = Math.floor(refSampleDuration);
            }
          }
          this._audioNextDts = dts + sampleDuration;
        }
        if (firstDts === -1) {
          firstDts = dts;
        }
        mp4Samples.push({
          dts,
          pts: dts,
          cts: 0,
          unit: sample.unit,
          size: sample.unit.byteLength,
          duration: sampleDuration,
          originalDts,
          flags: {
            isLeading: 0,
            dependsOn: 1,
            isDependedOn: 0,
            hasRedundancy: 0
          }
        });
        if (needFillSilentFrames) {
          mp4Samples.push.apply(mp4Samples, silentFrames);
        }
      }
      if (mp4Samples.length === 0) {
        track.samples = [];
        track.length = 0;
        return;
      }
      if (mpegRawTrack) {
        mdatbox = new Uint8Array(mdatBytes);
      } else {
        mdatbox = new Uint8Array(mdatBytes);
        mdatbox[0] = mdatBytes >>> 24 & 255;
        mdatbox[1] = mdatBytes >>> 16 & 255;
        mdatbox[2] = mdatBytes >>> 8 & 255;
        mdatbox[3] = mdatBytes & 255;
        mdatbox.set(mp4_generator_default.types.mdat, 4);
      }
      for (let i = 0; i < mp4Samples.length; i++) {
        let unit = mp4Samples[i].unit;
        mdatbox.set(unit, offset);
        offset += unit.byteLength;
      }
      let latest = mp4Samples[mp4Samples.length - 1];
      lastDts = latest.dts + latest.duration;
      let info = new MediaSegmentInfo();
      info.beginDts = firstDts;
      info.endDts = lastDts;
      info.beginPts = firstDts;
      info.endPts = lastDts;
      info.originalBeginDts = mp4Samples[0].originalDts;
      info.originalEndDts = latest.originalDts + latest.duration;
      info.firstSample = new SampleInfo(
        mp4Samples[0].dts,
        mp4Samples[0].pts,
        mp4Samples[0].duration,
        mp4Samples[0].originalDts,
        false
      );
      info.lastSample = new SampleInfo(
        latest.dts,
        latest.pts,
        latest.duration,
        latest.originalDts,
        false
      );
      if (!this._isLive) {
        this._audioSegmentInfoList.append(info);
      }
      track.samples = mp4Samples;
      track.sequenceNumber++;
      let moofbox = null;
      if (mpegRawTrack) {
        moofbox = new Uint8Array();
      } else {
        moofbox = mp4_generator_default.moof(track, firstDts);
      }
      track.samples = [];
      track.length = 0;
      let segment = {
        type: "audio",
        data: this._mergeBoxes(moofbox, mdatbox).buffer,
        sampleCount: mp4Samples.length,
        info
      };
      if (mpegRawTrack && firstSegmentAfterSeek) {
        segment.timestampOffset = firstDts;
      }
      this._onMediaSegment("audio", segment);
    }
    _remuxVideo(videoTrack, force) {
      if (this._videoMeta == null) {
        return;
      }
      let track = videoTrack;
      let samples = track.samples;
      let dtsCorrection = void 0;
      let firstDts = -1, lastDts = -1;
      let firstPts = -1, lastPts = -1;
      if (!samples || samples.length === 0) {
        return;
      }
      if (samples.length === 1 && !force) {
        return;
      }
      let offset = 8;
      let mdatbox = null;
      let mdatBytes = 8 + videoTrack.length;
      let lastSample = null;
      if (samples.length > 1) {
        lastSample = samples.pop();
        mdatBytes -= lastSample.length;
      }
      if (this._videoStashedLastSample != null) {
        let sample = this._videoStashedLastSample;
        this._videoStashedLastSample = null;
        samples.unshift(sample);
        mdatBytes += sample.length;
      }
      if (lastSample != null) {
        this._videoStashedLastSample = lastSample;
      }
      let firstSampleOriginalDts = samples[0].dts - this._dtsBase;
      if (this._videoNextDts) {
        dtsCorrection = firstSampleOriginalDts - this._videoNextDts;
      } else {
        if (this._videoSegmentInfoList.isEmpty()) {
          dtsCorrection = 0;
        } else {
          let lastSample2 = this._videoSegmentInfoList.getLastSampleBefore(firstSampleOriginalDts);
          if (lastSample2 != null) {
            let distance = firstSampleOriginalDts - (lastSample2.originalDts + lastSample2.duration);
            if (distance <= 3) {
              distance = 0;
            }
            let expectedDts = lastSample2.dts + lastSample2.duration + distance;
            dtsCorrection = firstSampleOriginalDts - expectedDts;
          } else {
            dtsCorrection = 0;
          }
        }
      }
      let info = new MediaSegmentInfo();
      let mp4Samples = [];
      for (let i = 0; i < samples.length; i++) {
        let sample = samples[i];
        let originalDts = sample.dts - this._dtsBase;
        let isKeyframe = sample.isKeyframe;
        let dts = originalDts - dtsCorrection;
        let cts = sample.cts;
        let pts = dts + cts;
        if (firstDts === -1) {
          firstDts = dts;
          firstPts = pts;
        }
        let sampleDuration = 0;
        if (i !== samples.length - 1) {
          let nextDts = samples[i + 1].dts - this._dtsBase - dtsCorrection;
          sampleDuration = nextDts - dts;
          // LOCAL PATCH: 同音频分支 —— 源时间戳回跳会产生负时长，见上面说明。
          if (!(sampleDuration >= 0)) sampleDuration = Math.floor(this._videoMeta.refSampleDuration);
        } else {
          if (lastSample != null) {
            let nextDts = lastSample.dts - this._dtsBase - dtsCorrection;
            sampleDuration = nextDts - dts;
            if (!(sampleDuration >= 0)) sampleDuration = Math.floor(this._videoMeta.refSampleDuration);
          } else if (mp4Samples.length >= 1) {
            sampleDuration = mp4Samples[mp4Samples.length - 1].duration;
          } else {
            sampleDuration = Math.floor(this._videoMeta.refSampleDuration);
          }
        }
        if (isKeyframe) {
          let syncPoint = new SampleInfo(dts, pts, sampleDuration, sample.dts, true);
          syncPoint.fileposition = sample.fileposition;
          info.appendSyncPoint(syncPoint);
        }
        mp4Samples.push({
          dts,
          pts,
          cts,
          units: sample.units,
          size: sample.length,
          isKeyframe,
          duration: sampleDuration,
          originalDts,
          flags: {
            isLeading: 0,
            dependsOn: isKeyframe ? 2 : 1,
            isDependedOn: isKeyframe ? 1 : 0,
            hasRedundancy: 0,
            isNonSync: isKeyframe ? 0 : 1
          }
        });
      }
      mdatbox = new Uint8Array(mdatBytes);
      mdatbox[0] = mdatBytes >>> 24 & 255;
      mdatbox[1] = mdatBytes >>> 16 & 255;
      mdatbox[2] = mdatBytes >>> 8 & 255;
      mdatbox[3] = mdatBytes & 255;
      mdatbox.set(mp4_generator_default.types.mdat, 4);
      for (let i = 0; i < mp4Samples.length; i++) {
        let units = mp4Samples[i].units;
        while (units.length) {
          let unit = units.shift();
          let data = unit.data;
          mdatbox.set(data, offset);
          offset += data.byteLength;
        }
      }
      let latest = mp4Samples[mp4Samples.length - 1];
      lastDts = latest.dts + latest.duration;
      lastPts = latest.pts + latest.duration;
      this._videoNextDts = lastDts;
      info.beginDts = firstDts;
      info.endDts = lastDts;
      info.beginPts = firstPts;
      info.endPts = lastPts;
      info.originalBeginDts = mp4Samples[0].originalDts;
      info.originalEndDts = latest.originalDts + latest.duration;
      info.firstSample = new SampleInfo(
        mp4Samples[0].dts,
        mp4Samples[0].pts,
        mp4Samples[0].duration,
        mp4Samples[0].originalDts,
        mp4Samples[0].isKeyframe
      );
      info.lastSample = new SampleInfo(
        latest.dts,
        latest.pts,
        latest.duration,
        latest.originalDts,
        latest.isKeyframe
      );
      if (!this._isLive) {
        this._videoSegmentInfoList.append(info);
      }
      track.samples = mp4Samples;
      track.sequenceNumber++;
      if (this._forceFirstIDR) {
        let flags = mp4Samples[0].flags;
        flags.dependsOn = 2;
        flags.isNonSync = 0;
      }
      let moofbox = mp4_generator_default.moof(track, firstDts);
      track.samples = [];
      track.length = 0;
      this._onMediaSegment("video", {
        type: "video",
        data: this._mergeBoxes(moofbox, mdatbox).buffer,
        sampleCount: mp4Samples.length,
        info
      });
    }
    _mergeBoxes(moof, mdat) {
      let result = new Uint8Array(moof.byteLength + mdat.byteLength);
      result.set(moof, 0);
      result.set(mdat, moof.byteLength);
      return result;
    }
  };
  var mp4_remuxer_default = MP4Remuxer;

  // node_modules/mpegts.js/src/demux/demux-errors.js
  var DemuxErrors = {
    OK: "OK",
    FORMAT_ERROR: "FormatError",
    FORMAT_UNSUPPORTED: "FormatUnsupported",
    CODEC_UNSUPPORTED: "CodecUnsupported"
  };
  var demux_errors_default = DemuxErrors;

  // mcts-entry.js
  var mcts_entry_default = { TSDemuxer: ts_demuxer_default, MP4Remuxer: mp4_remuxer_default, MediaInfo: media_info_default, DemuxErrors: demux_errors_default };
  return __toCommonJS(mcts_entry_exports);
})();

;if (typeof module !== 'undefined' && module.exports) { module.exports = MCTS; if (typeof globalThis !== 'undefined') { try { globalThis.MCTS = MCTS; } catch (e) {} } }
