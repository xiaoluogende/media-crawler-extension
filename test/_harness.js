// Shared chrome.* stub so the Node tests can drive the REAL background.js
// instead of a copy of its logic.
'use strict';

var path = require('path');

function boot() {
  var captured = { onCompleted: null, onMessage: null, sent: [], tabSent: [], onCreated: null, onChanged: [], downloads: [] };

  // background.js pulls in its site adapters the MV3 way; Node has no
  // importScripts, so route it to a require of the same file.
  global.importScripts = function (p) {
    if (/sites\.js$/.test(p)) {
      global.SiteAdapters = require(path.join(__dirname, '..', 'background', 'sites.js'));
    } else if (/title\.js$/.test(p)) {
      global.PageTitle = require(path.join(__dirname, '..', 'content', 'title.js'));
    } else if (/aweme\.js$/.test(p)) {
      global.AwemeMap = require(path.join(__dirname, '..', 'content', 'aweme.js'));
    }
  };

  global.chrome = {
    storage: {
      local: { get: function (k, cb) { cb({}); } },
      session: {
        set: function () { return Promise.resolve(); },
        get: function (k, cb) { cb({}); }
      },
      onChanged: { addListener: function () {} }
    },
    webRequest: { onCompleted: { addListener: function (fn) { captured.onCompleted = fn; } } },
    runtime: {
      onMessage: { addListener: function (fn) { captured.onMessage = fn; } },
      lastError: null,
      // 后台往弹窗推的消息（换片通知）—— 收下来给测试断言
      sendMessage: function (m) { captured.sent.push(m); return Promise.resolve(); }
    },
    tabs: {
      onRemoved: { addListener: function () {} }, onUpdated: { addListener: function () {} },
      sendMessage: function (tabId, m) { captured.tabSent.push({ tabId: tabId, msg: m }); return Promise.resolve(); }
    },
    downloads: {
      download: function (o, cb) { captured.downloads.push(o); if (cb) cb(1); },
      search: function (q, cb) { cb([{ id: 1, state: 'complete', fileSize: 1024, totalBytes: 1024 }]); },
      onCreated: { addListener: function (fn) { captured.onCreated = fn; } },
      onChanged: { addListener: function (fn) { captured.onChanged.push(fn); } }
    },
    offscreen: {
      hasDocument: function () { return Promise.resolve(!!captured.offscreen); },
      createDocument: function (o) { captured.offscreen = o; return Promise.resolve(); }
    }
  };

  require(path.join(__dirname, '..', 'background', 'background.js'));

  function buildHeaders(o) {
    var h = [];
    if (o.contentType) h.push({ name: 'Content-Type', value: o.contentType });
    if (o.length !== undefined) h.push({ name: 'Content-Length', value: String(o.length) });
    if (o.contentRange) h.push({ name: 'Content-Range', value: o.contentRange });
    if (o.acceptRanges) h.push({ name: 'Accept-Ranges', value: 'bytes' });
    return h;
  }

  var api = {
    // Feed one completed network request through the real listener.
    //   api.response(url, { status, contentType, length, contentRange, tabId })
    response: function (url, o) {
      o = o || {};
      captured.onCompleted({
        url: url,
        tabId: o.tabId === undefined ? 1 : o.tabId,
        statusCode: o.status || 200,
        responseHeaders: buildHeaders(o)
      });
    },
    // Feed a content-script DOM scan result through the real handler.
    //   api.dom([{ url, tag, origin, noteId }])
    dom: function (items, tabId) {
      captured.onMessage({
        action: 'addDomMedia',
        tabId: tabId === undefined ? 1 : tabId,
        items: items
      }, null, function () {});
    },
    // 内容脚本发来的任意消息，带 sender.tab。
    //   api.msg({ action: 'awemeMap', awemeId, token }, tabId)
    msg: function (m, tabId) {
      captured.onMessage(m, { tab: { id: tabId === undefined ? 1 : tabId } }, function () {});
    },
    // Ask the real message handler for what the popup would receive.
    media: function (tabId) {
      var out = null;
      captured.onMessage({ action: 'getMedia', tabId: tabId === undefined ? 1 : tabId }, null,
        function (resp) { out = resp.media; });
      return out;
    },
    // 整个 getMedia 响应（媒体 + 视频id↔token 映射）
    mediaResponse: function (tabId) {
      var out = null;
      captured.onMessage({ action: 'getMedia', tabId: tabId === undefined ? 1 : tabId }, null,
        function (resp) { out = resp; });
      return out;
    },
    // 后台推给弹窗的消息
    sent: function () { return captured.sent; },
    // 后台推给标签页（内容脚本）的消息
    tabSent: function () { return captured.tabSent; },
    // 发一条消息并拿回同步响应（sendResponse 的值）
    send: function (m, tabId) {
      var out = null;
      captured.onMessage(m, { tab: { id: tabId === undefined ? 1 : tabId } }, function (resp) { out = resp; });
      return out;
    },
    // 异步 sendResponse（返回 true 的消息）：等 sendResponse 被调用后 resolve
    sendAsync: function (m, tabId) {
      return new Promise(function (resolve) {
        captured.onMessage(m, { tab: { id: tabId === undefined ? 1 : tabId } }, function (resp) { resolve(resp); });
      });
    },
    offscreen: function () { return captured.offscreen; },
    // 模拟 chrome.downloads 事件（页面内任务的保存监视用）
    downloadsCreated: function (item) { if (captured.onCreated) captured.onCreated(item); },
    // chrome.downloads.download 收到的参数（断言 saveAs 等）
    downloadsCalls: function () { return captured.downloads; },
    downloadsChanged: function (delta) { captured.onChanged.forEach(function (fn) { fn(delta); }); },
    byUrl: function (url, tabId) {
      return api.media(tabId).filter(function (m) { return m.url === url; })[0];
    }
  };
  return api;
}

module.exports = { boot: boot };
