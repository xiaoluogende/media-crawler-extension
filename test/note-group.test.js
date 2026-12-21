// 图片归属判断的测试。
//
// 树结构照抄 2026-09-19 从真实页面抓到的 nth-child 分支路径：
//
//   html
//   └── body
//       ├── farSubtree                 ← 远处的外来者（s=PackSourceEnum_MIX_AWEME）
//       ├── wrap
//       │   ├── noteSubtree → … → carousel
//       │   │        ├── slot1 → … → img ×2      ← 笔记的 6 个兄弟槽位
//       │   │        │    …
//       │   │        └── slot6 → … → img ×2
//       │   └── nearSubtree → … → img ×2         ← 近处的外来者（URL 和笔记的图一样）
//       └── cell0…cell19 → … → img               ← 个人主页网格：一屏几十篇笔记
//
// 两条从实测数据里换来的关键事实，都直接决定了判据的形状：
//
//  1. 笔记的 6 张图是轮播里的兄弟槽位（div:1…div:6），聚成一簇；外来者自成孤岛。
//  2. 每张图在 DOM 里**渲染两遍**。所以簇大小实测是 [12, 2] 而不是 [6, 1] ——
//     不去重的话"其余全是单张"的保护会被 ×2 撑破，判据直接失效。
//
// Run: node test/note-group.test.js
'use strict';

var assert = require('assert');
var NoteGroup = require('../content/note-group.js');

var NOTE_A = '7287536831609930798';
var NOTE_B = '7311000000000000000';

function el(name, children) {
  var node = { name: name, parentElement: null };
  (children || []).forEach(function (c) { c.parentElement = node; });
  return node;
}
var dom = {
  ancestors: function (n) {
    var out = [];
    for (var x = n; x; x = x.parentElement) out.push(x);
    return out;
  }
};

// ---------- 搭真实结构 ----------
// 抖音把每张图在 DOM 里渲染两遍（轮播一份、预加载一份）—— 实测每张恰好出现
// 两次。URL 里 "~tplv-" 之前那段是图片身份，两遍相同。
function IMG_URL(token) {
  return 'https://p3-pc-sign.douyinpic.com/tos-cn-i-0813c000-ce/' + token +
    '~tplv-dy-aweme-images:q75.webp?biz_tag=aweme_images';
}

function slotChain(i) {
  var token = 'noteToken' + i + 'AAAAAAAAAAAAAAAAAAAAA';
  var a = el('note-img-' + i + '-a'), b = el('note-img-' + i + '-b');
  return {
    nodes: [a, b],
    urls: [IMG_URL(token), IMG_URL(token)],
    node: el('slot' + i, [el('a' + i, [el('b' + i, [a, b])])])
  };
}
var slots = [];
for (var i = 1; i <= 6; i++) slots.push(slotChain(i));

var carousel = el('carousel', slots.map(function (s) { return s.node; }));
var noteSubtree = el('noteSubtree', [el('n1', [el('n2', [el('n3', [carousel])])])]);

// 外来者：也渲染两遍，所以簇大小是 12 : 2 —— 这正是实测停手的那个形状。
var nearToken = 'nearTokenBBBBBBBBBBBBBBBBBBB';
var nearA = el('near-img-a'), nearB = el('near-img-b');
var nearSubtree = el('nearSubtree', [el('m1', [el('m2', [el('m3', [nearA, nearB])])])]);

var farToken = 'farTokenCCCCCCCCCCCCCCCCCCCC';
var farImg = el('far-img');
var farSubtree = el('farSubtree', [el('f1', [el('f2', [el('f3', [farImg])])])]);

// 一屏几十篇笔记的网格：每个格子一张，各自独立的分支。
var gridItems = [], otherImgs = [];
for (var n = 0; n < 20; n++) {
  var oi = el('other-img-' + n);
  otherImgs.push(oi);
  gridItems.push(el('cell' + n, [el('q1' + n, [el('q2' + n, [oi])])]));
}

var html = el('html', [el('body', [
  farSubtree,
  el('wrap', [noteSubtree, nearSubtree])
].concat(gridItems))]);

