// 文件名生成的测试。
//
// 基准来自真实下载栏：从抖音搜索页点开笔记、下出来的 5 个图集 zip 全叫
// 「发现更多精彩视频 - 抖音…」—— 因为笔记弹层不改 document.title，标题一直
// 停在底下那个搜索页上。这里的断言就是钉住"别再退回那个名字"。
//
// Run: node test/title.test.js
'use strict';

var assert = require('assert');
var T = require('../content/title.js');

// ---------- 1. 剥站点名 ----------
assert.strictEqual(T.stripSite('发现更多精彩视频 - 抖音搜索'), '发现更多精彩视频');
assert.strictEqual(T.stripSite('发现更多精彩视频 - 抖音'), '发现更多精彩视频');
assert.strictEqual(T.stripSite('抖音搜索'), '');
assert.strictEqual(T.stripSite('【4K】某某某_哔哩哔哩_bilibili'), '【4K】某某某');
assert.strictEqual(T.stripSite('某人的视频 - YouTube'), '某人的视频');
assert.strictEqual(T.stripSite('抖音 - 记录美好生活'), '记录美好生活');
assert.strictEqual(T.stripSite('  多余   空白\t和换行  '), '多余 空白 和换行');

// ---------- 2. 认出"等于没说"的标题 ----------
assert.ok(T.isGeneric('发现更多精彩视频 - 抖音搜索'), '搜索页标题算没标题');
assert.ok(T.isGeneric('抖音搜索'), '光站点名算没标题');
assert.ok(T.isGeneric('抖音 - 记录美好生活'), '首页 slogan 算没标题');
assert.ok(T.isGeneric(''), '空算没标题');
assert.ok(T.isGeneric('a'), '一个字算没标题');
assert.ok(!T.isGeneric('今天画了只猫 #绘画 #板绘'), '真正文不算没标题');
assert.ok(!T.isGeneric('【4K】某某某_哔哩哔哩_bilibili'), 'B站真标题不算没标题');

// ---------- 3. 按可信度取第一个能用的 ----------
// 实测场景：og 是搜索页的，document.title 也是搜索页的，只有正文是真的。
var r = T.pick([
  { text: '发现更多精彩视频 - 抖音搜索', source: 'og' },
  { text: '今天画了只猫 #绘画 #板绘', source: 'caption' },
  { text: '发现更多精彩视频 - 抖音搜索', source: 'title' }
], 'douyin_7628139160406176229');
assert.strictEqual(r.source, 'caption', '前两路都是搜索页标题时必须落到正文');
assert.strictEqual(r.name, '今天画了只猫 #绘画 #板绘');

// og 就是正文时，不该再往下找
var r2 = T.pick([
  { text: '这是 og 里的真标题 - 抖音', source: 'og' },
  { text: '别的什么', source: 'caption' }
], 'x');
assert.strictEqual(r2.name, '这是 og 里的真标题');
assert.strictEqual(r2.source, 'og');

// 全都不能用 → 兜底，重点是**不重名**
var r3 = T.pick([
  { text: '发现更多精彩视频 - 抖音搜索', source: 'og' },
  { text: '', source: 'caption' },
  { text: '抖音搜索', source: 'title' }
], T.fallbackName('www.douyin.com', '7628139160406176229'));
assert.strictEqual(r3.source, 'fallback');
assert.strictEqual(r3.name, 'douyin_7628139160406176229', '兜底名带笔记号，两篇笔记不会撞');

// B站没有笔记号，兜底名就只是站点名 —— **不能再剥一次**，否则变成字面量 "media"。
// 用户实测：B站卡片标题显示成「media · 44140069771-」，就是这条踩的。
var r3b = T.pick([{ text: '哔哩哔哩', source: 'title' }], T.fallbackName('www.bilibili.com', ''));
assert.strictEqual(r3b.source, 'fallback');
assert.strictEqual(r3b.name, 'bilibili', '兜底名不许被剥成 "media"');

// ---------- 4. 截断按码点切，不劈 emoji ----------
var long = T.clip('🎨'.repeat(40), 10);
assert.strictEqual(Array.from(long).length, 10, 'emoji 按整个字符数');
assert.ok(long.indexOf('\uFFFD') === -1, '没有半个字符留下的乱码');

