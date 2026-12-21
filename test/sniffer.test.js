// Regression test for the "只显示几百KB" bug.
//
// Bilibili/Douyin DASH serves ONE file as dozens of `Range` requests against the
// SAME url. The sniffer used to record content-length of whichever fragment it
// caught first and then refuse to overwrite it, so a 178MB stream displayed as
// "66.8KB". This drives the real background.js and asserts the card ends up with
// the true total.
//
// Run: node test/sniffer.test.js
'use strict';

var assert = require('assert');
var api = require('./_harness').boot();

var VIDEO_URL = 'https://upos-sz-mirror08c.bilivideo.com/upgcxcode/92/08/187345219/' +
  '187345219-1-30080.m4s?deadline=1790000000&platform=pc&upsig=abc123';
var AUDIO_URL = 'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/92/08/187345219/' +
  '187345219-2-30280.m4s?deadline=1790000000&platform=pc&upsig=def456';
var TOTAL = 187345219; // ~178MB, the real file size

// The player pulls the file down in byte ranges. Every 206 carries the true
// total in Content-Range; content-length is only the fragment.
function range(url, start, end) {
  var len = end - start + 1;
  api.response(url, {
    status: 206,
    contentType: 'application/octet-stream',
    length: len,
    contentRange: 'bytes ' + start + '-' + end + '/' + TOTAL
  });
  return len;
}

var captured = 0;
[[0, 68399], [68400, 1200000], [1200001, 3000000], [3000001, 5200000]].forEach(function (r) {
  captured += range(VIDEO_URL, r[0], r[1]);
});

// Audio track, likewise fragmented and served from a DIFFERENT mirror host.
var audioFragment = 47464;
range(AUDIO_URL, 0, audioFragment - 1);

// A genuinely complete file (no Range involved) must still report its size.
api.response('https://cdn.example.com/whole.mp4', { contentType: 'video/mp4', length: 987654 });

// A server that IGNORES Range answers 200 with the entire file. The response is
// what matters — judging by the Range request header would wrongly mark this
// complete file as a fragment and blank out its size.
api.response('https://cdn.example.com/ignores-range.mp4', { contentType: 'video/mp4', length: 7654321 });

var video = api.byUrl(VIDEO_URL);
assert.ok(video, 'video stream captured');
assert.strictEqual(video.size, TOTAL,
  'video size must be the Content-Range total, not the 68KB first fragment');
assert.strictEqual(video.segmented, true, 'must be flagged as a fragmented stream');
assert.strictEqual(video.segmentCount, 4, 'all four range requests counted');
assert.strictEqual(video.capturedBytes, captured, 'captured bytes accumulate across fragments');
assert.strictEqual(video.kind, 'video', 'format code 30080 => video despite octet-stream');
assert.strictEqual(video.quality, '1080P');

var audio = api.byUrl(AUDIO_URL);
assert.strictEqual(audio.kind, 'audio', 'format code 30280 => audio despite video/mp4 content-type');
assert.strictEqual(audio.quality, '192K');
assert.strictEqual(audio.size, TOTAL, 'audio total comes from Content-Range too');
assert.strictEqual(audio.groupId, video.groupId,
  'audio+video from different mirror hosts must pair into one program card');

var whole = api.byUrl('https://cdn.example.com/whole.mp4');
assert.strictEqual(whole.size, 987654, 'an unranged 200 keeps its content-length');
assert.ok(!whole.segmented, 'a full file is not flagged as fragmented');

var ignored = api.byUrl('https://cdn.example.com/ignores-range.mp4');
assert.strictEqual(ignored.size, 7654321, 'a 200 that ignored Range is a complete file');
assert.ok(!ignored.segmented, 'must not be flagged fragmented just because Range was requested');

// ---- Pairing must survive the "no track digit" url shape too ----
// Some CDNs vary only the quality code: .../<cid>-<qn>.m4s
var noTrackV = 'https://cdn.example.com/dash/999000111-30080.m4s';
var noTrackA = 'https://cdn.example.com/dash/999000111-30280.m4s';
api.response(noTrackV, { contentType: 'video/mp4', length: 555 });
api.response(noTrackA, { contentType: 'video/mp4', length: 444 });
assert.strictEqual(api.byUrl(noTrackV).groupId, api.byUrl(noTrackA).groupId,
  'pairing works whether or not the url carries a track digit');

console.log('所有断言通过 ✔');
console.log('  视频流 size =', video.size, '(修复前会显示 66.8KB)');
console.log('  已嗅探 =', video.capturedBytes, 'bytes /', video.segmentCount, '片');
console.log('  音视频配对 groupId =', video.groupId);

// background.js keeps a persist interval alive; nothing else to wait for.
process.exit(0);