var images = [];
slots.forEach(function (s) {
  s.nodes.forEach(function (nd, i) { images.push({ node: nd, owner: '', url: s.urls[i] }); });
});
images.push({ node: nearA, owner: '', url: IMG_URL(nearToken) });
images.push({ node: nearB, owner: '', url: IMG_URL(nearToken) });
images.push({ node: farImg, owner: '', url: IMG_URL(farToken) });
otherImgs.forEach(function (o, i) {
  images.push({ node: o, owner: '', url: IMG_URL('gridToken' + i + 'BBBBBBBBBBBBBBB') });
});

function ids(active) { return NoteGroup.assign(images, active, dom); }
function idOf(list, name) {
  for (var i = 0; i < images.length; i++) {
    if (images[i].node.name === name) return list[i];
  }
  return '(missing)';
}

// ---------- 1. 打开笔记：只剩笔记自己的图 ----------
// 实测那条路径：先 [12, 2] 停手 → 按图片身份去重后变成 [6, 1]，判据才生效。
var open = ids(NOTE_A);
var keptUnique = {};
open.forEach(function (x, i) {
  if (x === NOTE_A) keptUnique[NoteGroup.imageKey(images[i].url)] = true;
});
var keptCount = Object.keys(keptUnique).length;
assert.strictEqual(open.length, 35, '候选共 35 个节点（笔记 6×2 + 外来 2 + 1 + 网格 20）');
assert.strictEqual(keptCount, 6, '最终只剩笔记自己的 6 张（按图片身份计）');

slots.forEach(function (s) {
  s.nodes.forEach(function (nd) {
    assert.strictEqual(idOf(open, nd.name), NOTE_A, nd.name + ' 计入');
  });
});
[nearA, nearB].forEach(function (nd) {
  assert.strictEqual(idOf(open, nd.name), '',
    nd.name + ' 排除 ← 不去重的话笔记是 12 个节点、它是 2 个，簇大小 [12,2] 会撑破判据');
});
assert.strictEqual(idOf(open, 'far-img'), '', '远处的孤岛被排除');
otherImgs.forEach(function (o) {
  assert.strictEqual(idOf(open, o.name), '', o.name + '（网格里别的笔记）排除');
});

// ---------- 2. 没打开任何笔记（纯搜索/推荐流页面）----------
var none = ids('');
assert.ok(none.every(function (x) { return x === ''; }),
  '没有打开笔记时不建图集，图片全部落到裸列表');

// ---------- 3. 有锚点指向别的笔记 → 无条件排除 ----------
var other = NoteGroup.assign([{ node: nearA, owner: NOTE_B, url: IMG_URL(nearToken) }], NOTE_A, dom);
assert.strictEqual(other[0], '',
  '明确属于别的笔记的图，即使聚簇也不能混进来');

// ---------- 4. 没有明显多数时保守放行 ----------
// 3 : 3 平局 —— 判不出哪一簇是当前笔记的，宁可多收也不要漏掉整本笔记。
var left = [el('L1', [el('x1')]), el('L2', [el('x2')]), el('L3', [el('x3')])];
var right = [el('R1', [el('y1')]), el('R2', [el('y2')]), el('R3', [el('y3')])];
el('html', [el('body', [el('left', left), el('right', right)])]); // 挂成同一棵树
var tie = NoteGroup.assign(left.concat(right).map(function (n) {
  return { node: n, owner: '' };
}), NOTE_A, dom);
assert.ok(tie.every(function (x) { return x === NOTE_A; }),
  '势均力敌时不作判断，全部放行');

// ---------- 5. 只有一张图时不去猜 ----------
var single = NoteGroup.assign([{ node: nearA, owner: '', url: IMG_URL(nearToken) }], NOTE_A, dom);
assert.strictEqual(single[0], NOTE_A, '只有一张图时直接放行');

console.log('所有断言通过 ✔');
console.log('  打开笔记：6 张图（DOM 里 12 个节点）+ 24 个干扰项 → 只剩这 6 张');
console.log('  未打开笔记：全部落裸列表（不建图集）');
console.log('  平局/单图：保守放行，不会漏掉整本笔记');

process.exit(0);