// ---------- 5. 长正文截到 60 码点 ----------
// 截断归这里管；而 \ / : * ? " < > | 这些 Chrome 不收的字符归 popup 的 fileBase()
// 管，分工不同，所以这里不断言它们被清掉。
var r4 = T.pick([{ text: '啊'.repeat(200), source: 'caption' }], 'x');
assert.strictEqual(Array.from(r4.name).length, 60, '超长正文截到 60');
assert.strictEqual(r4.source, 'caption', '截断不等于弃用');

// ---------- 6. 字体混淆的正文要丢掉，不能写进文件名 ----------
// 抖音把正文用自定义字体渲染：看着是汉字，textContent 是私用区码位。
// 用户实测同一篇笔记放一阵，正文就"变成一串字符"。
// 码位用转义写 —— 直接贴私用区字符的话，源码里是不可见的，diff 也看不出来。
var PUA = '\uE000\uE001\uE002\uE003';
assert.ok(T.looksGarbled(PUA), '私用区码位 = 混淆');
assert.ok(T.looksGarbled('正常开头' + PUA), '混在中间也要认出来');
assert.ok(!T.looksGarbled('今天画了只猫\uE000好开心'), '混一两个自定义表情不误伤 —— 那段字还是能读的');
assert.ok(!T.looksGarbled('今天没画完\uFFFD明天继续'), '一个坏字符不该把整条标题丢掉');
assert.ok(T.looksGarbled('\uFFFD\uFFFD\uFFFD\uFFFD'), '整段都是替换字符才算废');
assert.ok(!T.looksGarbled('今天画了只猫 #绘画'), '中文不误伤');
assert.ok(!T.looksGarbled('画完了 🎨✨'), 'emoji 不误伤');
assert.ok(!T.looksGarbled('いいね 한국어'), '日韩文不误伤');
assert.ok(!T.looksGarbled(''), '空不算');

// 混淆的正文必须被跳过，落到下一路 —— 乱码做文件名比没有还糟
var r5 = T.pick([
  { text: PUA, source: 'caption' },
  { text: '这是干净的标题 - 抖音', source: 'title' }
], 'douyin_123');
assert.strictEqual(r5.source, 'title', '混淆的正文跳过，往下试');
assert.strictEqual(r5.name, '这是干净的标题');

// 只剩混淆的正文时，宁可退兜底名
var r6 = T.pick([
  { text: PUA, source: 'caption' }
], T.fallbackName('www.douyin.com', '7628'));
assert.strictEqual(r6.source, 'fallback');
assert.strictEqual(r6.name, 'douyin_7628', '全都不可用就退兜底，不写乱码');

// ---------- 7. 名字可以升级，不能先到先得 ----------
// 这条修的是一个真实故障：后台按"先到先得"存 pageTitle，而第一次扫描常赶在
// 弹层正文渲染出来之前 —— 拿到的是兜底名，之后每次扫描拿到的真正文全被丢掉。
// 表现就是"正文明明在页面上，文件名却一直是那串数字"。
assert.strictEqual(T.rank(''), 0, '没有 = 0');
assert.strictEqual(T.rank('douyin_7628139160406176229'), 1, '兜底名 = 1');
assert.strictEqual(T.rank('发现更多精彩视频'), 1, '等于没说的标题 = 1');
assert.strictEqual(T.rank(PUA), 1, '乱码 = 1');
assert.strictEqual(T.rank('今天画了只猫 #绘画'), 2, '真标题 = 2');

assert.strictEqual(T.better('douyin_7628139160406176229', '今天画了只猫'), '今天画了只猫',
  '后来拿到真标题 → 顶掉兜底名');
assert.strictEqual(T.better('今天画了只猫', 'douyin_7628139160406176229'), '今天画了只猫',
  '真标题不该被后来的兜底名顶掉');
assert.strictEqual(T.better('第一篇正文', '第二篇正文'), '第一篇正文',
  '同档保持先到的，免得每扫描一次就换个名字');
assert.strictEqual(T.better('', '今天画了只猫'), '今天画了只猫', '从无到有');
assert.strictEqual(T.better('今天画了只猫', ''), '今天画了只猫', '空的不该顶掉已有的');
assert.strictEqual(T.better('douyin_111111', PUA), 'douyin_111111', '乱码顶不掉兜底名');
assert.ok(T.isFallbackName('douyin_7628139160406176229'), '认得出兜底名');
assert.ok(!T.isFallbackName('今天画了只猫'), '真标题不是兜底名');

