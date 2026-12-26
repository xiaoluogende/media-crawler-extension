// 分片落盘续传（v2.17.0）。
//
// 背景（改进方向.md P1）：1 小时 HLS 有几千个分片，第 N 片失败之后重下要把前面
// 几千片全部重拉一遍 —— 失败一次的代价是几十分钟。
//
// 本文件守六件事：
//   1. 不给缓存时，行为与旧版完全一致（不能因为加了缓存把现有路径搞坏）。
//   2. 第二次跑同一个清单：命中的分片**一个网络请求都不发**。
//   3. 断点续传：第一次中途失败 → 第二次只补缺的那几片。
//   4. 认不准就不复用：路径 / 字节范围 / 长度任一对不上 → 当 miss 重下。
//   5. 成功才清缓存；失败 / 取消**保留**缓存（否则续传无从谈起）。
//   6. 缓存写失败 / 读失败 / 存储整体不可用 → 一律降级成无缓存，下载照常完成。
//
// Run: node test/hls-resume.test.js
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');

global.self = global;
global.window = global;
global.MP4Box = require('../vendor/mp4box.min.js');
global.MCTS = require('../vendor/mcts.js');
global.MediaMuxer = require('../content/muxer.js');
var Hls = require('../content/hls.js');
var SegCache = require('../shared/seg-cache.js');

