// popup.js - 工具栏弹窗逻辑（支持当前回放导出 + 整门课批量导出 MP3）
(() => {
  let activeTab = null;
  let state = null;
  let currentView = 'single';
  let filenameTouched = false;
  let folderTouched = false;
  let selectedLessonIds = new Set();
  let lastScanKey = '';

  const tabStatusEl = document.getElementById('tab-status');
  const yuketangPanel = document.getElementById('yuketang-panel');
  const notYuketangPanel = document.getElementById('not-yuketang-panel');
  const tabSingleBtn = document.getElementById('tab-single');
  const tabCourseBtn = document.getElementById('tab-course');
  const viewSingle = document.getElementById('view-single');
  const viewCourse = document.getElementById('view-course');

  const filenameInput = document.getElementById('filename-input');
  const bitrateSelect = document.getElementById('bitrate-select');
  const progressBox = document.getElementById('progress-box');
  const progressText = document.getElementById('progress-text');
  const progressFill = document.getElementById('progress-fill');
  const tracksContainer = document.getElementById('tracks-container');

  const folderInput = document.getElementById('folder-input');
  const batchProgressBox = document.getElementById('batch-progress-box');
  const batchProgressText = document.getElementById('batch-progress-text');
  const batchProgressFill = document.getElementById('batch-progress-fill');
  const btnScanCourse = document.getElementById('btn-scan-course');
  const btnBatchStart = document.getElementById('btn-batch-start');
  const btnBatchStop = document.getElementById('btn-batch-stop');
  const batchTools = document.getElementById('batch-tools');
  const batchSummary = document.getElementById('batch-summary');
  const lessonsContainer = document.getElementById('lessons-container');

  const manualUrlInput = document.getElementById('manual-url');
  const toastEl = document.getElementById('popup-toast');

  function showToast(msg, isError = false) {
    toastEl.textContent = msg;
    toastEl.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastEl._timer);
    toastEl._timer = setTimeout(() => {
      toastEl.className = 'toast';
    }, 3200);
  }

  function formatSize(bytes) {
    if (!bytes || !Number.isFinite(bytes)) return '';
    return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${(bytes / 1024).toFixed(0)} KB`;
  }

  function formatKind(kind) {
    if (kind === 'mp3') return 'MP3直链';
    if (kind === 'm3u8') return 'M3U8→MP3';
    if (kind === 'm4a') return 'M4A→MP3';
    if (kind === 'aac') return 'AAC→MP3';
    if (kind === 'mp4') return 'MP4→MP3';
    return (kind || 'AUDIO').toUpperCase();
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

  function sanitizeFilename(name) {
    return (name || '荷塘雨课堂回放').replace(/[\\/:*?"<>|\r\n\t]+/g, '_').trim().slice(0, 110) || '荷塘雨课堂回放';
  }

  function getFilename() {
    const val = filenameInput.value.trim();
    if (val) return val;
    if (state?.title) return state.title;
    if (state?.lessonId) return `荷塘雨课堂回放_${state.lessonId}`;
    return '荷塘雨课堂回放';
  }

  function getFolderName() {
    const val = folderInput.value.trim();
    if (val) return val;
    return state?.courseScan?.courseName || (state?.classroomId ? `荷塘课程_${state.classroomId}` : '荷塘雨课堂整门课');
  }

  function getBitrate() {
    return parseInt(bitrateSelect.value, 10) || 128;
  }

  function syncSelectedFromScan(scan) {
    if (!scan || scan.status !== 'done' || !Array.isArray(scan.lessons)) return;
    const key = `${scan.classroomId || ''}_${scan.lessons.length}_${scan.audioCount || 0}`;
    if (key === lastScanKey) return;
    lastScanKey = key;
    selectedLessonIds = new Set(scan.lessons.filter(l => l.hasAudio).map(l => l.id));
  }

  async function exportTrack(track, mode = 'mp3') {
    if (!activeTab) return;
    const resp = await chrome.runtime.sendMessage({
      type: 'EXPORT_TRACK',
      tabId: activeTab.id,
      payload: {
        url: track.url,
        kind: track.kind,
        mode,
        filename: getFilename(),
        bitrate: getBitrate(),
        referer: track.referer || activeTab.url || 'https://pro.yuketang.cn/'
      }
    });
    if (resp && !resp.ok && resp.error) {
      showToast(resp.error, true);
    }
  }

  async function triggerCourseScan() {
    if (!activeTab) return;
    await chrome.runtime.sendMessage({
      type: 'TRIGGER_COURSE_SCAN',
      tabId: activeTab.id,
      payload: { classroomId: state?.classroomId || null }
    });
  }

  async function startBatchExport() {
    if (!activeTab) return;
    const lessons = state?.courseScan?.lessons || [];
    const chosen = lessons.filter(l => l.hasAudio && selectedLessonIds.has(l.id));
    if (chosen.length === 0) {
      showToast('请至少勾选 1 节有回放音频的课次', true);
      return;
    }
    const resp = await chrome.runtime.sendMessage({
      type: 'START_BATCH_EXPORT',
      tabId: activeTab.id,
      payload: {
        items: chosen,
        folderName: getFolderName(),
        bitrate: getBitrate()
      }
    });
    if (resp && !resp.ok && resp.error) {
      showToast(resp.error, true);
    } else {
      showToast(`已开始导出 ${chosen.length} 节 MP3`);
    }
  }

  function renderCourseView() {
    const prevScroll = lessonsContainer.scrollTop;
    const scan = state?.courseScan;
    const batch = state?.batch;
    const isScanning = scan && scan.status === 'scanning';
    const isRunning = batch && batch.status === 'running';

    if (!folderTouched && scan?.courseName) {
      folderInput.value = scan.courseName;
    }

    if (batch && batch.status && batch.status !== 'idle') {
      batchProgressBox.classList.remove('hidden');
      batchProgressText.textContent = batch.currentStage || '';
      batchProgressText.className = 'progress-text ' + batch.status;
      const pct = batch.status === 'done'
        ? 100
        : batch.total > 0
          ? Math.round(((batch.done + batch.failed + (batch.currentPercent || 0) / 100) / batch.total) * 100)
          : 0;
      batchProgressFill.style.width = `${Math.min(100, pct)}%`;
      batchProgressFill.className = 'progress-fill ' + batch.status;
    } else if (scan && (scan.status === 'scanning' || scan.status === 'error')) {
      batchProgressBox.classList.remove('hidden');
      batchProgressText.textContent = scan.stage || scan.error || '';
      batchProgressText.className = 'progress-text ' + (scan.status === 'error' ? 'error' : '');
      const pct = scan.total > 0 ? Math.round((scan.done / scan.total) * 100) : 15;
      batchProgressFill.style.width = `${scan.status === 'error' ? 100 : pct}%`;
      batchProgressFill.className = 'progress-fill ' + (scan.status === 'error' ? 'error' : '');
    } else {
      batchProgressBox.classList.add('hidden');
    }

    btnScanCourse.disabled = Boolean(isScanning || isRunning);
    btnScanCourse.textContent = isScanning ? '扫描中...' : '重新扫描';

    const lessons = scan?.lessons || [];
    const selectedCount = lessons.filter(l => l.hasAudio && selectedLessonIds.has(l.id)).length;

    if (isRunning) {
      btnBatchStart.classList.add('hidden');
      btnBatchStop.classList.remove('hidden');
    } else {
      btnBatchStop.classList.add('hidden');
      btnBatchStart.classList.remove('hidden');
      btnBatchStart.disabled = Boolean(isScanning || (scan?.status === 'done' && selectedCount === 0));
      btnBatchStart.textContent = scan?.status === 'done'
        ? `一键导出已选 ${selectedCount} 节 MP3`
        : '一键导出整门课 MP3';
    }

    lessonsContainer.innerHTML = '';
    if (!scan || scan.status === 'idle') {
      batchTools.classList.add('hidden');
      const card = document.createElement('div');
      card.className = 'empty-card';
      card.textContent = '点击「扫描整门课」获取本课程所有课次的回放音频。';
      lessonsContainer.appendChild(card);
      return;
    }

    if (scan.status === 'scanning' && lessons.length === 0) {
      batchTools.classList.add('hidden');
      const card = document.createElement('div');
      card.className = 'empty-card';
      card.textContent = scan.stage || '正在获取本课程历史课堂列表...';
      lessonsContainer.appendChild(card);
      return;
    }

    if (scan.status === 'error') {
      batchTools.classList.add('hidden');
      const card = document.createElement('div');
      card.className = 'empty-card';
      card.textContent = scan.error || '扫描失败，请确认已登录并位于具体课程或回放页面。';
      lessonsContainer.appendChild(card);
      return;
    }

    batchTools.classList.remove('hidden');
    batchSummary.textContent = `共 ${scan.totalLessons || lessons.length} 讲 · 可导出 ${scan.audioCount || 0} 节 · 已选 ${selectedCount} 节`;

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
        renderCourseView();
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
        kTag.textContent = formatKind(lesson.kind);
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
      lessonsContainer.appendChild(row);
    }

    lessonsContainer.scrollTop = prevScroll;
  }

  function render() {
    if (!activeTab) return;
    const isYkt = /yuketang\.cn/i.test(activeTab.url || '');
    yuketangPanel.classList.toggle('hidden', !isYkt);
    notYuketangPanel.classList.toggle('hidden', isYkt);

    if (!isYkt) {
      tabStatusEl.textContent = '未检测到雨课堂页面';
      return;
    }

    const batch = state?.batch;
    const trackCount = state?.tracks?.length || 0;
    if (batch && batch.status === 'running') {
      tabStatusEl.textContent = `整门课导出中：${batch.done}/${batch.total}`;
    } else if (state?.courseScan?.status === 'done') {
      tabStatusEl.textContent = `${state.courseScan.courseName || '当前课程'} · 可导出 ${state.courseScan.audioCount} 节`;
    } else {
      tabStatusEl.textContent = trackCount > 0 ? `已捕获 ${trackCount} 个媒体源` : '等待捕获音频源';
    }

    tabSingleBtn.classList.toggle('active', currentView === 'single');
    tabCourseBtn.classList.toggle('active', currentView === 'course');
    viewSingle.classList.toggle('hidden', currentView !== 'single');
    viewCourse.classList.toggle('hidden', currentView !== 'course');

    if (currentView === 'course') {
      renderCourseView();
      return;
    }

    if (!filenameTouched && state?.title) {
      filenameInput.value = state.title;
    }

    const job = state?.job;
    if (job && (job.status === 'running' || job.status === 'done' || job.status === 'error')) {
      progressBox.classList.remove('hidden');
      progressText.textContent = job.stage || '';
      progressText.className = 'progress-text ' + (job.status || '');
      progressFill.style.width = `${job.status === 'done' ? 100 : (job.percent || 0)}%`;
      progressFill.className = 'progress-fill ' + (job.status || '');
    } else {
      progressBox.classList.add('hidden');
    }

    tracksContainer.innerHTML = '';
    if (!state || !state.tracks || state.tracks.length === 0) {
      const card = document.createElement('div');
      card.className = 'empty-card';
      card.innerHTML = state?.blobDetected
        ? '已检测到流媒体播放，请先点页面 <b>▶ 播放键</b>（1 秒后可暂停）或点上方「静音试播捕获」。'
        : '暂未捕获到单节音频源。<br/>请点页面 <b>▶ 播放键</b>，或切到上方 <b>「整门课批量」</b> 一键扫描全课程。';
      tracksContainer.appendChild(card);
      return;
    }

    const isBusy = Boolean((job && job.status === 'running') || (batch && batch.status === 'running'));
    state.tracks.slice(0, 10).forEach((track, idx) => {
      const card = document.createElement('div');
      card.className = 'track-card' + (idx === 0 ? ' recommended' : '');

      const tags = document.createElement('div');
      tags.className = 'tags';

      const k = document.createElement('span');
      k.className = 'tag kind-' + (track.kind || 'other');
      k.textContent = formatKind(track.kind);
      tags.appendChild(k);

      const s = document.createElement('span');
      s.className = 'tag';
      s.textContent = formatSource(track.source);
      tags.appendChild(s);

      if (track.sizeBytes) {
        const sz = document.createElement('span');
        sz.className = 'tag';
        sz.textContent = formatSize(track.sizeBytes);
        tags.appendChild(sz);
      }

      if (idx === 0) {
        const r = document.createElement('span');
        r.className = 'tag rec';
        r.textContent = '推荐';
        tags.appendChild(r);
      }
      card.appendChild(tags);

      const urlEl = document.createElement('div');
      urlEl.className = 'track-url';
      urlEl.title = track.url;
      try {
        const u = new URL(track.url);
        urlEl.textContent = u.hostname + u.pathname;
      } catch {
        urlEl.textContent = track.url;
      }
      card.appendChild(urlEl);

      const actions = document.createElement('div');
      actions.className = 'track-actions';

      const btnMp3 = document.createElement('button');
      btnMp3.className = 'act-btn primary';
      btnMp3.textContent = track.kind === 'mp3' ? '直接下载 MP3' : '导出 MP3';
      btnMp3.disabled = isBusy;
      btnMp3.addEventListener('click', () => exportTrack(track, 'mp3'));
      actions.appendChild(btnMp3);

      if (track.kind !== 'mp3' && track.kind !== 'm3u8') {
        const btnRaw = document.createElement('button');
        btnRaw.className = 'act-btn';
        btnRaw.textContent = '原文件';
        btnRaw.disabled = isBusy;
        btnRaw.addEventListener('click', () => exportTrack(track, 'raw'));
        actions.appendChild(btnRaw);
      }

      const btnFfmpeg = document.createElement('button');
      btnFfmpeg.className = 'act-btn';
      btnFfmpeg.textContent = '复制 FFmpeg';
      btnFfmpeg.addEventListener('click', async () => {
        const out = `${sanitizeFilename(getFilename())}.mp3`;
        const ref = track.referer || activeTab.url || 'https://pro.yuketang.cn/';
        const cmd = `ffmpeg -headers "Referer: ${ref}\\r\\n" -i "${track.url}" -vn -c:a libmp3lame -b:a ${getBitrate()}k "${out}"`;
        await navigator.clipboard.writeText(cmd);
        showToast('已复制 FFmpeg 转 MP3 命令');
      });
      actions.appendChild(btnFfmpeg);

      const btnCopy = document.createElement('button');
      btnCopy.className = 'act-btn';
      btnCopy.textContent = '复制链接';
      btnCopy.addEventListener('click', async () => {
        await navigator.clipboard.writeText(track.url);
        showToast('已复制媒体直链');
      });
      actions.appendChild(btnCopy);

      card.appendChild(actions);
      tracksContainer.appendChild(card);
    });
  }

  filenameInput.addEventListener('input', () => { filenameTouched = true; });
  folderInput.addEventListener('input', () => { folderTouched = true; });

  tabSingleBtn.addEventListener('click', () => {
    currentView = 'single';
    render();
  });

  tabCourseBtn.addEventListener('click', () => {
    currentView = 'course';
    if (!state?.courseScan || state.courseScan.status === 'error') {
      triggerCourseScan();
    }
    render();
  });

  document.getElementById('btn-probe').addEventListener('click', async () => {
    if (!activeTab) return;
    await chrome.runtime.sendMessage({ type: 'TRIGGER_PROBE', tabId: activeTab.id });
    showToast('已发送重新嗅探指令');
  });

  document.getElementById('btn-play').addEventListener('click', async () => {
    if (!activeTab) return;
    await chrome.runtime.sendMessage({ type: 'TRIGGER_MUTED_PLAY', tabId: activeTab.id });
    showToast('正在静音试播捕获音频源...');
  });

  document.getElementById('btn-clear').addEventListener('click', async () => {
    if (!activeTab) return;
    await chrome.runtime.sendMessage({ type: 'CLEAR_TRACKS', tabId: activeTab.id });
    state = { ...(state || {}), tracks: [], job: null };
    render();
  });

  btnScanCourse.addEventListener('click', () => {
    lastScanKey = '';
    triggerCourseScan();
  });

  btnBatchStart.addEventListener('click', () => {
    if (!state?.courseScan || state.courseScan.status !== 'done') {
      triggerCourseScan();
      showToast('正在先扫描整门课课次...');
      return;
    }
    startBatchExport();
  });

  btnBatchStop.addEventListener('click', async () => {
    if (!activeTab) return;
    await chrome.runtime.sendMessage({ type: 'STOP_BATCH_EXPORT', tabId: activeTab.id });
    showToast('已发送停止请求...');
  });

  document.getElementById('btn-select-all').addEventListener('click', () => {
    const lessons = state?.courseScan?.lessons || [];
    selectedLessonIds = new Set(lessons.filter(l => l.hasAudio).map(l => l.id));
    renderCourseView();
  });

  document.getElementById('btn-select-none').addEventListener('click', () => {
    selectedLessonIds.clear();
    renderCourseView();
  });

  document.getElementById('btn-manual-export').addEventListener('click', async () => {
    const url = manualUrlInput.value.trim();
    if (!/^https?:\/\//i.test(url)) {
      showToast('请输入有效的 http(s) 媒体链接', true);
      return;
    }
    if (!activeTab) return;
    await exportTrack({ url, kind: '', referer: activeTab.url || 'https://pro.yuketang.cn/' }, 'mp3');
  });

  chrome.runtime.onMessage.addListener(msg => {
    if (msg && msg.type === 'POPUP_STATE_UPDATE' && activeTab && msg.tabId === activeTab.id) {
      state = msg.state;
      syncSelectedFromScan(state?.courseScan);
      render();
    }
  });

  async function init() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab || null;
    if (activeTab) {
      const resp = await chrome.runtime.sendMessage({ type: 'GET_STATE', tabId: activeTab.id });
      if (resp && resp.state) {
        state = resp.state;
        syncSelectedFromScan(state.courseScan);
        if (state.batch && state.batch.status === 'running') {
          currentView = 'course';
        }
      }
    }
    render();
  }

  init();
})();