// ---------- 8. 常规站点的站点名尾巴 ----------
// 2026-12 扩充了 SITES。这张表只用来剥后缀，加错一条最多是多剥一刀，不会认错内容。
assert.strictEqual(T.stripSite('某部电影 解说 - 西瓜视频'), '某部电影 解说');
assert.strictEqual(T.stripSite('第 12 集 - 芒果TV'), '第 12 集');
assert.strictEqual(T.stripSite('某视频 | 好看视频'), '某视频');
assert.strictEqual(T.stripSite('某某某 - YouTube'), '某某某');
// 长变体必须排在短变体前面，否则「抖音搜索」会被剥成「搜索」
assert.strictEqual(T.stripSite('某个视频 - 抖音搜索'), '某个视频',
  '长变体优先：不能剥剩一个「搜索」然后被当成真标题');
assert.ok(T.isGeneric('抖音精选电脑版 - 抖音旗下优质视频平台'),
  '精选页的 og:title 是标语，不是视频标题');
// 反爬/登录拦截页。实测抓 weibo.com 拿到 "Sina Visitor System"。
assert.ok(T.isGeneric('Sina Visitor System'), '登录拦截页不算标题');
assert.ok(T.isGeneric('Just a moment...'), 'Cloudflare 盾不算标题');
assert.ok(T.isGeneric('安全验证'), '滑块验证页不算标题');
assert.ok(!T.isGeneric('正在加载中的城市夜景'), '以「正在加载」开头的真标题不该误伤');

// ---------- 9. JSON-LD：结构化数据里的标题 ----------
// 这是"常规网站"的主力来源 —— 标准，不是站点特征，站点改版也不容易动它。
assert.strictEqual(T.titleFromJsonLd({ '@type': 'VideoObject', name: '  视频标题  ' }), '视频标题');
assert.strictEqual(T.titleFromJsonLd({ '@type': 'NewsArticle', headline: '新闻标题' }), '新闻标题');
assert.strictEqual(T.titleFromJsonLd({ '@type': ['VideoObject'], name: '多值 @type' }), '多值 @type');
assert.strictEqual(T.titleFromJsonLd({ '@graph': [{ '@type': 'VideoObject', name: 'graph 里的标题' }] }),
  'graph 里的标题');
assert.strictEqual(T.titleFromJsonLd([
  { '@type': 'WebPage', name: '某站首页' },
  { '@type': 'VideoObject', name: '第二个才是视频' }
]), '第二个才是视频', '数组里挑内容类节点');
assert.strictEqual(T.titleFromJsonLd({ '@type': 'WebPage', name: '某站首页' }), '',
  'WebPage 的 name 不收 —— 多半是站点名，会压住后面的真来源');
assert.strictEqual(T.titleFromJsonLd({ headline: '没写 @type 但有 headline' }), '没写 @type 但有 headline',
  'headline 只会出现在内容节点上，不看 @type 也安全');
assert.strictEqual(T.titleFromJsonLd({ '@type': 'VideoObject', name: '   ' }), '', '只有空白不算');
assert.strictEqual(T.titleFromJsonLd(null), '');
assert.strictEqual(T.titleFromJsonLd({}), '');
assert.strictEqual(T.titleFromJsonLd('字符串'), '');

// JSON-LD 这一路要能真的顶上去
var r7 = T.pick([
  { text: '', source: 'og' },
  { text: 'JSON-LD 里的标题', source: 'jsonld' },
  { text: '某站 - 某某网', source: 'title' }
], 'x');
assert.strictEqual(r7.source, 'jsonld', 'og 空时落到 JSON-LD');
assert.strictEqual(r7.name, 'JSON-LD 里的标题');

console.log('所有断言通过 ✔');
console.log('  搜索页弹层里的笔记：拿正文命名，不再叫「发现更多精彩视频」');
console.log('  B站/YouTube/西瓜/芒果…：站点名尾巴剥干净，标题本身不动');
console.log('  常规站点：og:title → JSON-LD → twitter → meta name 逐路兜底');
console.log('  真拿不到标题：退回 douyin_<笔记号>，保证不重名');
console.log('  截断按码点，emoji 不会被劈成半个');
console.log('  标题可以升级：后来的真标题顶得掉先到的兜底名，同档不来回抖');

process.exit(0);