var A = fs.readFileSync(path.join(__dirname, 'fixtures/hls/seg-a.ts'));
var B = fs.readFileSync(path.join(__dirname, 'fixtures/hls/seg-b.ts'));
function ab(b) { return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
var AAB = ab(A), BAB = ab(B);

function playlist(n) {
  var s = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:0\n';
  for (var i = 0; i < n; i++) s += '#EXTINF:1.0,\nseg' + i + '.ts\n';
  return s + '#EXT-X-ENDLIST\n';
}

// ---- 内存版 store：模拟 shared/seg-cache.js 的 store 接口 ----
// 故意把「存储层」和「键/校验逻辑」分开测：这里只验证 hls.js 用得对，
// 存储层自己的行为（截断拒收 / TTL / 总量）在下面的 storage 小节里用假 OPFS 测。
function memStore() {
  var map = {};
  var st = {
    map: map,
    cleared: 0,
    putKeys: [],          // 记录写过的键（成功后会 clear，跑完再数 map 就没了）
    lastCleared: null,    // clear 时把当时的条目留一份，便于测试里「还原上次留下的缓存」
    get: function (key) {
      return Promise.resolve(Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null);
    },
    put: function (key, meta, buf) {
      map[key] = { meta: meta, buf: buf };
      st.putKeys.push(key);
      return Promise.resolve(true);
    },
    // 原地清空（不能重新赋值 —— 调用方拿的是同一个 map 引用）
    clear: function () {
      var snap = {};
      Object.keys(map).forEach(function (k) { snap[k] = map[k]; delete map[k]; });
      st.lastCleared = snap;
      st.cleared++;
      return Promise.resolve();
    }
  };
  return st;
}

function factoryOf(store) {
  return { open: function () { return Promise.resolve(store); } };
}

// 记录每个分片 URL 被请求了几次
function makeFetcher(failFn) {
  var hits = {};
  return {
    hits: hits,
    total: function () {
      var n = 0;
      for (var k in hits) if (Object.prototype.hasOwnProperty.call(hits, k)) n += hits[k];
      return n;
    },
    fetchBuffer: function (u) {
      hits[u] = (hits[u] || 0) + 1;
      var m = /seg(\d+)\.ts/.exec(u);
      var i = m ? parseInt(m[1], 10) : 0;
      if (failFn && failFn(i)) return Promise.reject(new Error('HTTP 500'));
      return Promise.resolve(i % 2 ? BAB : AAB);
    }
  };
}

var realLog = console.log, realWarn = console.warn;
function quiet(fn) {
  console.log = function () {}; console.warn = function () {};
  return Promise.resolve().then(fn).then(function (v) {
    console.log = realLog; console.warn = realWarn; return v;
  }, function (e) {
    console.log = realLog; console.warn = realWarn; throw e;
  });
}

(async function () {
  // ---------- 1. 不给缓存：行为与旧版一致 ----------
  var f1 = makeFetcher();
  var out1 = await quiet(function () {
    return Hls.processPlaylist('https://x/p.m3u8', {
      fetchText: function () { return Promise.resolve(playlist(10)); },
      fetchBuffer: f1.fetchBuffer
    }, function () {});
  });
  assert.ok(out1.buffer && out1.buffer.byteLength > 20 * 1024, '无缓存时应正常产出视频');
  assert.strictEqual(out1.resumed, 0, '无缓存时 resumed 应为 0');
  assert.strictEqual(f1.total(), 10, '无缓存时每个分片各请求一次');

  // ---------- 2. 第二次跑：命中的分片零网络请求 ----------
  var store = memStore();
  var f2 = makeFetcher();
  var deps2 = {
    fetchText: function () { return Promise.resolve(playlist(10)); },
    fetchBuffer: f2.fetchBuffer,
    segmentCache: factoryOf(store)
  };
  var first = await quiet(function () {
    return Hls.processPlaylist('https://x/p.m3u8', deps2, function () {});
  });
  assert.strictEqual(f2.total(), 10, '第一次：10 片全部走网络');
  assert.strictEqual(store.putKeys.length, 10, '第一次：10 片都应写进缓存');
  assert.strictEqual(first.resumed, 0, '第一次没有可续传的');

  // 成功后会清缓存 —— 用 clear 时留下的快照还原「上次留下的缓存」，验证成功清空
  var snapshot = store.lastCleared;
  assert.strictEqual(Object.keys(store.map).length, 0, '成功后应清空缓存（不留垃圾）');
  assert.strictEqual(store.cleared, 1, '成功后应恰好调用一次 clear');
  assert.strictEqual(Object.keys(snapshot).length, 10, '被清掉的应是那 10 片');

  // 把缓存灌回去，模拟「上次失败留下的缓存」，再跑一次
  var store2 = memStore();
  Object.keys(snapshot).forEach(function (k) { store2.map[k] = snapshot[k]; });
  var f3 = makeFetcher();
  var out3 = await quiet(function () {
    return Hls.processPlaylist('https://x/p.m3u8', {
      fetchText: function () { return Promise.resolve(playlist(10)); },
      fetchBuffer: f3.fetchBuffer,
      segmentCache: factoryOf(store2)
    }, function () {});
  });
  assert.strictEqual(f3.total(), 0, '全部命中时**一个网络请求都不该发**（实际发了 ' + f3.total() + ' 个）');
  assert.strictEqual(out3.resumed, 10, '应报告续传了 10 片');
  assert.ok(out3.resumedBytes > 0, '应报告续传字节数');
  assert.strictEqual(out3.buffer.byteLength, first.buffer.byteLength,
    '续传产出的文件必须与全新下载逐字节等长（不能因为走缓存少一段）');

  // ---------- 3. 断点续传：第一次中途失败 → 第二次只补缺片 ----------
  var store3 = memStore();
  var f4 = makeFetcher(function (i) { return i >= 6; });   // 第 6 片起全挂
  var failedErr = null;
  try {
    await quiet(function () {
      return Hls.processPlaylist('https://x/p.m3u8', {
        fetchText: function () { return Promise.resolve(playlist(10)); },
        fetchBuffer: f4.fetchBuffer,
        segmentCache: factoryOf(store3)
      }, function () {});
    });
  } catch (e) { failedErr = e; }
  assert.ok(failedErr, '缺片超过 30% 应判失败');
  assert.ok(/缺片太多/.test(failedErr.message), '失败原因应是缺片太多（实际：' + failedErr.message + '）');
  assert.strictEqual(Object.keys(store3.map).length, 6, '失败时已下好的 6 片应**留在**缓存里');
  assert.strictEqual(store3.cleared, 0, '失败路径不应清缓存（清了就没法续传了）');

  // 第二次：前 6 片走缓存（零网络），后 4 片重新下载
  var f5 = makeFetcher();
  var out5 = await quiet(function () {
    return Hls.processPlaylist('https://x/p.m3u8', {
      fetchText: function () { return Promise.resolve(playlist(10)); },
      fetchBuffer: f5.fetchBuffer,
      segmentCache: factoryOf(store3)
    }, function () {});
  });
  assert.strictEqual(out5.resumed, 6, '第二次应续传 6 片');
  assert.strictEqual(f5.total(), 4, '第二次只应补下缺的 4 片（实际请求 ' + f5.total() + ' 次）');
  assert.ok(out5.buffer && out5.buffer.byteLength > 20 * 1024, '续传后应产出完整视频');

  // ---------- 4. 认不准就不复用 ----------
  var I = Hls._internals;

  // 4.1 键只认 sequence + 字节范围，不认完整 URL（token 会变）
  var seg1 = { uri: 'https://cdn/x/seg0.ts?token=AAA', sequence: 0, range: null };
  var seg2 = { uri: 'https://cdn/x/seg0.ts?token=BBB', sequence: 0, range: null };
  assert.strictEqual(I.segCacheKey(seg1), I.segCacheKey(seg2),
    'token 变了键不能变（否则每次续传都全 miss）');
  assert.strictEqual(I.pathOf(seg1.uri), I.pathOf(seg2.uri), '路径比较要忽略 query');

  // 4.2 路径对不上 → 不复用（换了片源/换了清晰度）
  var goodMeta = I.cacheMeta('https://cdn/x/seg0.ts?token=AAA', null, AAB);
  var hitGood = { meta: goodMeta, buf: AAB };
  assert.strictEqual(I.cacheHitOk(hitGood, 'https://cdn/x/seg0.ts?token=ZZZ', null), true,
    '同路径不同 token 应命中');
  assert.strictEqual(I.cacheHitOk(hitGood, 'https://cdn/y/other.ts', null), false,
    '路径不同必须判 miss（宁可不复用，也不猜）');

  // 4.3 字节范围对不上 → 不复用
  var rangedMeta = I.cacheMeta('https://cdn/x/seg0.ts', { start: 0, length: 100 }, AAB);
  assert.strictEqual(I.cacheHitOk({ meta: rangedMeta, buf: AAB },
    'https://cdn/x/seg0.ts', { start: 0, length: 200 }), false, '字节范围不同必须判 miss');
  assert.strictEqual(I.cacheHitOk({ meta: rangedMeta, buf: AAB },
    'https://cdn/x/seg0.ts', { start: 0, length: 100 }), true, '字节范围相同应命中');

  // 4.4 长度对不上 → 不复用（挡住写了一半的文件）
  assert.strictEqual(I.cacheHitOk({ meta: goodMeta, buf: AAB.slice(0, 100) },
    'https://cdn/x/seg0.ts', null), false, '长度不符必须判 miss（半截文件不能喂给转封装）');
  assert.strictEqual(I.cacheHitOk({ meta: goodMeta, buf: new ArrayBuffer(0) },
    'https://cdn/x/seg0.ts', null), false, '0 字节必须判 miss');
  assert.strictEqual(I.cacheHitOk(null, 'https://cdn/x/seg0.ts', null), false, '没有缓存项判 miss');
  assert.strictEqual(I.cacheHitOk({ meta: { v: 2, p: 'https://cdn/x/seg0.ts', r: '', n: AAB.byteLength }, buf: AAB },
    'https://cdn/x/seg0.ts', null), false, '格式版本不认识必须判 miss');

  // 4.5 端到端：缓存里放一条路径对不上的记录 → 必须重新下载
  var store4 = memStore();
  store4.map[I.segCacheKey({ sequence: 0, range: null })] = {
    meta: I.cacheMeta('https://other/seg0.ts', null, AAB),
    buf: AAB
  };
  var f6 = makeFetcher();
  var out6 = await quiet(function () {
    return Hls.processPlaylist('https://x/p.m3u8', {
      fetchText: function () { return Promise.resolve(playlist(4)); },
      fetchBuffer: f6.fetchBuffer,
      segmentCache: factoryOf(store4)
    }, function () {});
  });
  assert.strictEqual(out6.resumed, 0, '路径对不上的缓存项不能被复用');
  assert.strictEqual(f6.total(), 4, '4 片都应重新下载');

  // ---------- 5. 缓存故障一律降级，下载不能因此失败 ----------
  // 5.1 读失败
  var badRead = {
    get: function () { return Promise.reject(new Error('OPFS 坏了')); },
    put: function () { return Promise.resolve(true); },
    clear: function () { return Promise.resolve(); }
  };
  var f7 = makeFetcher();
  var out7 = await quiet(function () {
    return Hls.processPlaylist('https://x/p.m3u8', {
      fetchText: function () { return Promise.resolve(playlist(6)); },
      fetchBuffer: f7.fetchBuffer,
      segmentCache: factoryOf(badRead)
    }, function () {});
  });
  assert.ok(out7.buffer && out7.buffer.byteLength > 10 * 1024, '缓存读失败时下载必须照常完成');

  // 5.2 写失败
  var badWrite = {
    get: function () { return Promise.resolve(null); },
    put: function () { return Promise.reject(new Error('配额满')); },
    clear: function () { return Promise.resolve(); }
  };
  var f8 = makeFetcher();
  var out8 = await quiet(function () {
    return Hls.processPlaylist('https://x/p.m3u8', {
      fetchText: function () { return Promise.resolve(playlist(6)); },
      fetchBuffer: f8.fetchBuffer,
      segmentCache: factoryOf(badWrite)
    }, function () {});
  });
  assert.ok(out8.buffer && out8.buffer.byteLength > 10 * 1024, '缓存写失败时下载必须照常完成');

  // 5.3 open() 直接抛 / resolve null
  var f9 = makeFetcher();
  var out9 = await quiet(function () {
    return Hls.processPlaylist('https://x/p.m3u8', {
      fetchText: function () { return Promise.resolve(playlist(6)); },
      fetchBuffer: f9.fetchBuffer,
      segmentCache: { open: function () { throw new Error('没有 OPFS'); } }
    }, function () {});
  });
  assert.ok(out9.buffer && out9.buffer.byteLength > 10 * 1024, '缓存工厂抛错时下载必须照常完成');

  // ---------- 6. 取消：缓存保留（下次能续传） ----------
  // 取消点要放在「第一批（24 片）已经落盘之后」—— 并发 6 个 worker 的缓存查询都在
  // 微任务里，标志位置得太早会连一片都来不及写，那就测不出「取消保留缓存」这件事。
  var store6 = memStore();
  var cancelFlag = false;
  var fetches6 = 0;
  var cancelErr = null;
  try {
    await quiet(function () {
      return Hls.processPlaylist('https://x/p.m3u8', {
        fetchText: function () { return Promise.resolve(playlist(60)); },
        fetchBuffer: function (u) {
          fetches6++;
          if (fetches6 >= 30) cancelFlag = true;   // 第一批 24 片已下完并写进缓存
          var m = /seg(\d+)\.ts/.exec(u);
          return Promise.resolve(m && (parseInt(m[1], 10) % 2) ? BAB : AAB);
        },
        isCancelled: function () { return cancelFlag; },
        segmentCache: factoryOf(store6)
      }, function () {});
    });
  } catch (e) { cancelErr = e; }
  assert.ok(cancelErr && cancelErr.cancelled === true, '取消应以 cancelled 标记结束');
  assert.ok(Object.keys(store6.map).length >= 24,
    '取消时已下好的分片应留在缓存里（下次可续传），实际留 ' + Object.keys(store6.map).length + ' 片');
  assert.strictEqual(store6.cleared, 0, '取消路径不应清缓存');

  // ---------- 7. 进度里带 cached 字节（调用方算速率要扣掉） ----------
  var store7 = memStore();
  Object.keys(snapshot).forEach(function (k) { store7.map[k] = snapshot[k]; });
  var statsSeen = [];
  await quiet(function () {
    return Hls.processPlaylist('https://x/p.m3u8', {
      fetchText: function () { return Promise.resolve(playlist(10)); },
      fetchBuffer: makeFetcher().fetchBuffer,
      segmentCache: factoryOf(store7)
    }, function (p, l, s) { if (s) statsSeen.push(s); });
  });
  var withCached = statsSeen.filter(function (s) { return typeof s.cached === 'number' && s.cached > 0; });
  assert.ok(withCached.length > 0, '命中缓存时进度 stats 应带 cached 字节');
  var last = statsSeen[statsSeen.length - 1];
  assert.ok(last.cached >= last.loaded - 1, '全命中时 cached 应约等于 loaded（速率计要扣掉它）');

  // ---------- 8. 存储层：假 OPFS 上的行为 ----------
  var opfs = fakeOpfs();
  var cache = SegCache.create({ getRoot: function () { return Promise.resolve(opfs.root); } });
  var scope = 'v:https://x/a/index.m3u8';
  var st = await cache.open(scope);
  assert.ok(st, '应能打开缓存');
  var payload = new Uint8Array([10, 20, 30, 40, 50]).buffer;
  assert.strictEqual(await st.put('g0', { v: 1, p: 'https://x/a/seg0.ts', r: '', n: 5 }, payload), true, '写入应成功');
  var got = await st.get('g0');
  assert.ok(got && got.meta.p === 'https://x/a/seg0.ts', '读回 meta 应一致');
  assert.strictEqual(got.buf.byteLength, 5, '读回 payload 长度应一致');
  assert.strictEqual(new Uint8Array(got.buf)[2], 30, '读回 payload 字节应一致');
  assert.strictEqual(await st.get('g1'), null, '不存在的键应返回 null（不是抛错）');

  // 截断文件 → 拒收并删掉
  var dir = await opfs.root.getDirectoryHandle(SegCache.ROOT_DIR);
  var scopeDir = await dir.getDirectoryHandle(SegCache.hashScope(scope));
  await opfs.writeRaw(scopeDir, 'g2', SegCache.packEntry({ v: 1, p: 'https://x/a/seg2.ts', r: '', n: 5 }, payload).slice(0, 8));
  assert.strictEqual(await st.get('g2'), null, '写了一半的文件必须判 miss');
  var afterTrunc = await opfs.has(scopeDir, 'g2');
  assert.strictEqual(afterTrunc, false, '半截文件应被删掉（不留在磁盘上）');

  // clear 后目录消失
  await st.clear();
  var gone = true;
  try { await dir.getDirectoryHandle(SegCache.hashScope(scope)); } catch (e) { gone = false; }
  assert.strictEqual(gone, false, 'clear 后该 scope 目录应被删除');

  // TTL：过期的 scope 被 sweep 掉，新的留下
  var now = 1000000000000;
  var opfs2 = fakeOpfs();
  var cache2 = SegCache.create({
    getRoot: function () { return Promise.resolve(opfs2.root); },
    now: function () { return now; }
  });
  var oldStore = await cache2.open('v:https://x/old.m3u8');
  await oldStore.put('g0', { v: 1, p: 'https://x/old/seg0.ts', r: '', n: 5 }, payload);
  // 时间往后拨 8 天
  now += 8 * 24 * 3600 * 1000;
  var freshStore = await cache2.open('v:https://x/new.m3u8');
  await freshStore.put('g0', { v: 1, p: 'https://x/new/seg0.ts', r: '', n: 5 }, payload);
  var res = await cache2.sweep();
  assert.ok(res.removed >= 1, '过期 scope 应被清掉（实际清 ' + res.removed + ' 个）');
  var root2 = await opfs2.root.getDirectoryHandle(SegCache.ROOT_DIR);
  var oldGone = true;
  try { await root2.getDirectoryHandle(SegCache.hashScope('v:https://x/old.m3u8')); } catch (e) { oldGone = false; }
  assert.strictEqual(oldGone, false, '8 天没更新的 scope 应被删除');
  var newKept = true;
  try { await root2.getDirectoryHandle(SegCache.hashScope('v:https://x/new.m3u8')); } catch (e) { newKept = false; }
  assert.strictEqual(newKept, true, '刚更新的 scope 必须保留（否则续传缓存被误删）');

  // 打包 / 解包本身的边界
  assert.strictEqual(SegCache.unpackEntry(null), null, '空输入判 null');
  assert.strictEqual(SegCache.unpackEntry(new ArrayBuffer(2)), null, '过短判 null');
  assert.strictEqual(SegCache.unpackEntry(new Uint8Array([0, 0, 0, 0, 1, 2]).buffer), null, 'metaLen=0 判 null');

  console.log('所有断言通过 ✔');
  console.log('  不给缓存时行为与旧版一致（每片各请求一次）');
  console.log('  全部命中时零网络请求，产物与全新下载等长');
  console.log('  断点续传：第一次失败留下 6 片 → 第二次只补缺的 4 片');
  console.log('  认不准不复用：路径 / 字节范围 / 长度 / 格式版本任一不符即 miss');
  console.log('  成功清缓存；失败与取消保留缓存');
  console.log('  缓存读失败 / 写失败 / 工厂抛错 → 一律降级，下载照常完成');
  console.log('  进度带 cached 字节（速率计要扣掉，避免续传显示假速度）');
  console.log('  存储层：往返一致、半截文件拒收并删除、TTL 清理不误伤新的');
  process.exit(0);
})().catch(function (e) { console.error(e); process.exit(1); });

// ---------------------------------------------------------------
// 极简假 OPFS：只实现本模块用到的那几个方法
// ---------------------------------------------------------------
function fakeOpfs() {
  function makeDir(name) {
    var entries = {};
    return {
      kind: 'directory',
      name: name,
      _entries: entries,
      getDirectoryHandle: function (n, opts) {
        if (!entries[n] || entries[n].kind !== 'directory') {
          if (opts && opts.create) entries[n] = makeDir(n);
          else return Promise.reject(notFound(n));
        }
        return Promise.resolve(entries[n]);
      },
      getFileHandle: function (n, opts) {
        if (!entries[n] || entries[n].kind !== 'file') {
          if (opts && opts.create) entries[n] = makeFile(n);
          else return Promise.reject(notFound(n));
        }
        return Promise.resolve(entries[n]);
      },
      removeEntry: function (n) {
        if (!entries[n]) return Promise.reject(notFound(n));
        delete entries[n];
        return Promise.resolve();
      },
      keys: function () {
        var names = Object.keys(entries);
        var i = 0;
        return { next: function () {
          if (i >= names.length) return Promise.resolve({ done: true });
          return Promise.resolve({ done: false, value: names[i++] });
        } };
      }
    };
  }
  function makeFile(name) {
    var data = new ArrayBuffer(0);
    return {
      kind: 'file',
      name: name,
      createWritable: function () {
        var chunks = [];
        return Promise.resolve({
          write: function (u8) {
            chunks.push(u8 instanceof Uint8Array ? u8 : new Uint8Array(u8));
            return Promise.resolve();
          },
          close: function () {
            var total = 0;
            chunks.forEach(function (c) { total += c.length; });
            var out = new Uint8Array(total);
            var off = 0;
            chunks.forEach(function (c) { out.set(c, off); off += c.length; });
            data = out.buffer;
            return Promise.resolve();
          }
        });
      },
      getFile: function () {
        var buf = data;
        return Promise.resolve({
          size: buf.byteLength,
          arrayBuffer: function () { return Promise.resolve(buf); }
        });
      }
    };
  }
  function notFound(n) {
    var e = new Error('NotFound: ' + n);
    e.name = 'NotFoundError';
    return e;
  }
  var root = makeDir('');
  return {
    root: root,
    // 直接塞一个写了一半的文件（绕过 createWritable）
    writeRaw: function (dir, name, u8) {
      return dir.getFileHandle(name, { create: true }).then(function (fh) {
        return fh.createWritable();
      }).then(function (w) {
        return w.write(u8).then(function () { return w.close(); });
      });
    },
    has: function (dir, name) {
      return dir.getFileHandle(name).then(function () { return true; }, function () { return false; });
    }
  };
}
