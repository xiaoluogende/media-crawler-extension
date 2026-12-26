// 分片缓存（断点续传）的存储层 —— OPFS。
//
// 为什么需要它：1 小时 HLS 有几千个分片，第 N 片失败之后重下要把前面几千片
// 全部重拉一遍。hls.js 负责「键怎么算、命中怎么校验」（见 content/hls.js 的
// loadSegment / cacheHitOk），这里只负责「把字节存进去 / 取出来 / 别把磁盘撑爆」。
//
// 目录布局：
//   OPFS 根
//   └─ mc-seg/                      缓存根
//      └─ <scopeHash>/              一个 scope 一个目录（scope = 角色 + 清单路径）
//         ├─ _meta.json             { v, scope, createdAt, updatedAt, bytes, count }
//         ├─ g0                     分片（文件名 = hls.js 算出的键）
//         └─ ...
//
// 单个分片文件的格式（自己带头，读取时不依赖文件名推断长度）：
//   [4 字节大端 metaLen][metaLen 字节 UTF-8 JSON][payload 原始字节]
// meta = { v:1, p:路径, r:字节范围, n:payload 长度 }
// 读取时校验「文件总长 == 4 + metaLen + meta.n」—— 写了一半的文件（进程被回收、
// 取消时截断）会被判为 miss 并删掉，绝不把半截数据喂给转封装器。
//
// 为什么 scope 要 hash：scope 里是 URL 路径，含 / ? # 等字符，不能直接当目录名。
// 用确定性 hash（同一 scope 每次算出同一个目录），不做随机映射。
//
// 清理策略（OPFS 是浏览器配置目录里的空间，不清会一直涨）：
//   - 任务成功 → hls.js 调 store.clear() 立刻删掉这个 scope
//   - 失败 / 取消 → 故意留着，等下次续传
//   - TTL：updatedAt 超过 7 天的 scope 一律删（续传窗口没那么长）
//   - 总量上限：所有 scope 的 bytes 之和超过 4GB → 从最久没更新的开始删
//
// 降级原则：这里的任何失败都不能让下载失败。读不到 → 当 miss；写不进去 →
// 返回 false 并节流 warn；OPFS 整体不可用 → open() resolve null（等于没有缓存）。
// 唯一的例外是配额写满（QuotaExceededError）→ 停用缓存并 warn，避免每片都撞一次。
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.McSegCache = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ROOT_DIR = 'mc-seg';
  var META_FILE = '_meta.json';
  var FORMAT_V = 1;
  var TTL_MS = 7 * 24 * 3600 * 1000;      // 7 天
  var MAX_TOTAL_BYTES = 4 * 1024 * 1024 * 1024;   // 4GB
  var WARN_INTERVAL_MS = 60000;

  // 确定性 hash（FNV-1a 32bit ×2 + 长度），够当目录名用。
  // 同一 scope 必须永远算出同一个名字，否则续传找不到上次的目录。
  function hashScope(scope) {
    var s = String(scope || '');
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 ^= c; h1 = (h1 * 16777619) >>> 0;
      h2 ^= (c + i); h2 = (h2 * 16777619) >>> 0;
    }
    function hex(n) { return ('00000000' + (n >>> 0).toString(16)).slice(-8); }
    return hex(h1) + hex(h2) + '-' + s.length;
  }

  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    // 兜底：手写 UTF-8（Node 老版本 / 无 TextEncoder 的环境）
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)); }
      else { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
    }
    return new Uint8Array(out);
  }

  function utf8Decode(u8) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(u8);
    var s = '';
    for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return s;
  }

  // 打包一个分片文件：[u32 metaLen][meta JSON][payload]
  function packEntry(meta, buf) {
    var metaBytes = utf8Encode(JSON.stringify(meta));
    var payload = new Uint8Array(buf);
    var out = new Uint8Array(4 + metaBytes.length + payload.length);
    out[0] = (metaBytes.length >>> 24) & 0xff;
    out[1] = (metaBytes.length >>> 16) & 0xff;
    out[2] = (metaBytes.length >>> 8) & 0xff;
    out[3] = metaBytes.length & 0xff;
    out.set(metaBytes, 4);
    out.set(payload, 4 + metaBytes.length);
    return out;
  }

  // 解包 + 校验。返回 { meta, buf } 或 null（格式不对 / 截断 / meta.n 与实际不符）。
  function unpackEntry(input) {
    try {
      if (!input) return null;
      // 统一成 ArrayBuffer（真 OPFS 给的是 ArrayBuffer；测试里的假实现可能给 Uint8Array）
      var ab = (input instanceof ArrayBuffer) ? input
        : (input.buffer ? input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) : null);
      if (!ab || ab.byteLength < 4) return null;
      var u8 = new Uint8Array(ab);
      var metaLen = ((u8[0] << 24) | (u8[1] << 16) | (u8[2] << 8) | u8[3]) >>> 0;
      if (!metaLen || 4 + metaLen > u8.length) return null;
      var meta = JSON.parse(utf8Decode(u8.subarray(4, 4 + metaLen)));
      if (!meta || meta.v !== FORMAT_V) return null;
      if (typeof meta.n !== 'number' || meta.n <= 0) return null;
      // 关键校验：声明的 payload 长度必须等于文件里实际剩下的字节数
      if (u8.length - 4 - metaLen !== meta.n) return null;
      var payload = ab.slice(4 + metaLen);
      return { meta: meta, buf: payload };
    } catch (e) { return null; }
  }

  // 存一个 scope 的元信息（JSON 很小，直接整块重写）
  function writeScopeMeta(dirHandle, meta) {
    return dirHandle.getFileHandle(META_FILE, { create: true }).then(function (fh) {
      return fh.createWritable();
    }).then(function (w) {
      return w.write(utf8Encode(JSON.stringify(meta))).then(function () { return w.close(); });
    });
  }

  function readScopeMeta(dirHandle) {
    return dirHandle.getFileHandle(META_FILE).then(function (fh) {
      return fh.getFile();
    }).then(function (file) {
      return file.arrayBuffer();
    }).then(function (ab) {
      var meta = JSON.parse(utf8Decode(new Uint8Array(ab)));
      return (meta && typeof meta === 'object') ? meta : null;
    }).catch(function () { return null; });
  }

  function isQuotaError(e) {
    var name = String((e && e.name) || '');
    var msg = String((e && e.message) || '');
    return /QuotaExceeded/i.test(name) || /quota/i.test(msg);
  }

  function isNotFound(e) {
    return /NotFound/i.test(String((e && e.name) || ''));
  }

  // ---------------------------------------------------------------
  // 工厂：create({ getRoot }) -> { open(scope), sweep() }
  // getRoot 可注入（测试用假的 OPFS 根），默认用 navigator.storage.getDirectory()
  // ---------------------------------------------------------------
  function create(opts) {
    opts = opts || {};
    var now = opts.now || function () { return Date.now(); };
    var warnAt = 0;
    var quotaDisabled = false;   // 配额写满后整体停用，别让每片都撞一次

    function warn(msg) {
      var t = now();
      if (t - warnAt < WARN_INTERVAL_MS) return;
      warnAt = t;
      try { console.warn('[media-crawler] 分片缓存：' + msg); } catch (e) {}
    }

    function getRoot() {
      if (opts.getRoot) return Promise.resolve(opts.getRoot());
      if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.getDirectory) {
        return Promise.reject(new Error('OPFS 不可用'));
      }
      return navigator.storage.getDirectory();
    }

    function rootDir() {
      return getRoot().then(function (root) {
        return root.getDirectoryHandle(ROOT_DIR, { create: true });
      });
    }

    function listScopeDirs(dir) {
      // OPFS 的 keys() 是异步迭代器；老环境没有就返回空（等于不做清理，不影响读写）
      if (!dir || typeof dir.keys !== 'function') return Promise.resolve([]);
      var names = [];
      var it = dir.keys();
      function step() {
        return Promise.resolve(it.next()).then(function (r) {
          if (r.done) return names;
          names.push(r.value);
          return step();
        });
      }
      return step().catch(function () { return names; });
    }

    // 清过期 + 控总量。返回 { removed, kept }。
    // 顺序：先按 TTL 删，再按 updatedAt 从旧到新删到总量达标。
    function sweep() {
      return rootDir().then(function (dir) {
        return listScopeDirs(dir).then(function (names) {
          var metas = [];
          var chain = Promise.resolve();
          names.forEach(function (name) {
            if (name === META_FILE) return;
            chain = chain.then(function () {
              return dir.getDirectoryHandle(name).then(function (d) {
                return readScopeMeta(d).then(function (m) {
                  if (m) metas.push({ name: name, meta: m });
                });
              }).catch(function () {});
            });
          });
          return chain.then(function () {
            var t = now();
            var doomed = {};
            var total = 0;
            metas.forEach(function (m) {
              var upd = (m.meta && typeof m.meta.updatedAt === 'number') ? m.meta.updatedAt : 0;
              var bytes = (m.meta && typeof m.meta.bytes === 'number') ? m.meta.bytes : 0;
              if (!upd || t - upd > TTL_MS) { doomed[m.name] = 1; return; }
              total += bytes;
            });
            // 超总量：按 updatedAt 升序（最久没更新的先删）逐个砍到达标
            if (total > MAX_TOTAL_BYTES) {
              var alive = metas.filter(function (m) { return !doomed[m.name]; })
                .sort(function (a, b) {
                  return ((a.meta.updatedAt || 0) - (b.meta.updatedAt || 0));
                });
              for (var i = 0; i < alive.length && total > MAX_TOTAL_BYTES; i++) {
                doomed[alive[i].name] = 1;
                total -= (alive[i].meta.bytes || 0);
              }
            }
            var removed = 0;
            var delChain = Promise.resolve();
            Object.keys(doomed).forEach(function (name) {
              delChain = delChain.then(function () {
                return dir.removeEntry(name, { recursive: true }).then(function () {
                  removed++;
                }).catch(function () {});
              });
            });
            return delChain.then(function () {
              return { removed: removed, kept: metas.length - removed };
            });
          });
        });
      }).catch(function () { return { removed: 0, kept: 0 }; });
    }

    // 打开（或创建）一个 scope 的 store。resolve null = 没有缓存（调用方降级）。
    function open(scope) {
      if (quotaDisabled) return Promise.resolve(null);
      var dirName = hashScope(scope);
      var dirHandle = null;
      var meta = null;
      return rootDir().then(function (root) {
        return root.getDirectoryHandle(dirName, { create: true });
      }).then(function (d) {
        dirHandle = d;
        return readScopeMeta(d);
      }).then(function (m) {
        var t = now();
        if (m && m.scope === scope && m.v === FORMAT_V) {
          meta = m;
          meta.updatedAt = t;
        } else {
          // scope 对不上（hash 撞了 / 目录是旧格式残留）→ 当空目录用，覆盖写 meta
          meta = { v: FORMAT_V, scope: scope, createdAt: t, updatedAt: t, bytes: 0, count: 0 };
        }
        return writeScopeMeta(dirHandle, meta);
      }).then(function () {
        return makeStore(dirHandle, meta);
      }).catch(function (e) {
        warn('无法打开缓存目录（本次不续传）：' + ((e && e.message) || e));
        return null;
      });
    }

    function makeStore(dirHandle, meta) {
      var writeChain = Promise.resolve();   // 串行写，避免并发写同一个 _meta.json
      function saveMeta() {
        meta.updatedAt = now();
        writeChain = writeChain.then(function () {
          return writeScopeMeta(dirHandle, meta);
        }).catch(function () {});
        return writeChain;
      }

      return {
        scope: meta.scope,
        get: function (key) {
          if (quotaDisabled) return Promise.resolve(null);
          return dirHandle.getFileHandle(String(key)).then(function (fh) {
            return fh.getFile();
          }).then(function (file) {
            return file.arrayBuffer();
          }).then(function (ab) {
            var entry = unpackEntry(ab);
            if (!entry) {
              // 半截文件 / 格式不对 → 删掉，当 miss（下次重下会重写）
              try {
                var p = dirHandle.removeEntry(String(key));
                if (p && p.catch) p.catch(function () {});
              } catch (e) {}
              return null;
            }
            return entry;
          }).catch(function (e) {
            if (!isNotFound(e)) warn('读取缓存失败（当作未命中）：' + ((e && e.message) || e));
            return null;
          });
        },
        put: function (key, entryMeta, buf) {
          if (quotaDisabled) return Promise.resolve(false);
          if (!buf || !buf.byteLength) return Promise.resolve(false);
          var bytes;
          try { bytes = packEntry(entryMeta, buf); }
          catch (e) { return Promise.resolve(false); }
          return dirHandle.getFileHandle(String(key), { create: true }).then(function (fh) {
            return fh.createWritable();
          }).then(function (w) {
            return w.write(bytes).then(function () { return w.close(); });
          }).then(function () {
            meta.bytes += bytes.length;
            meta.count++;
            return saveMeta().then(function () { return true; });
          }).catch(function (e) {
            if (isQuotaError(e)) {
              quotaDisabled = true;
              warn('磁盘配额已满，分片缓存已停用（本次下载照常进行）：' + ((e && e.message) || e));
            } else {
              warn('写入缓存失败（不影响下载）：' + ((e && e.message) || e));
            }
            return false;
          });
        },
        // 任务成功后清掉这个 scope（失败 / 取消时调用方不会调它）
        clear: function () {
          return rootDir().then(function (root) {
            return root.removeEntry(hashScope(meta.scope), { recursive: true });
          }).catch(function () { return null; });
        }
      };
    }

    return {
      open: open,
      sweep: sweep,
      // 诊断 / 测试用
      _internals: {
        hashScope: hashScope,
        packEntry: packEntry,
        unpackEntry: unpackEntry,
        rootDir: rootDir,
        listScopeDirs: listScopeDirs,
        isQuotaError: isQuotaError,
        isNotFound: isNotFound
      }
    };
  }

  return {
    create: create,
    hashScope: hashScope,
    packEntry: packEntry,
    unpackEntry: unpackEntry,
    TTL_MS: TTL_MS,
    MAX_TOTAL_BYTES: MAX_TOTAL_BYTES,
    ROOT_DIR: ROOT_DIR,
    META_FILE: META_FILE
  };
});
