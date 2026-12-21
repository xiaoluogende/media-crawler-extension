// Minimal store-only ZIP writer.
//
// A 抖音 note can hold 20+ images, and Chrome throttles a burst of automatic
// downloads — saving them one by one both spams the download shelf and trips
// that throttle. One archive avoids it.
//
// Compression method 0 (store): every byte that lands here is already a
// compressed WebP/JPEG/AVIF, so deflating again costs CPU and saves nothing.
//
// UMD so it loads both as a content-script vendored lib and under Node tests.
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ZipWriter = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function utf8(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      else out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
    }
    return new Uint8Array(out);
  }

  function toBytes(buf) {
    if (buf instanceof Uint8Array) return buf;
    if (buf instanceof ArrayBuffer) return new Uint8Array(buf);
    if (ArrayBuffer.isView(buf)) return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    throw new Error('zip: file body must be an ArrayBuffer or typed array');
  }

  // Sequential little-endian writer over a preallocated buffer.
  function Writer(size) {
    this.buf = new Uint8Array(size);
    this.len = 0;
  }
  Writer.prototype.u16 = function (v) {
    this.buf[this.len++] = v & 0xFF;
    this.buf[this.len++] = (v >>> 8) & 0xFF;
  };
  Writer.prototype.u32 = function (v) {
    this.buf[this.len++] = v & 0xFF;
    this.buf[this.len++] = (v >>> 8) & 0xFF;
    this.buf[this.len++] = (v >>> 16) & 0xFF;
    this.buf[this.len++] = (v >>> 24) & 0xFF;
  };
  Writer.prototype.bytes = function (b) {
    this.buf.set(b, this.len);
    this.len += b.length;
  };

  // ZIP stores modification time in the MS-DOS packed format.
  function dosTime(d) {
    return ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF;
  }
  function dosDate(d) {
    return ((((d.getFullYear() - 1980) & 0x7F) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
  }

  var LOCAL_HEADER = 30;
  var CENTRAL_HEADER = 46;
  var EOCD = 22;
  var FLAG_UTF8 = 0x0800; // bit 11: file names are UTF-8
  var METHOD_STORE = 0;

  // files: [{ name: string, buffer: ArrayBuffer|Uint8Array }] -> ArrayBuffer
  function create(files, when) {
    if (!files || !files.length) throw new Error('zip: 没有要打包的文件');

    var now = when instanceof Date ? when : new Date();
    var time = dosTime(now);
    var date = dosDate(now);

    var entries = files.map(function (f, i) {
      var name = utf8(f.name || ('file-' + i));
      var data = toBytes(f.buffer);
      return { name: name, data: data, crc: crc32(data) };
    });

    var total = EOCD;
    entries.forEach(function (e) {
      total += LOCAL_HEADER + e.name.length + e.data.length;
      total += CENTRAL_HEADER + e.name.length;
    });

    var w = new Writer(total);
    var offsets = [];

    entries.forEach(function (e) {
      offsets.push(w.len);
      w.u32(0x04034b50);          // local file header signature
      w.u16(20);                  // version needed to extract (2.0)
      w.u16(FLAG_UTF8);
      w.u16(METHOD_STORE);
      w.u16(time);
      w.u16(date);
      w.u32(e.crc);
      w.u32(e.data.length);       // compressed size == uncompressed (stored)
      w.u32(e.data.length);
      w.u16(e.name.length);
      w.u16(0);                   // extra field length
      w.bytes(e.name);
      w.bytes(e.data);
    });

    var centralStart = w.len;
    entries.forEach(function (e, i) {
      w.u32(0x02014b50);          // central directory header signature
      w.u16(20);                  // version made by
      w.u16(20);                  // version needed to extract
      w.u16(FLAG_UTF8);
      w.u16(METHOD_STORE);
      w.u16(time);
      w.u16(date);
      w.u32(e.crc);
      w.u32(e.data.length);
      w.u32(e.data.length);
      w.u16(e.name.length);
      w.u16(0);                   // extra field length
      w.u16(0);                   // file comment length
      w.u16(0);                   // disk number start
      w.u16(0);                   // internal attributes
      w.u32(0);                   // external attributes
      w.u32(offsets[i]);          // relative offset of local header
      w.bytes(e.name);
    });

    // Measure the central directory BEFORE emitting the EOCD — reading w.len
    // after the EOCD header would count the EOCD's own 12 bytes as directory.
    var centralSize = w.len - centralStart;

    w.u32(0x06054b50);            // end of central directory signature
    w.u16(0);                     // this disk number
    w.u16(0);                     // disk with central directory
    w.u16(entries.length);
    w.u16(entries.length);
    w.u32(centralSize);
    w.u32(centralStart);
    w.u16(0);                     // .zip file comment length

    return w.buf.buffer;
  }

  return { create: create, crc32: crc32 };
});
