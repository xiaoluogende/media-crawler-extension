(function () {
  'use strict';

  var autoScan = document.getElementById('opt-auto-scan');
  var askSave = document.getElementById('opt-ask-save');
  var subdirInput = document.getElementById('opt-subdir');
  var btnSave = document.getElementById('btn-save');
  var saveStatus = document.getElementById('save-status');
  var typeCheckboxes = document.querySelectorAll('.type-cb');
  var lnkDownload = document.getElementById('lnk-download-settings');

  // m4s (DASH streams) are always detected; these are user-toggleable types.
  var DEFAULT_ENABLED = ['mp4', 'webm', 'mov', 'm3u8', 'mpd', 'mp3', 'm4a', 'aac', 'ogg', 'flac', 'wav', 'opus'];

  var DEFAULTS = {
    autoScan: true,
    enabledExts: DEFAULT_ENABLED,
    askSaveLocation: false,
    subdir: ''
  };

  // 与 offscreen.js 的 normalizeSubdir 保持一致：
  // 只接受相对路径（如 buffer / videos/buffer）；绝对路径（F:\buffer、/xxx）返回 null 表示非法。
  function normalizeSubdir(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (/^[a-zA-Z]:/.test(s) || /^[\\/]/.test(s)) return null;
    s = s.replace(/\\/g, '/').replace(/\/+$/g, '');
    var parts = s.split('/');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p || p === '.' || p === '..') continue;
      p = p.replace(/[<>:"|?*\x00-\x1f]/g, '').trim();
      if (p) out.push(p);
    }
    return out.join('/');
  }

  function loadSettings() {
    chrome.storage.local.get('options', function (data) {
      var opts = data.options || {};
      autoScan.checked = opts.autoScan !== false;
      askSave.checked = !!opts.askSaveLocation;
      subdirInput.value = opts.subdir || '';
      var enabled = Array.isArray(opts.enabledExts) ? opts.enabledExts : DEFAULT_ENABLED;
      typeCheckboxes.forEach(function (cb) {
        cb.checked = enabled.indexOf(cb.dataset.type) !== -1;
      });
    });
  }

  function saveSettings() {
    var enabledExts = [];
    typeCheckboxes.forEach(function (cb) {
      if (cb.checked) enabledExts.push(cb.dataset.type);
    });
    // Core DASH streams are always on
    ['m4s'].forEach(function (e) { if (enabledExts.indexOf(e) === -1) enabledExts.push(e); });

    var sub = normalizeSubdir(subdirInput.value);
    if (sub === null) {
      saveStatus.textContent = '子文件夹只能填相对路径（如 buffer），不能填 F:\\buffer 这样的绝对路径';
      saveStatus.style.color = '#dc2626';
      saveStatus.classList.add('visible');
      setTimeout(function () { saveStatus.classList.remove('visible'); }, 3500);
      return;
    }

    var opts = {
      autoScan: autoScan.checked,
      enabledExts: enabledExts,
      askSaveLocation: false,   // 已停用：扩展生成的文件直接保存到默认下载目录（另存为窗口会卡死）
      subdir: sub
    };
    chrome.storage.local.set({ options: opts }, function () {
      subdirInput.value = sub;
      saveStatus.textContent = '✓ 设置已保存';
      saveStatus.style.color = '';
      saveStatus.classList.add('visible');
      setTimeout(function () { saveStatus.classList.remove('visible'); }, 2000);
    });
  }

  btnSave.addEventListener('click', saveSettings);
  if (lnkDownload) {
    lnkDownload.addEventListener('click', function (e) {
      e.preventDefault();
      try { chrome.tabs.create({ url: 'chrome://settings/downloads' }); } catch (err) {}
    });
  }
  loadSettings();
})();
