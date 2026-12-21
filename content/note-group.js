// 决定每张图属于哪篇笔记。
//
// 抖音的图片 CDN 上，笔记大图、头像、封面、别篇笔记的缩略图长得一模一样，
// 光看 URL 分不出来 —— 只有 DOM 里的位置能说明归属。
//
// 判据来自 2026-09-19 抓的真实分支数据（nth-child 路径）：
//
//   笔记的 6 张图是轮播里的兄弟槽位，共用同一个容器：
//     ...> div:4 > div:1 > div:1 > div:2 > div:2 > img
//     ...> div:4 > div:1 > div:2 > div:2 > div:2 > img
//                        ^^^^^^ 槽位 1..6，父节点相同
//   多出来的那张在另一棵子树里，自成孤岛：
//     ...> div:4 > div:1 > div:1 > ...
//
// 所以判据是"聚不成簇的排除"，而不是猜尺寸阈值或 class 名。走过一次弯路：
// 曾经想用 <a> 锚点圈图区，但真实数据里笔记大图压根没有锚点，那条路是死的。
//
// 纯逻辑（DOM 通过 ancestors 适配器注入），所以能在 Node 里用假链测。
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.NoteGroup = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 从第 fromDepth 层往下找第一次分簇，取最大的那一簇，然后进去继续分。
  //
  // 必须递归。实测只分一次的话结果是 8 张降到 7 张：第一次分簇只切掉了离得最远
  // 的那个外来者，离得近的会躲在最大簇里活下来。真实结构是嵌套的：
  //   {6 张笔记 + 近处外来者} vs {远处外来者}   → 留下 7
  //   {6 张笔记}              vs {近处外来者}   → 留下 6
  function refine(nodes, chains, fromDepth, rootDepth) {
    for (var d = fromDepth; d < rootDepth; d++) {
      var groups = new Map();
      for (var i = 0; i < chains.length; i++) {
        var key = chains[i][chains[i].length - 1 - d]; // 从根数第 d 层
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(i);
      }
      if (groups.size <= 1) continue;

      var sizes = [];
      groups.forEach(function (g) { sizes.push(g.length); });
      sizes.sort(function (a, b) { return b - a; });
      var top = sizes[0];
      var runnerUp = sizes[1] || 0;

      // 只有"有且仅有一个多图簇"时才敢动手。
      //
      // 走过的弯路：先是要求最大簇占候选多数 —— 实测个人主页上候选 28 张，
      // 当前笔记那 6 张只占 21%，被误判成"无多数"整批放行。改成"最大簇至少是
      // 第二名的两倍"也不行：页面上只要有一簇比当前笔记大（比如另一个刚加载过
      // 的笔记轮播），就会选错簇 —— 那是把笔记的图丢掉、留下别人的图，比多收
      // 几张严重得多。
      //
      // 所以判据收到最紧：其余簇必须全是单张。此时"多张成一簇"只可能是当前
      // 笔记的轮播。判不准就整批放行，绝不猜。
      if (top < 2 || runnerUp > 1) return nodes;

      var best = null;
      groups.forEach(function (g) { if (!best && g.length === top) best = g; });

      var subNodes = [], subChains = [];
      for (var j = 0; j < best.length; j++) {
        subNodes.push(nodes[best[j]]);
        subChains.push(chains[best[j]]);
      }
      return refine(subNodes, subChains, d + 1, rootDepth);
    }
    return nodes;
  }

  // nodes 按"同容器"聚簇，返回最紧的那一簇。
  // 从根往下逐层找分叉，所以不用硬编码"往上几层是轮播容器"，抖音改版换嵌套
  // 层数也还能用。
  function largestCluster(nodes, dom) {
    if (nodes.length < 2) return nodes.slice();
    var chains = nodes.map(function (n) { return dom.ancestors(n); });
    var rootDepth = chains.reduce(function (m, c) { return Math.min(m, c.length); }, Infinity);
    return refine(nodes, chains, 0, rootDepth);
  }

  // 一张图的身份：路径里 "~tplv-" 之前的那一段。
  // 抖音把同一张图按不同变换各给一个 URL，但这一段是相同的。
  function imageKey(url) {
    try {
      var p = new URL(url).pathname;
      var tilde = p.indexOf('~');
      return tilde > 0 ? p.slice(0, tilde) : p;
    } catch (e) { return String(url); }
  }

  // images: [{ node, owner, url }]  owner = 从 <a> 找到的笔记 id，'' 表示没有
  // active: 当前打开的笔记 id（'' = 页面上没打开任何笔记）
  // 返回与输入等长的 noteId 数组（'' = 不进图集，落到裸列表）
  function assign(images, active, dom) {
    if (!active) return images.map(function () { return ''; });

    // 先按图片身份归组。抖音把每张图在 DOM 里渲染两遍（轮播一份、预加载一份），
    // 不去重的话笔记的 6 张会变成 12 个节点、外来的 1 张变成 2 个，簇大小就成了
    // [12, 2] —— "其余全是单张"的保护条件直接被 ×2 撑破（实测就是这样停手的）。
    var groups = new Map(); // key -> [下标]
    var reps = [];          // 每个 key 挑一个代表节点去聚簇
    var repKey = [];
    images.forEach(function (im, i) {
      // 明确指向别的笔记的图不参与聚簇，免得把簇带偏
      if (im.owner && im.owner !== active) return;
      var k = imageKey(im.url);
      if (!groups.has(k)) {
        groups.set(k, []);
        reps.push(im.node);
        repKey.push(k);
      }
      groups.get(k).push(i);
    });

    var kept = dom ? largestCluster(reps, dom) : reps;
    var keepKey = new Set();
    for (var i = 0; i < reps.length; i++) {
      if (kept.indexOf(reps[i]) !== -1) keepKey.add(repKey[i]);
    }

    return images.map(function (im) {
      if (im.owner && im.owner !== active) return '';
      return keepKey.has(imageKey(im.url)) ? active : '';
    });
  }

  return { assign: assign, largestCluster: largestCluster, imageKey: imageKey };
});
