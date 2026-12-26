// 保存目录句柄的持久化（File System Access API）。
//
// 为什么要有它：Chrome 的「另存为」窗口在保存扩展生成的 blob 文件时，切换盘符 /
// 展开文件夹会「未响应」卡死（HLS / B站 / 抖音批量都复现过）。参考「阿抖」的做法：
// 用户先选一次文件夹（showDirectoryPicker），之后所有下载由扩展把字节直接写进这个
// 文件夹（getFileHandle → createWritable → write），完全不经过 Chrome 的另存为窗口。
//
// FileSystemDirectoryHandle 可以存进 IndexedDB（structured clone）：popup 选完目录存进来，
// offscreen（同源 chrome-extension://）再读出来写文件。
(function (global) {
  'use strict';
  var DB_NAME = 'mc-fs';
  var STORE = 'kv';
  var dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') { reject(new Error('no indexedDB')); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        try { req.result.createObjectStore(STORE); } catch (e) {}
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('indexedDB open failed')); };
    });
    return dbPromise;
  }

  function get(key) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, 'readonly');
        var req = tx.objectStore(STORE).get(key);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    }).catch(function () { return null; });
  }

  function set(key, val) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(val, key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error('idb put failed')); };
        tx.onabort = function () { reject(tx.error || new Error('idb put aborted')); };
      });
    });
  }

  function del(key) {
    return openDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
      });
    }).catch(function () { return false; });
  }

  global.McDirStore = { get: get, set: set, del: del };
})(typeof self !== 'undefined' ? self : this);
