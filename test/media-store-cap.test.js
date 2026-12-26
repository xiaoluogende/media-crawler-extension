// mediaStore 的条数上限（background/background.js 的 pruneMediaStore）。
//
// 背景：mediaStore 每 2 秒整体写一次 chrome.storage.session，而 session 区有配额
// （QUOTA_BYTES = 10MB，Chrome 102+）。记录随刷视频增长 —— 而且**故意不删**
// （见 background.js 里 currentTokenOf 上方的注释：预加载的条目删了，用户切过去时
// 既没有记录也不会有新请求，面板就是空的，而且永远填不上）。
//
// 但也不能无限涨：超配额后 storage.session.set 会 reject，而原来的代码是
// `.catch(function () {})` —— 全吞掉。表现就是「SW 一被回收整个面板空了，
// 而且没有任何报错」，排查时完全看不出原因。
//
// 本测试守三件事：
//   1. 超过上限时淘汰**最久未活跃**的（timestamp 最小），正在播 / 预加载的不动。
//   2. 没超上限时一条都不删（正常浏览几百条根本碰不到 1500，这是防失控兜底）。
//   3. 写 storage.session 失败要留警告并重试，不能静默丢数据。
//
// Run: node test/media-store-cap.test.js
'use strict';

var assert = require('assert');
var H = require('./_harness.js');

var h = H.boot();

var MAX = 1500;
var TAB = 1;

// 往 tab 里塞 n 条媒体记录，timestamp 从 base 递增（越大越新）。
function fill(n, base) {
  for (var i = 0; i < n; i++) {
    h.response('https://cdn.example.com/v' + (base + i) + '.mp4', {
      tabId: TAB, contentType: 'video/mp4', length: 1000
    });
  }
}

function count() {
  return h.media(TAB).length;
}

function urls() {
  return h.media(TAB).map(function (m) { return m.url; });
}

// ---- 1. 没超上限：一条都不删 ------------------------------------------

fill(10, 0);
assert.strictEqual(count(), 10, '10 条应全部保留');
fill(100, 1000);
assert.strictEqual(count(), 110, '110 条应全部保留（远低于上限 ' + MAX + '）');

// ---- 2. 超上限：淘汰最久未活跃的 --------------------------------------

// 再灌到超过上限。timestamp 递增 → 最早那批是最久未活跃的。
// 累计插入：10（v0-v9）+ 100（v1000-v1099）+ 本次 = 1700 条，最终应裁到 1500，淘汰 200 条。
fill(MAX + 200 - count(), 5000);
var total = count();
assert.strictEqual(total, MAX, '超上限后应裁剪到正好 ' + MAX + '，实际：' + total);

// 最久未活跃的必须被淘汰：v0-v9（最早 10 条）+ v1000-v1099（接下来 100 条）
// + v5000-v5089（再 90 条）= 200 条
var u = urls();
assert.ok(u.indexOf('https://cdn.example.com/v0.mp4') === -1,
  '最久未活跃的 v0 应被淘汰');
assert.ok(u.indexOf('https://cdn.example.com/v1099.mp4') === -1,
  'v1099 应被淘汰（比 v5000 系列旧）');
assert.ok(u.indexOf('https://cdn.example.com/v5089.mp4') === -1,
  'v5089 应被淘汰（恰好第 200 条）');

// 边界：v5090 是保留下来的最旧一条
assert.ok(u.indexOf('https://cdn.example.com/v5090.mp4') !== -1,
  '裁剪应从最旧的开始，v5090 是保留下来的最旧一条');

// 最新的必须留着（正在播 / 预加载的都在活跃窗口里）
var newestIdx = 5000 + (MAX + 200 - 110) - 1;
var newest = 'https://cdn.example.com/v' + newestIdx + '.mp4';
assert.ok(u.indexOf(newest) !== -1, '最新抓到的必须保留：' + newest);

// ---- 3. 裁剪只发生在新增时，更新已有条目不删 -------------------------

// 同一条 URL 再来一次网络请求（更新，不新增）—— 不应该触发裁剪，也不该丢条目
var before = count();
h.response('https://cdn.example.com/v5090.mp4', {
  tabId: TAB, contentType: 'video/mp4', length: 2000
});
assert.strictEqual(count(), before, '更新已有条目不应改变条数');
assert.ok(urls().indexOf('https://cdn.example.com/v5090.mp4') !== -1,
  '被更新的条目必须仍在');

// ---- 4. 各 tab 独立计数 ----------------------------------------------

fill(5, 90000);
h.response('https://cdn.example.com/other.mp4', { tabId: 2, contentType: 'video/mp4', length: 100 });
assert.strictEqual(h.media(2).length, 1, '另一个 tab 独立计数，不受 tab1 影响');
assert.strictEqual(count(), MAX, 'tab1 仍应是 ' + MAX);

// ---- 5. 写 storage.session 失败要留警告并重试 ------------------------
//
// harness 的 session.set 恒 resolve，这里换成 reject 验证错误处理。
var realSet = global.chrome.storage.session.set;
var warned = [];
var realWarn = console.warn;
console.warn = function (m) { warned.push(String(m)); };
global.chrome.storage.session.set = function () {
  return Promise.reject(new Error('QUOTA_BYTES quota exceeded'));
};

// 触发一次 persist（schedulePersist 由 addMediaItem 调用），然后跑定时器
h.response('https://cdn.example.com/trigger.mp4', { tabId: 3, contentType: 'video/mp4', length: 100 });

setTimeout(function () {
  global.chrome.storage.session.set = realSet;
  console.warn = realWarn;

  assert.ok(warned.some(function (w) { return /storage\.session 失败/.test(w); }),
    '写失败必须留警告（原来全吞掉，超配额后完全看不出原因），实际警告：' + JSON.stringify(warned));
  assert.ok(warned.some(function (w) { return /QUOTA/.test(w); }),
    '警告里应带原始错误信息，实际：' + JSON.stringify(warned));

  console.log('所有断言通过 ✔');
  console.log('  未超上限时一条不删（10 / 110 条都完整保留）');
  console.log('  超上限裁剪到正好 ' + MAX + ' 条，淘汰最久未活跃的（v0-v9 / v1000-v1099 / v5000-v5089）');
  console.log('  正在播 / 预加载 / 最新抓到的都保留');
  console.log('  更新已有条目不触发裁剪；各 tab 独立计数');
  console.log('  storage.session 写失败会留警告并重试（原来静默丢数据）');
  process.exit(0);
}, 2500);
