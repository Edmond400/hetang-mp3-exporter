// content.js - 运行于 ISOLATED world：Shadow DOM 悬浮按钮（支持单节导出 + 整门课一键批量导出 MP3）
(() => {
  if (window.__HETANG_MP3_CONTENT_LOADED__) return;
  window.__HETANG_MP3_CONTENT_LOADED__ = true;

  const SHADOW_CSS = `
    :host {
      all: initial;
      position: fixed !important;
      right: 24px !important;
      bottom: 92px !important;
      z-index: 2147483647 !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif !important;
      font-size: 13px !important;
      line-height: 1.45 !important;
      color: #1f2937 !important;
      pointer-events: auto !important;
    }
    * { box-sizing: border-box; }
    .pill {
      display: inline-flex;
      align-items: stretch;
      border-radius: 999px;
      overflow: hidden;
      box-shadow: 0 8px 26px rgba(102, 8, 116, 0.42), 0 0 0 2px rgba(255, 255, 255, 0.88);
      background: linear-gradient(135deg, #660874 0%, #9333ea 100%);
      transition: transform 0.16s ease, box-shadow 0.16s ease;
    }
    .pill:hover {
      transform: translateY(-1px);
      box-shadow: 0 10px 30px rgba(102, 8, 116, 0.52), 0 0 0 2px #ffffff;
    }
    .main-btn, .course-pill-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      border: none;
      background: transparent;
      color: #ffffff;
      font-size: 13px;
      font-weight: 700;
      padding: 10px 13px;
      cursor: pointer;
      white-space: nowrap;
      font-family: inherit;
    }
    .main-btn { padding-left: 16px; }
    .main-btn.busy { background: rgba(15, 23, 42, 0.25); }
    .main-btn.done { background: rgba(16, 185, 129, 0.32); }
    .course-pill-btn {
      border-left: 1px solid rgba(255, 255, 255, 0.24);
      background: rgba(255, 255, 255, 0.1);
      font-weight: 600;
    }
    .course-pill-btn:hover { background: rgba(255, 255, 255, 0.22); }
    .badge {
      background: rgba(255, 255, 255, 0.24);
      color: #ffffff;
      font-size: 11px;
      font-weight: 600;
      padding: 1px 7px;
      border-radius: 999px;
    }
    .toggle-btn {
      border: none;
      border-left: 1px solid rgba(255, 255, 255, 0.24);
      background: rgba(0, 0, 0, 0.12);
      color: #ffffff;
      padding: 0 11px;
      font-size: 13px;
      cursor: pointer;
      font-family: inherit;
    }
    .toggle-btn:hover { background: rgba(0, 0, 0, 0.24); }
    .drawer {
      position: absolute;
      right: 0;
      bottom: 52px;
      width: 404px;
      max-height: 76vh;
      display: flex;
      flex-direction: column;
      background: #ffffff;
      border-radius: 14px;
      border: 1px solid rgba(102, 8, 116, 0.18);
      box-shadow: 0 18px 46px rgba(15, 23, 42, 0.26);
      overflow: hidden;
    }
    .hidden { display: none !important; }
    .drawer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 11px 14px;
      background: linear-gradient(135deg, #660874 0%, #9333ea 100%);
      color: #ffffff;
    }
    .drawer-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 700;
      font-size: 14px;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #fde047;
      box-shadow: 0 0 8px rgba(253, 224, 71, 0.85);
    }
    .icon-btn {
      border: none;
      background: rgba(255, 255, 255, 0.18);
      color: #ffffff;
      width: 26px;
      height: 26px;
      border-radius: 8px;
      cursor: pointer;
      font-size: 13px;
    }
    .icon-btn:hover { background: rgba(255, 255, 255, 0.3); }
    .tabs {
      display: flex;
      background: #f5f3ff;
      border-bottom: 1px solid #ede9fe;
      padding: 4px;
      gap: 4px;
    }
    .tab-btn {
      flex: 1;
      border: none;
      background: transparent;
      color: #6b7280;
      font-size: 12.5px;
      font-weight: 600;
      padding: 7px 10px;
      border-radius: 8px;
      cursor: pointer;
      font-family: inherit;
    }
    .tab-btn.active {
      background: #ffffff;
      color: #660874;
      box-shadow: 0 1px 4px rgba(102, 8, 116, 0.14);
    }
    .drawer-body {
      padding: 12px 14px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .field { display: flex; flex-direction: column; gap: 4px; }
    .field label, .label { font-size: 12px; color: #6b7280; font-weight: 500; }
    .field input {
      width: 100%;
      padding: 7px 10px;
      border: 1px solid #d1d5db;
      border-radius: 8px;
      font-size: 12.5px;
      color: #111827;
      outline: none;
      background: #f9fafb;
      font-family: inherit;
    }
    .field input:focus { border-color: #7c3aed; background: #ffffff; }
    .row-between { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .select {
      padding: 5px 8px;
      border: 1px solid #d1d5db;
      border-radius: 8px;
      font-size: 12px;
      background: #ffffff;
      color: #111827;
      font-family: inherit;
    }
    .progress-wrap {
      padding: 8px 10px;
      border-radius: 10px;
      background: #f5f3ff;
      border: 1px solid #ddd6fe;
    }
    .progress-text { font-size: 12px; color: #5b21b6; margin-bottom: 6px; word-break: break-all; }
    .progress-text.done { color: #047857; }
    .progress-text.error { color: #b91c1c; }
    .progress-text.stopped { color: #b45309; }
    .progress-track { width: 100%; height: 6px; border-radius: 999px; background: #e5e7eb; overflow: hidden; }
    .progress-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #660874, #9333ea); transition: width 0.2s ease; }
    .progress-fill.done { background: #10b981; }
    .progress-fill.error { background: #ef4444; }
    .progress-fill.stopped { background: #f59e0b; }
    .tracks { display: flex; flex-direction: column; gap: 8px; }
    .empty {
      padding: 14px 12px;
      border-radius: 10px;
      background: #f9fafb;
      border: 1px dashed #d1d5db;
      color: #4b5563;
      font-size: 12.5px;
      text-align: center;
      line-height: 1.6;
    }
    .track {
      padding: 10px;
      border-radius: 10px;
      border: 1px solid #e5e7eb;
      background: #fafafa;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .track.recommended { border-color: #c4b5fd; background: #faf5ff; }
    .tags { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
    .tag {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 5px;
      font-weight: 600;
      background: #e5e7eb;
      color: #374151;
    }
    .tag.kind-mp3 { background: #dcfce7; color: #166534; }
    .tag.kind-m3u8 { background: #ede9fe; color: #5b21b6; }
    .tag.kind-m4a, .tag.kind-aac, .tag.kind-mp4 { background: #dbeafe; color: #1d4ed8; }
    .tag.rec { background: #660874; color: #ffffff; }
    .tag.st-done { background: #dcfce7; color: #15803d; }
    .tag.st-running { background: #ede9fe; color: #6d28d9; }
    .tag.st-error { background: #fee2e2; color: #b91c1c; }
    .tag.st-none { background: #f3f4f6; color: #9ca3af; }
    .url { font-size: 11.5px; color: #6b7280; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; }
    .act {
      border: 1px solid #d1d5db;
      background: #ffffff;
      color: #374151;
      border-radius: 7px;
      padding: 5px 9px;
      font-size: 12px;
      cursor: pointer;
      font-weight: 500;
      font-family: inherit;
    }
    .act:hover:not(:disabled) { border-color: #7c3aed; color: #660874; }
    .act.primary {
      border: none;
      background: linear-gradient(135deg, #660874, #8b2fc9);
      color: #ffffff;
      font-weight: 600;
    }
    .act.primary:hover:not(:disabled) { filter: brightness(1.08); color: #ffffff; }
    .act.danger {
      border: none;
      background: #dc2626;
      color: #ffffff;
      font-weight: 600;
    }
    .act.danger:hover:not(:disabled) { background: #b91c1c; color: #ffffff; }
    .act:disabled { opacity: 0.55; cursor: not-allowed; }
    .batch-cta-row {
      display: flex;
      gap: 8px;
    }
    .batch-cta-row .act { flex: 1; padding: 8px 10px; font-size: 12.5px; }
    .batch-tools {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 12px;
      color: #6b7280;
    }
    .link-btns { display: flex; gap: 8px; }
    .link-btn {
      border: none;
      background: transparent;
      color: #7c3aed;
      font-size: 12px;
      cursor: pointer;
      padding: 0;
      font-weight: 600;
      font-family: inherit;
    }
    .link-btn:hover { text-decoration: underline; }
    .lesson-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 250px;
      overflow-y: auto;
      padding-right: 2px;
    }
    .lesson-row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 9px;
      border-radius: 9px;
      border: 1px solid #e5e7eb;
      background: #ffffff;
    }
    .lesson-row.disabled {
      opacity: 0.6;
      background: #f9fafb;
    }
    .lesson-row input[type="checkbox"] {
      margin-top: 3px;
      accent-color: #660874;
      cursor: pointer;
    }
    .lesson-info {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .lesson-name {
      font-size: 12.5px;
      font-weight: 600;
      color: #1f2937;
      word-break: break-all;
    }
    .batch-tip {
      font-size: 11.5px;
      color: #6b7280;
      background: #f9fafb;
      border-radius: 8px;
      padding: 6px 8px;
      line-height: 1.5;
    }
    .drawer-footer {
      display: flex;
      gap: 8px;
      padding: 10px 14px;
      border-top: 1px solid #f3f4f6;
      background: #f9fafb;
    }
    .sub-btn {
      flex: 1;
      border: 1px solid #e5e7eb;
      background: #ffffff;
      color: #374151;
      border-radius: 8px;
      padding: 6px 8px;
      font-size: 12px;
      cursor: pointer;
      font-family: inherit;
    }
    .sub-btn:hover { border-color: #9333ea; color: #660874; }
    .toast {
      position: absolute;
      right: 0;
      bottom: 54px;
      max-width: 340px;
      padding: 8px 12px;
      border-radius: 8px;
      background: rgba(17, 24, 39, 0.94);
      color: #ffffff;
      font-size: 12px;
      opacity: 0;
      pointer-events: none;
      transform: translateY(6px);
      transition: opacity 0.18s ease, transform 0.18s ease;
      z-index: 10;
    }
    .toast.show { opacity: 1; transform: translateY(0); }
    .toast.error { background: rgba(185, 28, 28, 0.95); }
  `;

  function extractIdsFromPath() {
    const p = location.pathname;
    const r = p.match(/student-lesson-report\/(\d+)\/(\d+)/);
    if (r) return { classroomId: r[1], lessonId: r[2] };
    const c = p.match(/(?:studentLog|studentCards|classroom|lesson-list)\/(\d+)/i) || p.match(/\/course\/\d+\/(\d+)/i);
    return { classroomId: c ? c[1] : null, lessonId: null };
  }

  const initIds = extractIdsFromPath();
  let currentRoute = {
    url: location.href,
    classroomId: initIds.classroomId,
    lessonId: initIds.lessonId,
    isReplayPage: /student-lesson-report|playback|video-student|lesson-summary|replay/i.test(location.pathname),
    isCoursePage: /studentLog|studentCards|\/course\//i.test(location.pathname)
  };

  let state = {
    classroomId: initIds.classroomId,
    lessonId: initIds.lessonId,
    title: '',
    pageUrl: location.href,
    blobDetected: false,
    tracks: [],
    job: null,
    courseScan: null,
    batch: null
  };

  let drawerOpen = false;
  let activeTab = currentRoute.isCoursePage && !currentRoute.isReplayPage ? 'course' : 'single';
  let customTitleTouched = false;
  let customFolderTouched = false;
  let selectedBitrate = 128;
  let selectedLessonIds = new Set();
  let lastScanKey = '';
  let hostEl = null;
  let shadowRoot = null;

  function safeSend(msg) {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  function postToPage(type, payload = {}) {
    try {
      window.postMessage({ __hetangMp3Cmd: true, type, payload }, location.origin);
    } catch {
      try {
        window.postMessage({ __hetangMp3Cmd: true, type, payload }, '*');
      } catch {}
    }
  }

  function syncSelectedFromScan(scan) {
    if (!scan || scan.status !== 'done' || !Array.isArray(scan.lessons)) return;
    const key = `${scan.classroomId || ''}_${scan.lessons.length}_${scan.audioCount || 0}`;
    if (key === lastScanKey) return;
    lastScanKey = key;
    selectedLessonIds = new Set(scan.lessons.filter(l => l.hasAudio).map(l => l.id));
  }

  // 接收来自 page-hook.js (MAIN world) 的消息
  window.addEventListener('message', event => {
    if (!event.data || !event.data.__hetangMp3) return;
    const { type, payload } = event.data;

    if (type === 'ROUTE_CHANGED') {
      const prevLesson = currentRoute.lessonId;
      const prevClass = currentRoute.classroomId;
      currentRoute = { ...currentRoute, ...payload };
      if (payload.lessonId && prevLesson && payload.lessonId !== prevLesson) {
        customTitleTouched = false;
      }
      if (payload.classroomId && prevClass && String(payload.classroomId) !== String(prevClass)) {
        customFolderTouched = false;
        lastScanKey = '';
      }
      if (payload.title && !state.title) state.title = payload.title;
      safeSend({ type: 'PAGE_ROUTE_CHANGED', payload }).then(resp => {
        if (resp && resp.state) {
          state = resp.state;
          syncSelectedFromScan(state.courseScan);
          render();
        }
      });
      render();
    } else if (type === 'TITLE_UPDATED') {
      if (payload?.title) state.title = payload.title;
      safeSend({ type: 'PAGE_TITLE_UPDATED', payload });
      render();
    } else if (type === 'BLOB_DETECTED') {
      state.blobDetected = true;
      safeSend({ type: 'PAGE_BLOB_DETECTED', payload });
      render();
    } else if (type === 'MEDIA_FOUND') {
      safeSend({ type: 'PAGE_MEDIA_FOUND', payload });
    } else if (type === 'COURSE_SCAN_PROGRESS') {
      safeSend({ type: 'PAGE_COURSE_SCAN_PROGRESS', payload });
    } else if (type === 'COURSE_SCAN_DONE') {
      safeSend({ type: 'PAGE_COURSE_SCAN_DONE', payload });
    }
  });

  // 接收来自 background.js 的状态推送与指令
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return false;
    if (msg.type === 'STATE_UPDATE' && msg.state) {
      state = msg.state;
      syncSelectedFromScan(state.courseScan);
      render();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'DO_PROBE') {
      postToPage('PROBE_NOW');
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'DO_MUTED_PLAY') {
      postToPage('TRIGGER_MUTED_PLAY');
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === 'DO_SCAN_COURSE') {
      postToPage('SCAN_COURSE', msg.payload || {});
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  function formatSize(bytes) {
    if (!bytes || !Number.isFinite(bytes)) return '';
    return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1024).toFixed(0)} KB`;
  }

  function formatSource(src) {
    const map = {
      'api-replay': '回放接口',
      'api-lesson-info': '课堂接口',
      'dom-media': '播放器',
      'dom-source': '播放器',
      'webRequest': '网络嗅探',
      'webRequest-headers': '响应头嗅探',
      'fetch-json': 'API拦截',
      'xhr-json': 'API拦截',
      'fetch-direct': '流请求',
      'xhr-direct': '流请求',
      'perf-resource': '资源监听'
    };
    return map[src] || src || '嗅探';
  }

  function formatKindBadge(kind) {
    if (kind === 'mp3') return 'MP3直链';
    if (kind === 'm3u8') return 'M3U8→MP3';
    if (kind === 'm4a') return 'M4A→MP3';
    if (kind === 'aac') return 'AAC→MP3';
    if (kind === 'mp4') return 'MP4→MP3';
    return (kind || 'AUDIO').toUpperCase();
  }

  function sanitizeFilename(name) {
    return (name || '荷塘雨课堂回放').replace(/[\\/:*?"<>|\r\n\t]+/g, '_').trim().slice(0, 110) || '荷塘雨课堂回放';
  }

  function buildFfmpegCommand(track, title) {
    const out = `${sanitizeFilename(title)}.mp3`;
    const ref = track.referer || location.href || 'https://pro.yuketang.cn/';
    return `ffmpeg -headers "Referer: ${ref}\\r\\n" -i "${track.url}" -vn -c:a libmp3lame -b:a ${selectedBitrate}k "${out}"`;
  }

  function getTitleInputValue() {
    const input = shadowRoot?.querySelector('#ht-mp3-filename');
    if (input && input.value.trim()) return input.value.trim();
    return state.title || (state.lessonId ? `荷塘雨课堂回放_${state.lessonId}` : '荷塘雨课堂回放');
  }

  function getFolderInputValue() {
    const input = shadowRoot?.querySelector('#ht-mp3-folder');
    if (input && input.value.trim()) return input.value.trim();
    return state.courseScan?.courseName || (state.classroomId ? `荷塘课程_${state.classroomId}` : '荷塘雨课堂整门课');
  }

  function showToast(text, isError = false) {
    const toast = shadowRoot?.querySelector('#ht-mp3-toast');
    if (!toast) return;
    toast.textContent = text;
    toast.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      toast.className = 'toast';
    }, 3600);
  }

  async function triggerExport(track, mode = 'mp3') {
    const resp = await safeSend({
      type: 'EXPORT_TRACK',
      payload: {
        url: track.url,
        kind: track.kind,
        mode,
        filename: getTitleInputValue(),
        bitrate: selectedBitrate,
        referer: track.referer
      }
    });
    if (resp && !resp.ok && resp.error) {
      showToast(resp.error, true);
    }
  }

  async function triggerCourseScan() {
    const cid = currentRoute.classroomId || state.classroomId;
    await safeSend({ type: 'TRIGGER_COURSE_SCAN', payload: { classroomId: cid } });
  }

  async function startBatchExport() {
    const lessons = state.courseScan?.lessons || [];
    const chosen = lessons.filter(l => l.hasAudio && selectedLessonIds.has(l.id));
    if (chosen.length === 0) {
      showToast('请至少勾选 1 节有回放音频的课次', true);
      return;
    }
    const resp = await safeSend({
      type: 'START_BATCH_EXPORT',
      payload: {
        items: chosen,
        folderName: getFolderInputValue(),
        bitrate: selectedBitrate
      }
    });
    if (resp && !resp.ok && resp.error) {
      showToast(resp.error, true);
    } else {
      showToast(`开始批量导出 ${chosen.length} 节 MP3，请保持当前标签页开启`);
    }
  }

  function ensureMounted() {
    const container = document.documentElement || document.body;
    if (!container) return;
    if (hostEl && container.contains(hostEl)) return;

    // 清理扩展热重载前遗留的旧版悬浮节点
    const stale = document.getElementById('ht-mp3-shadow-host');
    if (stale) stale.remove();

    hostEl = document.createElement('div');
    hostEl.id = 'ht-mp3-shadow-host';
    shadowRoot = hostEl.attachShadow({ mode: 'open' });
    shadowRoot.innerHTML = `
      <style>${SHADOW_CSS}</style>
      <div id="ht-mp3-toast" class="toast"></div>
      <div id="ht-mp3-drawer" class="drawer hidden">
        <div class="drawer-header">
          <div class="drawer-title">
            <span class="dot"></span>
            <span>荷塘雨课堂导出 MP3</span>
          </div>
          <button id="ht-mp3-close" class="icon-btn" title="收起">✕</button>
        </div>
        <div class="tabs">
          <button id="ht-tab-single" class="tab-btn active">当前回放</button>
          <button id="ht-tab-course" class="tab-btn">整门课批量</button>
        </div>

        <!-- Tab 1: 当前回放 -->
        <div id="ht-panel-single" class="drawer-body">
          <div class="field">
            <label for="ht-mp3-filename">导出文件名</label>
            <input id="ht-mp3-filename" type="text" placeholder="自动识别课程标题..." />
          </div>
          <div class="row-between">
            <span class="label">转码码率</span>
            <select id="ht-mp3-bitrate" class="select">
              <option value="64">64 kbps（人声省空间）</option>
              <option value="128" selected>128 kbps（推荐）</option>
              <option value="192">192 kbps（高音质）</option>
            </select>
          </div>
          <div id="ht-mp3-progress-wrap" class="progress-wrap hidden">
            <div class="progress-text" id="ht-mp3-progress-text"></div>
            <div class="progress-track">
              <div class="progress-fill" id="ht-mp3-progress-fill"></div>
            </div>
          </div>
          <div id="ht-mp3-tracks" class="tracks"></div>
        </div>

        <!-- Tab 2: 整门课批量 -->
        <div id="ht-panel-course" class="drawer-body hidden">
          <div class="field">
            <label for="ht-mp3-folder">保存子文件夹（位于 Chrome 下载目录下）</label>
            <input id="ht-mp3-folder" type="text" placeholder="自动识别课程名称..." />
          </div>
          <div id="ht-batch-progress-wrap" class="progress-wrap hidden">
            <div class="progress-text" id="ht-batch-progress-text"></div>
            <div class="progress-track">
              <div class="progress-fill" id="ht-batch-progress-fill"></div>
            </div>
          </div>
          <div class="batch-cta-row">
            <button id="ht-btn-scan-course" class="act">扫描整门课</button>
            <button id="ht-btn-batch-start" class="act primary">一键导出整门课 MP3</button>
            <button id="ht-btn-batch-stop" class="act danger hidden">停止导出</button>
          </div>
          <div id="ht-batch-tools" class="batch-tools hidden">
            <span id="ht-batch-summary"></span>
            <div class="link-btns">
              <button id="ht-btn-select-all" class="link-btn">全选</button>
              <button id="ht-btn-select-none" class="link-btn">全不选</button>
            </div>
          </div>
          <div id="ht-lesson-list" class="lesson-list"></div>
          <div class="batch-tip">
            提示：会按课次顺序自动编号保存为 <code>下载/课程名/01_课次名.mp3</code>。如 Chrome 弹出另存为窗口，建议在 Chrome 设置中关闭「下载前询问每个文件的保存位置」。
          </div>
        </div>

        <div id="ht-footer-single" class="drawer-footer">
          <button id="ht-mp3-btn-probe" class="sub-btn">重新嗅探</button>
          <button id="ht-mp3-btn-play" class="sub-btn">静音试播捕获</button>
          <button id="ht-mp3-btn-clear" class="sub-btn">清空</button>
        </div>
      </div>

      <div id="ht-mp3-pill" class="pill">
        <button id="ht-mp3-main-btn" class="main-btn">
          <span>⬇</span>
          <span id="ht-mp3-main-label">导出 MP3</span>
          <span id="ht-mp3-badge" class="badge hidden"></span>
        </button>
        <button id="ht-mp3-course-btn" class="course-pill-btn" title="扫描并一键导出整门课所有回放 MP3">整门课</button>
        <button id="ht-mp3-toggle-btn" class="toggle-btn" title="展开详情">▾</button>
      </div>
    `;

    container.appendChild(hostEl);

    shadowRoot.querySelector('#ht-mp3-filename').addEventListener('input', () => {
      customTitleTouched = true;
    });

    shadowRoot.querySelector('#ht-mp3-folder').addEventListener('input', () => {
      customFolderTouched = true;
    });

    const bitrateSel = shadowRoot.querySelector('#ht-mp3-bitrate');
    bitrateSel.addEventListener('change', () => {
      selectedBitrate = parseInt(bitrateSel.value, 10) || 128;
    });

    shadowRoot.querySelector('#ht-mp3-close').addEventListener('click', () => {
      drawerOpen = false;
      render();
    });

    shadowRoot.querySelector('#ht-tab-single').addEventListener('click', () => {
      activeTab = 'single';
      render();
    });

    shadowRoot.querySelector('#ht-tab-course').addEventListener('click', () => {
      activeTab = 'course';
      if (!state.courseScan || state.courseScan.status === 'error') {
        triggerCourseScan();
      }
      render();
    });

    shadowRoot.querySelector('#ht-mp3-course-btn').addEventListener('click', () => {
      drawerOpen = true;
      activeTab = 'course';
      if (!state.courseScan || state.courseScan.status === 'error') {
        triggerCourseScan();
      }
      render();
    });

    shadowRoot.querySelector('#ht-mp3-toggle-btn').addEventListener('click', () => {
      drawerOpen = !drawerOpen;
      if (drawerOpen && activeTab === 'single') postToPage('PROBE_NOW');
      render();
    });

    shadowRoot.querySelector('#ht-mp3-main-btn').addEventListener('click', async () => {
      if (state.batch && state.batch.status === 'running') {
        drawerOpen = true;
        activeTab = 'course';
        render();
        return;
      }
      if (state.job && state.job.status === 'running') {
        drawerOpen = true;
        activeTab = 'single';
        render();
        return;
      }

      if (state.tracks && state.tracks.length > 0) {
        drawerOpen = true;
        activeTab = 'single';
        render();
        await triggerExport(state.tracks[0], 'mp3');
        return;
      }

      // 若在课程主页（无当前回放），直接进入整门课扫描
      if (currentRoute.isCoursePage && !currentRoute.isReplayPage) {
        drawerOpen = true;
        activeTab = 'course';
        triggerCourseScan();
        render();
        return;
      }

      postToPage('PROBE_NOW');
      showToast('正在嗅探音频源，若未捕获请点一下 ▶ 播放键');
      drawerOpen = true;
      activeTab = 'single';
      render();
    });

    shadowRoot.querySelector('#ht-mp3-btn-probe').addEventListener('click', () => {
      postToPage('PROBE_NOW');
      showToast('已触发重新嗅探...');
    });

    shadowRoot.querySelector('#ht-mp3-btn-play').addEventListener('click', () => {
      postToPage('TRIGGER_MUTED_PLAY');
      showToast('正在静音试播以触发音频流加载...');
    });

    shadowRoot.querySelector('#ht-mp3-btn-clear').addEventListener('click', async () => {
      await safeSend({ type: 'CLEAR_TRACKS' });
    });

    shadowRoot.querySelector('#ht-btn-scan-course').addEventListener('click', () => {
      lastScanKey = '';
      triggerCourseScan();
    });

    shadowRoot.querySelector('#ht-btn-batch-start').addEventListener('click', () => {
      if (!state.courseScan || state.courseScan.status !== 'done') {
        triggerCourseScan();
        showToast('先扫描整门课课次，扫描完后再点一键导出');
        return;
      }
      startBatchExport();
    });

    shadowRoot.querySelector('#ht-btn-batch-stop').addEventListener('click', async () => {
      await safeSend({ type: 'STOP_BATCH_EXPORT' });
      showToast('已发送停止请求...');
    });

    shadowRoot.querySelector('#ht-btn-select-all').addEventListener('click', () => {
      const lessons = state.courseScan?.lessons || [];
      selectedLessonIds = new Set(lessons.filter(l => l.hasAudio).map(l => l.id));
      renderCoursePanel();
    });

    shadowRoot.querySelector('#ht-btn-select-none').addEventListener('click', () => {
      selectedLessonIds.clear();
      renderCoursePanel();
    });
  }

  function shouldShowWidget() {
    if (/student-lesson-report|playback|video-student|lesson-summary|replay|studentLog|studentCards|\/course\//i.test(location.pathname)) return true;
    if (currentRoute.isReplayPage || currentRoute.isCoursePage) return true;
    if (state.tracks && state.tracks.length > 0) return true;
    if (state.job && state.job.status === 'running') return true;
    if (state.batch && state.batch.status === 'running') return true;
    if (document.querySelector('audio, video')) return true;
    return false;
  }

  function renderCoursePanel() {
    if (!shadowRoot) return;
    const folderInput = shadowRoot.querySelector('#ht-mp3-folder');
    const progWrap = shadowRoot.querySelector('#ht-batch-progress-wrap');
    const progText = shadowRoot.querySelector('#ht-batch-progress-text');
    const progFill = shadowRoot.querySelector('#ht-batch-progress-fill');
    const btnScan = shadowRoot.querySelector('#ht-btn-scan-course');
    const btnStart = shadowRoot.querySelector('#ht-btn-batch-start');
    const btnStop = shadowRoot.querySelector('#ht-btn-batch-stop');
    const tools = shadowRoot.querySelector('#ht-batch-tools');
    const summary = shadowRoot.querySelector('#ht-batch-summary');
    const listEl = shadowRoot.querySelector('#ht-lesson-list');

    const prevScroll = listEl.scrollTop;
    const scan = state.courseScan;
    const batch = state.batch;
    const isScanning = scan && scan.status === 'scanning';
    const isRunning = batch && batch.status === 'running';

    if (!customFolderTouched && scan?.courseName) {
      folderInput.value = scan.courseName;
    }

    // 进度条优先展示批量导出进度，其次展示扫描进度
    if (batch && batch.status && batch.status !== 'idle') {
      progWrap.classList.remove('hidden');
      progText.textContent = batch.currentStage || '';
      progText.className = 'progress-text ' + batch.status;
      const overallPct = batch.status === 'done'
        ? 100
        : batch.total > 0
          ? Math.round(((batch.done + batch.failed + (batch.currentPercent || 0) / 100) / batch.total) * 100)
          : 0;
      progFill.style.width = `${Math.min(100, overallPct)}%`;
      progFill.className = 'progress-fill ' + batch.status;
    } else if (scan && (scan.status === 'scanning' || scan.status === 'error')) {
      progWrap.classList.remove('hidden');
      progText.textContent = scan.stage || scan.error || '';
      progText.className = 'progress-text ' + (scan.status === 'error' ? 'error' : '');
      const pct = scan.total > 0 ? Math.round((scan.done / scan.total) * 100) : 15;
      progFill.style.width = `${scan.status === 'error' ? 100 : pct}%`;
      progFill.className = 'progress-fill ' + (scan.status === 'error' ? 'error' : '');
    } else {
      progWrap.classList.add('hidden');
    }

    btnScan.disabled = Boolean(isScanning || isRunning);
    btnScan.textContent = isScanning ? '扫描中...' : '重新扫描';

    const lessons = scan?.lessons || [];
    const selectedCount = lessons.filter(l => l.hasAudio && selectedLessonIds.has(l.id)).length;

    if (isRunning) {
      btnStart.classList.add('hidden');
      btnStop.classList.remove('hidden');
    } else {
      btnStop.classList.add('hidden');
      btnStart.classList.remove('hidden');
      btnStart.disabled = Boolean(isScanning || (scan?.status === 'done' && selectedCount === 0));
      btnStart.textContent = scan?.status === 'done'
        ? `一键导出已选 ${selectedCount} 节 MP3`
        : '一键导出整门课 MP3';
    }

    listEl.innerHTML = '';
    if (!scan || scan.status === 'idle') {
      tools.classList.add('hidden');
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = '点击「扫描整门课」，自动获取本课程所有课次的回放音频列表。';
      listEl.appendChild(empty);
      return;
    }

    if (scan.status === 'scanning' && lessons.length === 0) {
      tools.classList.add('hidden');
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = scan.stage || '正在获取本课程的历史课堂列表...';
      listEl.appendChild(empty);
      return;
    }

    if (scan.status === 'error') {
      tools.classList.add('hidden');
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = scan.error || '扫描失败，请确认已登录并进入具体课程页面。';
      listEl.appendChild(empty);
      return;
    }

    tools.classList.remove('hidden');
    summary.textContent = `共 ${scan.totalLessons || lessons.length} 讲 · 可导出 ${scan.audioCount || 0} 节 · 已选 ${selectedCount} 节`;

    const padW = Math.max(2, String(lessons.length).length);
    for (const lesson of lessons) {
      const row = document.createElement('label');
      row.className = 'lesson-row' + (lesson.hasAudio ? '' : ' disabled');

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.disabled = !lesson.hasAudio || isRunning;
      cb.checked = lesson.hasAudio && selectedLessonIds.has(lesson.id);
      cb.addEventListener('change', () => {
        if (cb.checked) selectedLessonIds.add(lesson.id);
        else selectedLessonIds.delete(lesson.id);
        renderCoursePanel();
      });
      row.appendChild(cb);

      const info = document.createElement('div');
      info.className = 'lesson-info';

      const nameEl = document.createElement('div');
      nameEl.className = 'lesson-name';
      nameEl.textContent = `${String(lesson.index).padStart(padW, '0')}. ${lesson.title}`;
      info.appendChild(nameEl);

      const tags = document.createElement('div');
      tags.className = 'tags';

      if (lesson.hasAudio) {
        const kTag = document.createElement('span');
        kTag.className = 'tag kind-' + (lesson.kind || 'other');
        kTag.textContent = formatKindBadge(lesson.kind);
        tags.appendChild(kTag);
      } else {
        const noTag = document.createElement('span');
        noTag.className = 'tag st-none';
        noTag.textContent = '无回放音频';
        tags.appendChild(noTag);
      }

      const itemSt = batch?.itemStatuses?.[lesson.id];
      if (itemSt) {
        const stTag = document.createElement('span');
        stTag.className = 'tag ' + (
          itemSt.status === 'done' ? 'st-done'
            : itemSt.status === 'running' ? 'st-running'
              : itemSt.status === 'error' ? 'st-error'
                : 'st-none'
        );
        stTag.textContent = itemSt.status === 'done'
          ? '✓ 已保存'
          : itemSt.status === 'running'
            ? `${itemSt.percent || 0}%`
            : itemSt.status === 'error'
              ? '✕ 失败'
              : itemSt.stage || '等待中';
        if (itemSt.error) stTag.title = itemSt.error;
        tags.appendChild(stTag);
      }

      info.appendChild(tags);
      row.appendChild(info);
      listEl.appendChild(row);
    }

    listEl.scrollTop = prevScroll;
  }

  function render() {
    ensureMounted();
    if (!hostEl || !shadowRoot) return;

    const visible = shouldShowWidget();
    hostEl.style.display = visible ? 'block' : 'none';
    if (!visible) return;

    const mainBtn = shadowRoot.querySelector('#ht-mp3-main-btn');
    const mainLabel = shadowRoot.querySelector('#ht-mp3-main-label');
    const badge = shadowRoot.querySelector('#ht-mp3-badge');
    const drawer = shadowRoot.querySelector('#ht-mp3-drawer');
    const tabSingle = shadowRoot.querySelector('#ht-tab-single');
    const tabCourse = shadowRoot.querySelector('#ht-tab-course');
    const panelSingle = shadowRoot.querySelector('#ht-panel-single');
    const panelCourse = shadowRoot.querySelector('#ht-panel-course');
    const footerSingle = shadowRoot.querySelector('#ht-footer-single');
    const filenameInput = shadowRoot.querySelector('#ht-mp3-filename');
    const progWrap = shadowRoot.querySelector('#ht-mp3-progress-wrap');
    const progText = shadowRoot.querySelector('#ht-mp3-progress-text');
    const progFill = shadowRoot.querySelector('#ht-mp3-progress-fill');
    const tracksEl = shadowRoot.querySelector('#ht-mp3-tracks');

    if (!customTitleTouched && state.title) {
      filenameInput.value = state.title;
    }

    const best = state.tracks && state.tracks[0];
    const job = state.job;
    const batch = state.batch;

    if (batch && batch.status === 'running') {
      mainBtn.classList.add('busy');
      mainBtn.classList.remove('done');
      mainLabel.textContent = `批量 ${batch.done}/${batch.total}`;
      badge.classList.add('hidden');
    } else if (job && job.status === 'running') {
      mainBtn.classList.add('busy');
      mainBtn.classList.remove('done');
      mainLabel.textContent = `导出中 ${job.percent || 0}%`;
      badge.classList.add('hidden');
    } else if (job && job.status === 'done') {
      mainBtn.classList.remove('busy');
      mainBtn.classList.add('done');
      mainLabel.textContent = '导出 MP3';
      if (best) {
        badge.textContent = formatKindBadge(best.kind);
        badge.classList.remove('hidden');
      }
    } else {
      mainBtn.classList.remove('busy', 'done');
      mainLabel.textContent = '导出 MP3';
      if (best) {
        badge.textContent = formatKindBadge(best.kind);
        badge.classList.remove('hidden');
      } else {
        badge.textContent = currentRoute.isCoursePage && !currentRoute.isReplayPage ? '课程页' : '待嗅探';
        badge.classList.remove('hidden');
      }
    }

    drawer.classList.toggle('hidden', !drawerOpen);
    tabSingle.classList.toggle('active', activeTab === 'single');
    tabCourse.classList.toggle('active', activeTab === 'course');
    panelSingle.classList.toggle('hidden', activeTab !== 'single');
    footerSingle.classList.toggle('hidden', activeTab !== 'single');
    panelCourse.classList.toggle('hidden', activeTab !== 'course');

    if (activeTab === 'course') {
      renderCoursePanel();
      return;
    }

    if (job && (job.status === 'running' || job.status === 'done' || job.status === 'error')) {
      progWrap.classList.remove('hidden');
      progText.textContent = job.stage || '';
      progText.className = 'progress-text ' + (job.status || '');
      progFill.style.width = `${job.status === 'done' ? 100 : (job.percent || 0)}%`;
      progFill.className = 'progress-fill ' + (job.status || '');
    } else {
      progWrap.classList.add('hidden');
    }

    tracksEl.innerHTML = '';
    if (!state.tracks || state.tracks.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.innerHTML = state.blobDetected
        ? '已检测到流媒体播放器，但尚未捕获真实源地址。<br/>请点击页面播放器的 <b>▶ 播放键</b>（1 秒后可暂停），或点击下方「静音试播捕获」。'
        : '暂未捕获到单节回放音频源。<br/>请先点击页面播放器的 <b>▶ 播放键</b>（播 1 秒即可暂停），或切换到上方 <b>「整门课批量」</b> 一键扫描全课程。';
      tracksEl.appendChild(empty);
      return;
    }

    state.tracks.slice(0, 8).forEach((track, idx) => {
      const item = document.createElement('div');
      item.className = 'track' + (idx === 0 ? ' recommended' : '');

      const leftTags = document.createElement('div');
      leftTags.className = 'tags';

      const kindTag = document.createElement('span');
      kindTag.className = 'tag kind-' + (track.kind || 'other');
      kindTag.textContent = formatKindBadge(track.kind);
      leftTags.appendChild(kindTag);

      const srcTag = document.createElement('span');
      srcTag.className = 'tag';
      srcTag.textContent = formatSource(track.source);
      leftTags.appendChild(srcTag);

      if (track.sizeBytes) {
        const sizeTag = document.createElement('span');
        sizeTag.className = 'tag';
        sizeTag.textContent = formatSize(track.sizeBytes);
        leftTags.appendChild(sizeTag);
      }

      if (idx === 0) {
        const recTag = document.createElement('span');
        recTag.className = 'tag rec';
        recTag.textContent = '推荐';
        leftTags.appendChild(recTag);
      }
      item.appendChild(leftTags);

      const urlLine = document.createElement('div');
      urlLine.className = 'url';
      urlLine.title = track.url;
      try {
        const u = new URL(track.url);
        urlLine.textContent = u.hostname + u.pathname;
      } catch {
        urlLine.textContent = track.url.slice(0, 72);
      }
      item.appendChild(urlLine);

      const actions = document.createElement('div');
      actions.className = 'actions';

      const btnMp3 = document.createElement('button');
      btnMp3.className = 'act primary';
      btnMp3.textContent = track.kind === 'mp3' ? '直接下载 MP3' : '导出 MP3';
      btnMp3.disabled = Boolean((job && job.status === 'running') || (batch && batch.status === 'running'));
      btnMp3.addEventListener('click', () => triggerExport(track, 'mp3'));
      actions.appendChild(btnMp3);

      if (track.kind !== 'mp3' && track.kind !== 'm3u8') {
        const btnRaw = document.createElement('button');
        btnRaw.className = 'act';
        btnRaw.textContent = '原文件';
        btnRaw.disabled = Boolean((job && job.status === 'running') || (batch && batch.status === 'running'));
        btnRaw.addEventListener('click', () => triggerExport(track, 'raw'));
        actions.appendChild(btnRaw);
      }

      const btnFfmpeg = document.createElement('button');
      btnFfmpeg.className = 'act';
      btnFfmpeg.textContent = 'FFmpeg';
      btnFfmpeg.title = '复制本地 FFmpeg 一键转 MP3 命令';
      btnFfmpeg.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(buildFfmpegCommand(track, getTitleInputValue()));
          showToast('已复制 FFmpeg 命令，粘贴到终端即可转 MP3');
        } catch {
          showToast('复制失败，请检查剪贴板权限', true);
        }
      });
      actions.appendChild(btnFfmpeg);

      const btnCopy = document.createElement('button');
      btnCopy.className = 'act';
      btnCopy.textContent = '复制链接';
      btnCopy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(track.url);
          showToast('已复制媒体直链');
        } catch {
          showToast('复制失败', true);
        }
      });
      actions.appendChild(btnCopy);

      item.appendChild(actions);
      tracksEl.appendChild(item);
    });
  }

  function boot() {
    render();
    safeSend({ type: 'GET_STATE' }).then(resp => {
      if (resp && resp.state) {
        state = resp.state;
        syncSelectedFromScan(state.courseScan);
        render();
      }
    });
    postToPage('SYNC_REQUEST');
    setInterval(render, 2000);
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
