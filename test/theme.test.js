// 弹窗主题与背景图接线。
//
// 背景图是「引用了但路径写错」也不会报错的资源：CSS 里 url() 404 时浏览器只是
// 安静地不画，用户看到的就是一片黑，单测逻辑全绿也发现不了。所以单独钉一下：
//   1. popup.css 引用的 assets/bg.jpg 真的存在，而且不是空文件
//   2. 弹窗主题的装饰元素（螺旋眼 logo）在 popup.html 里
//   3. 上一版（2.10.3）的卡片封面已经撤干净：不再引用 assets/cover.jpg，
//      manifest 里也没有多余的 web_accessible_resources
//
// Run: node test/theme.test.js
'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');

var ROOT = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

var css = read('popup/popup.css');
var html = read('popup/popup.html');
var js = read('popup/popup.js');
var manifest = JSON.parse(read('manifest.json'));

// ---------- 1. 背景图真的接上了 ----------
var m = /url\(['"]?\.\.\/(assets\/bg\.jpg)['"]?\)/.exec(css);
assert.ok(m, 'popup.css 应引用 ../assets/bg.jpg 作为弹窗背景');
var bgPath = path.join(ROOT, m[1]);
assert.ok(fs.existsSync(bgPath), 'assets/bg.jpg 必须存在（' + bgPath + '）');
var bgSize = fs.statSync(bgPath).size;
assert.ok(bgSize > 20 * 1024, 'assets/bg.jpg 不应是空文件或损坏图（' + bgSize + ' bytes）');
assert.ok(/body::before[\s\S]*?bg\.jpg/.test(css), '背景图应挂在 body::before 上（铺满整个弹窗）');
assert.ok(/body::after/.test(css), '应有覆盖层（暗角 / 网点）保证文字可读');

// ---------- 2. 主题装饰元素 ----------
assert.ok(/class="spiral"/.test(html), '标题旁应有螺旋眼 logo');
assert.ok(/@keyframes\s+spiral-spin/.test(css), '螺旋眼应有自转动画');
assert.ok(/@keyframes\s+header-scan/.test(css), '头部底边应有扫光动画');
assert.ok(/prefers-reduced-motion/.test(css), '应尊重系统的「减少动态效果」偏好');

// ---------- 3. 上一版的卡片封面已撤掉 ----------
assert.ok(!/assets\/cover\.jpg/.test(css + js + html), '弹窗代码里不应再引用 assets/cover.jpg');
assert.ok(!/program-cover/.test(js + css), '节目卡片不应再输出封面缩略图');
assert.ok(!fs.existsSync(path.join(ROOT, 'assets/cover.jpg')), 'assets/cover.jpg 应已删除');
assert.strictEqual(manifest.web_accessible_resources, undefined,
  '弹窗背景是扩展页面自己加载，不需要 web_accessible_resources');

console.log('所有断言通过 ✔');
console.log('  弹窗背景 assets/bg.jpg 已接入 body::before，覆盖层保证可读');
console.log('  主题装饰（螺旋眼 logo / 扫光 / 减少动态效果）齐全');
console.log('  上一版卡片封面已撤干净，manifest 无多余 web_accessible_resources');
process.exit(0);
