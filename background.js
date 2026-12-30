// background.js - MV3 Service Worker（支持单节嗅探导出 + 整门课批量顺序导出 MP3）

const MEDIA_EXT_RE = /\.(mp3|m4a|aac|wav|ogg|flac|m3u8|mp4|flv|webm)(\?|#|$)/i;
const IGNORE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|ico|css|js|mjs|woff2?|ttf|eot|map|ts|m4s|vtt|srt|pdf|pptx?)(\?|#|$)/i;
const NOISE_PATH_RE = /(\/|^)(beep|ding|ring|notify|notification|alert|danmu|prompt|tip|click|sound_effect|assets\/audio|static\/audio)[\w.-]*\.(mp3|wav|ogg|m4a)/i;

const STORAGE_KEY = 'hetang_mp3_tabs_v2';
const DNR_RULE_BASE = 91000;

let tabStates = {};
let stateLoaded = false;
const refererCache = new Map();
const activeBlobUrls = new Map(); // downloadId -> blobUrl
const batchCancelFlags = new Map(); // tabId -> boolean
const runningBatchTabs = new Set(); // 当前内存中真实运行的批量导出 tabId

// 保活定时器：只要还有批量任务在跑，每 15 秒触发一次轻量 Chrome API 防止 MV3 Service Worker 30 秒休眠被杀
let keepAliveTimer = null;
function updateKeepAlive() {
  if (runningBatchTabs.size > 0 && !keepAliveTimer) {
    keepAliveTimer = setInterval(() => {
      chrome.runtime.getPlatformInfo().catch(() => {});
    }, 15_000);
  } else if (runningBatchTabs.size === 0 && keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
}

async function loadState() {
  if (stateLoaded) return;
  try {
    const res = await chrome.storage.session.get(STORAGE_KEY);
    if (res && res[STORAGE_KEY]) {
      tabStates = res[STORAGE_KEY];
    }
  } catch {}
  stateLoaded = true;
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      await chrome.storage.session.set({ [STORAGE_KEY]: tabStates });
    } catch {}
  }, 150);
}

function getTabState(tabId) {
  const key = String(tabId);
  if (!tabStates[key]) {
    tabStates[key] = {
      classroomId: null,
      lessonId: null,
      title: '',
      pageUrl: '',
      blobDetected: false,
      tracks: [],
      job: null,
      courseScan: null,
      batch: null
    };
  }
  return tabStates[key];
}

function guessExt(url) {
  try {
    const p = new URL(url).pathname;
    const m = p.match(/\.([a-z0-9]{2,5})$/i);
    return m ? m[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

function inferKind(url, mimeType = '') {
  const ext = guessExt(url);
  const mime = (mimeType || '').toLowerCase();
  if (ext === 'mp3' || mime.includes('audio/mpeg') || mime.includes('audio/mp3')) return 'mp3';
  if (ext === 'm3u8' || mime.includes('mpegurl')) return 'm3u8';
  if (ext === 'm4a' || mime.includes('audio/mp4') || mime.includes('audio/x-m4a')) return 'm4a';
  if (ext === 'aac' || mime.includes('audio/aac')) return 'aac';
  if (ext === 'wav' || mime.includes('audio/wav')) return 'wav';
  if (ext === 'ogg' || mime.includes('audio/ogg')) return 'ogg';
  if (ext === 'flac' || mime.includes('audio/flac')) return 'flac';
  if (ext === 'mp4' || mime.includes('video/mp4')) return 'mp4';
  if (ext === 'webm' || mime.includes('webm')) return 'webm';
  if (ext === 'flv' || mime.includes('flv')) return 'flv';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  return ext || 'unknown';
}

function scoreTrack(t) {
  let score = 0;
  if (t.kind === 'mp3') score += 100;
  else if (['m4a', 'aac', 'wav', 'ogg', 'flac', 'audio'].includes(t.kind)) score += 85;
  else if (t.kind === 'm3u8') score += 75;
  else if (['mp4', 'webm', 'flv', 'video'].includes(t.kind)) score += 55;
  else score += 20;

  if (t.source === 'api-replay') score += 22;
  else if (t.source === 'dom-media') score += 16;
  else if (t.source === 'webRequest-headers') score += 14;
  else if (t.source === 'fetch-json' || t.source === 'xhr-json') score += 12;
  else if (t.source === 'webRequest') score += 10;

  if (t.sizeBytes && t.sizeBytes > 500_000) score += 15;
  else if (t.sizeBytes && t.sizeBytes > 50_000) score += 6;

  if (/live|audio|record|replay|voice|lesson/i.test(t.url + ' ' + (t.pathHint || ''))) score += 10;
  return score;
}

function sanitizeFilename(name, fallback = '荷塘雨课堂回放') {
  const cleaned = (name || fallback)
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\.+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  return cleaned || fallback;
}

function buildTrackId(url) {
  let hash = 0;
  for (let i = 0; i < url.length; i++) {
    hash = ((hash << 5) - hash + url.charCodeAt(i)) | 0;
  }
  return 'trk_' + Math.abs(hash).toString(36);
}

async function addTrack(tabId, trackInput) {
  if (tabId == null || tabId < 0 || !trackInput || !trackInput.url) return;
  const url = trackInput.url;
  if (url.startsWith('blob:') || url.startsWith('data:') || url.startsWith('chrome-extension:')) return;
  if (IGNORE_EXT_RE.test(url) || NOISE_PATH_RE.test(url)) return;

  await loadState();
  const state = getTabState(tabId);
  const kind = inferKind(url, trackInput.mimeType || trackInput.mimeHint);

  const existing = state.tracks.find(t => t.url === url);
  if (existing) {
    if (trackInput.mimeType && !existing.mimeType) existing.mimeType = trackInput.mimeType;
    if (trackInput.sizeBytes && !existing.sizeBytes) existing.sizeBytes = trackInput.sizeBytes;
    if (trackInput.referer && !existing.referer) existing.referer = trackInput.referer;
    if (trackInput.duration && !existing.duration) existing.duration = trackInput.duration;
    if (trackInput.pathHint && !existing.pathHint) existing.pathHint = trackInput.pathHint;
    if (existing.kind === 'unknown' && kind !== 'unknown') existing.kind = kind;
    existing.score = scoreTrack(existing);
  } else {
    const track = {
      id: buildTrackId(url),
      url,
      kind,
      source: trackInput.source || 'unknown',
      mimeType: trackInput.mimeType || trackInput.mimeHint || '',
      sizeBytes: trackInput.sizeBytes || null,
      duration: trackInput.duration || null,
      pathHint: trackInput.pathHint || '',
      referer: trackInput.referer || refererCache.get(url) || state.pageUrl || 'https://pro.yuketang.cn/',
      ts: Date.now()
    };
    track.score = scoreTrack(track);
    state.tracks.push(track);
    if (state.tracks.length > 30) {
      state.tracks.sort((a, b) => b.score - a.score || b.ts - a.ts);
      state.tracks = state.tracks.slice(0, 30);
    }
  }

  state.tracks.sort((a, b) => b.score - a.score || b.ts - a.ts);
  if (trackInput.pageTitle && !state.title) state.title = trackInput.pageTitle;
  if (trackInput.lessonId && !state.lessonId) state.lessonId = trackInput.lessonId;
  if (trackInput.classroomId && !state.classroomId) state.classroomId = trackInput.classroomId;

  scheduleSave();
  updateBadge(tabId, state);
  notifyTabAndPopup(tabId, state);
}

function updateBadge(tabId, state) {
  try {
    if (state.batch && state.batch.status === 'running') {
      chrome.action.setBadgeText({ tabId, text: `${state.batch.done}/${state.batch.total}` }).catch(() => {});
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#059669' }).catch(() => {});
      return;
    }
    const count = state.tracks.length;
    if (count > 0) {
      chrome.action.setBadgeText({ tabId, text: String(count) }).catch(() => {});
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#6b21a8' }).catch(() => {});
    } else {
      chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    }
  } catch {}
}

function notifyTabAndPopup(tabId, state) {
  chrome.tabs.sendMessage(tabId, { type: 'STATE_UPDATE', state }).catch(() => {});
  chrome.runtime.sendMessage({ type: 'POPUP_STATE_UPDATE', tabId, state }).catch(() => {});
}

// =========================================================================
// WebRequest 被动嗅探
// =========================================================================

function isYuketangInitiator(details) {
  if (details.initiator && /yuketang\.cn/i.test(details.initiator)) return true;
  const st = tabStates[String(details.tabId)];
  if (st && st.pageUrl && /yuketang\.cn/i.test(st.pageUrl)) return true;
  return false;
}

chrome.webRequest.onBeforeSendHeaders.addListener(
  details => {
    if (details.tabId < 0) return;
    if (!isYuketangInitiator(details)) return;
    if (details.requestHeaders) {
      const ref = details.requestHeaders.find(h => h.name.toLowerCase() === 'referer');
      if (ref && ref.value) {
        refererCache.set(details.url, ref.value);
        if (refererCache.size > 400) {
          const firstKey = refererCache.keys().next().value;
          refererCache.delete(firstKey);
        }
      }
    }
  },
  { urls: ['<all_urls>'] },
  ['requestHeaders', 'extraHeaders']
);

chrome.webRequest.onBeforeRequest.addListener(
  details => {
    if (details.tabId < 0) return;
    if (!isYuketangInitiator(details)) return;
    const url = details.url;
    if (MEDIA_EXT_RE.test(url) && !IGNORE_EXT_RE.test(url) && !NOISE_PATH_RE.test(url)) {
      addTrack(details.tabId, {
        url,
        source: 'webRequest',
        referer: refererCache.get(url) || ''
      });
    }
  },
  { urls: ['<all_urls>'] }
);

chrome.webRequest.onHeadersReceived.addListener(
  details => {
    if (details.tabId < 0) return;
    if (!isYuketangInitiator(details)) return;
    if (details.statusCode < 200 || details.statusCode >= 300) return;

    const headers = details.responseHeaders || [];
    const ctHeader = headers.find(h => h.name.toLowerCase() === 'content-type');
    const clHeader = headers.find(h => h.name.toLowerCase() === 'content-length');
    const ct = ctHeader ? ctHeader.value.split(';')[0].trim().toLowerCase() : '';
    const sizeBytes = clHeader ? parseInt(clHeader.value, 10) : null;

    if (!ct) return;
    if (ct === 'video/mp2t') return;

    const isAudio = ct.startsWith('audio/');
    const isHls = ct.includes('mpegurl');
    const isVideo = ct === 'video/mp4' || ct === 'video/webm' || ct === 'video/x-flv';

    if (!isAudio && !isHls && !isVideo) return;
    if (!isHls && Number.isFinite(sizeBytes) && sizeBytes > 0 && sizeBytes < 30_000) return;

    addTrack(details.tabId, {
      url: details.url,
      mimeType: ct,
      sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : null,
      source: 'webRequest-headers',
      referer: refererCache.get(details.url) || ''
    });
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

// =========================================================================
// 临时 DNR Referer 规则
// =========================================================================

async function setTempRefererRule(ruleId, targetUrl, referer) {
  try {
    const host = new URL(targetUrl).hostname;
    const refVal = referer || 'https://pro.yuketang.cn/';
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [
        {
          id: ruleId,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'Referer', operation: 'set', value: refVal }]
          },
          condition: {
            requestDomains: [host],
            resourceTypes: ['xmlhttprequest', 'other', 'media']
          }
        }
      ]
    });
  } catch {}
}

async function clearTempRefererRule(ruleId) {
  try {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] });
  } catch {}
}

// =========================================================================
// Offscreen Document 管理
// =========================================================================

let creatingOffscreen = null;
async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing && existing.length > 0) return;
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['AUDIO_PLAYBACK', 'BLOBS'],
    justification: 'Download HLS/audio streams and encode lecture replay audio to MP3'
  });
  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function waitForDownloadWithProgress(downloadId, tabId, onProgress, timeoutMs = 600_000) {
  const start = Date.now();
  let lastBytes = 0;
  let lastProgressAt = Date.now();

  while (Date.now() - start < timeoutMs) {
    if (tabId != null && batchCancelFlags.get(tabId)) {
      try {
        await chrome.downloads.cancel(downloadId);
      } catch {}
      return { state: 'canceled', error: 'USER_CANCELED' };
    }

    let item = null;
    try {
      const list = await chrome.downloads.search({ id: downloadId });
      item = list && list[0];
    } catch {}

    if (!item) {
      return { state: 'interrupted', error: 'DOWNLOAD_NOT_FOUND' };
    }

    if (item.state === 'complete') {
      return { state: 'complete', bytesReceived: item.bytesReceived, totalBytes: item.totalBytes };
    }

    if (item.state === 'interrupted') {
      return { state: 'interrupted', error: item.error || 'INTERRUPTED' };
    }

    const received = item.bytesReceived || 0;
    const total = item.totalBytes || 0;
    if (received > lastBytes) {
      lastBytes = received;
      lastProgressAt = Date.now();
    }

    if (onProgress) {
      const rMb = (received / 1048576).toFixed(1);
      if (item.paused) {
        const pct = total > 0 ? Math.max(1, Math.min(99, Math.round((received / total) * 100))) : 10;
        onProgress(`下载已暂停（${rMb} MB），请在 Chrome 下载栏继续`, pct);
      } else if (total > 0) {
        const tMb = (total / 1048576).toFixed(1);
        const pct = Math.max(1, Math.min(99, Math.round((received / total) * 100)));
        onProgress(`正在下载 ${rMb} MB / ${tMb} MB (${pct}%)`, pct);
      } else if (received > 0) {
        onProgress(`已下载 ${rMb} MB...`, Math.min(92, 15 + Math.floor(received / 1048576) * 2));
      } else {
        const waitSec = Math.floor((Date.now() - start) / 1000);
        onProgress(
          waitSec >= 5 ? `正在连接音频服务器（${waitSec}s）...如弹出保存框请先点保存` : '正在连接音频服务器...',
          5
        );
      }
    }

    // 连续 45 秒 0 字节且未暂停时判定直链超时，以便自动降级代理拉取
    if (!item.paused && received === 0 && Date.now() - lastProgressAt > 45_000) {
      try {
        await chrome.downloads.cancel(downloadId);
      } catch {}
      return { state: 'interrupted', error: 'CONNECT_TIMEOUT' };
    }

    await new Promise(r => setTimeout(r, 800));
  }

  return { state: 'interrupted', error: 'TIMEOUT' };
}

// =========================================================================
// 核心单条导出执行（同时供单节导出与整门课批量队列调用）
// =========================================================================

async function executeSingleMediaExport(tabId, opts) {
  const {
    url,
    kind,
    mode = 'mp3',
    baseName,
    folderName = '',
    bitrate = 128,
    referer,
    waitComplete = false,
    onStatus
  } = opts;

  const safeBase = sanitizeFilename(baseName, '荷塘雨课堂回放');
  const safeFolder = folderName ? sanitizeFilename(folderName, '') : '';
  const buildRelPath = ext => (safeFolder ? `${safeFolder}/${safeBase}.${ext}` : `${safeBase}.${ext}`);

  const resolvedKind = kind || inferKind(url);
  const effectiveReferer = referer || refererCache.get(url) || 'https://pro.yuketang.cn/';
  const ruleId = DNR_RULE_BASE + (Math.abs(tabId) % 500);
  const extraRuleId = DNR_RULE_BASE + 500 + (Math.abs(tabId) % 400);

  const report = (stage, percent) => {
    if (onStatus) onStatus(stage, percent);
  };

  // 情况 1：直链 MP3 或下载原文件
  if (mode === 'raw' || (mode === 'mp3' && resolvedKind === 'mp3')) {
    const ext = mode === 'mp3' ? 'mp3' : (resolvedKind === 'unknown' ? 'audio' : resolvedKind);
    const outName = buildRelPath(ext);
    report('正在发起下载...', 5);

    await setTempRefererRule(ruleId, url, effectiveReferer);
    try {
      const dlId = await chrome.downloads.download({
        url,
        filename: outName,
        conflictAction: 'uniquify',
        saveAs: false
      });

      if (waitComplete) {
        const dlRes = await waitForDownloadWithProgress(dlId, tabId, (stText, pct) => {
          report(stText, pct);
        });
        await clearTempRefererRule(ruleId);
        if (dlRes.state === 'canceled') {
          return { ok: false, canceled: true, error: '已取消' };
        }
        if (dlRes.state !== 'complete') {
          throw new Error(`直链下载失败 (${dlRes.error || dlRes.state})`);
        }
      } else {
        // 单节导出也在后台跟踪真实进度，直到落盘完成
        waitForDownloadWithProgress(dlId, null, (stText, pct) => {
          report(stText, pct);
        }).then(() => clearTempRefererRule(ruleId)).catch(() => clearTempRefererRule(ruleId));
      }

      return { ok: true, downloadId: dlId, filename: outName };
    } catch (err) {
      if (batchCancelFlags.get(tabId)) {
        await clearTempRefererRule(ruleId);
        return { ok: false, canceled: true, error: '已取消' };
      }
      // 降级走 offscreen fetch 成 Blob 后下载
      try {
        await ensureOffscreen();
        report(`直链异常（${err.message || '受限'}），改用代理拉取...`, 15);
        const resp = await chrome.runtime.sendMessage({
          target: 'offscreen',
          type: 'CONVERT_TO_MP3',
          payload: {
            tabId,
            url,
            kind: resolvedKind,
            forceRaw: mode === 'raw' || resolvedKind === 'mp3',
            bitrate,
            referer: effectiveReferer
          }
        });
        if (!resp || !resp.ok) throw new Error(resp?.error || '拉取失败');
        const finalExt = resp.ext || ext;
        const finalName = buildRelPath(finalExt);
        const dlId = await chrome.downloads.download({
          url: resp.blobUrl,
          filename: finalName,
          conflictAction: 'uniquify',
          saveAs: false
        });
        activeBlobUrls.set(dlId, resp.blobUrl);
        if (waitComplete) {
          const dlRes = await waitForDownloadWithProgress(dlId, tabId, (stText, pct) => {
            report(stText, pct);
          });
          if (dlRes.state !== 'complete') throw new Error(`写入文件失败 (${dlRes.error || dlRes.state})`);
        }
        return { ok: true, downloadId: dlId, filename: finalName };
      } catch (err2) {
        return { ok: false, error: err2.message || err.message };
      } finally {
        await clearTempRefererRule(ruleId);
        await clearTempRefererRule(extraRuleId);
      }
    }
  }

  // 情况 2：M3U8 / M4A / AAC / MP4 等 -> Offscreen 转码 MP3
  report('正在初始化音频转换引擎...', 5);
  await setTempRefererRule(ruleId, url, effectiveReferer);

  try {
    await ensureOffscreen();
    const resp = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'CONVERT_TO_MP3',
      payload: {
        tabId,
        url,
        kind: resolvedKind,
        forceRaw: false,
        bitrate,
        referer: effectiveReferer
      }
    });

    if (!resp || !resp.ok) {
      throw new Error(resp?.error || '音频转换失败');
    }

    const outExt = resp.ext || 'mp3';
    const outName = buildRelPath(outExt);
    const dlId = await chrome.downloads.download({
      url: resp.blobUrl,
      filename: outName,
      conflictAction: 'uniquify',
      saveAs: false
    });
    activeBlobUrls.set(dlId, resp.blobUrl);
    if (waitComplete) {
      const dlRes = await waitForDownloadWithProgress(dlId, tabId, (stText, pct) => {
        report(stText, pct);
      });
      if (dlRes.state !== 'complete') throw new Error(`保存文件中断 (${dlRes.error || dlRes.state})`);
    }
    return { ok: true, downloadId: dlId, filename: outName };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  } finally {
    await clearTempRefererRule(ruleId);
    await clearTempRefererRule(extraRuleId);
  }
}

async function handleExport(tabId, { url, kind, mode, filename, bitrate = 128, referer }) {
  await loadState();
  const state = getTabState(tabId);
  const baseName = filename || state.title || (state.lessonId ? `荷塘雨课堂回放_${state.lessonId}` : '荷塘雨课堂回放');

  const setJob = job => {
    state.job = job;
    scheduleSave();
    notifyTabAndPopup(tabId, state);
  };

  const res = await executeSingleMediaExport(tabId, {
    url,
    kind,
    mode,
    baseName,
    bitrate,
    referer: referer || state.pageUrl || 'https://pro.yuketang.cn/',
    waitComplete: false,
    onStatus: (stage, percent) => setJob({ status: 'running', stage, percent, url })
  });

  if (res.ok) {
    setJob({ status: 'done', stage: `已导出：${res.filename}`, percent: 100, url, downloadId: res.downloadId });
  } else {
    setJob({ status: 'error', stage: `导出失败：${res.error}`, percent: 0, url });
  }
  return res;
}

// =========================================================================
// 整门课批量导出队列
// =========================================================================

async function handleBatchExport(tabId, { items, folderName, bitrate = 128 }) {
  await loadState();
  const state = getTabState(tabId);

  if (state.batch && state.batch.status === 'running' && runningBatchTabs.has(tabId)) {
    return { ok: false, error: '当前已有整门课导出任务正在进行' };
  }

  const validItems = (items || []).filter(it => it && it.url);
  if (validItems.length === 0) {
    return { ok: false, error: '没有可导出的回放课次' };
  }

  batchCancelFlags.set(tabId, false);
  runningBatchTabs.add(tabId);
  updateKeepAlive();

  const safeFolder = sanitizeFilename(folderName || state.courseScan?.courseName || '荷塘雨课堂整门课', '荷塘雨课堂整门课');
  const itemStatuses = {};
  for (const it of validItems) {
    itemStatuses[it.id] = { status: 'pending', stage: '等待导出', percent: 0 };
  }

  state.batch = {
    status: 'running',
    total: validItems.length,
    done: 0,
    failed: 0,
    currentId: null,
    currentTitle: '',
    currentStage: '准备开始批量导出...',
    currentPercent: 0,
    folderName: safeFolder,
    itemStatuses
  };
  scheduleSave();
  updateBadge(tabId, state);
  notifyTabAndPopup(tabId, state);

  // 异步顺序执行队列，立即响应 UI，进度通过 STATE_UPDATE 实时推送
  (async () => {
    const padWidth = Math.max(2, String(validItems.length).length);

    try {
      for (let i = 0; i < validItems.length; i++) {
        if (batchCancelFlags.get(tabId)) {
          for (let k = i; k < validItems.length; k++) {
            state.batch.itemStatuses[validItems[k].id] = { status: 'skipped', stage: '已取消', percent: 0 };
          }
          state.batch.status = 'stopped';
          state.batch.currentId = null;
          state.batch.currentStage = `已手动停止（已完成 ${state.batch.done}/${state.batch.total} 节）`;
          scheduleSave();
          updateBadge(tabId, state);
          notifyTabAndPopup(tabId, state);
          return;
        }

        const item = validItems[i];
        const seqStr = String(item.index || i + 1).padStart(padWidth, '0');
        const lessonBase = `${seqStr}_${sanitizeFilename(item.title, `第${seqStr}讲`)}`;

        state.batch.currentId = item.id;
        state.batch.currentTitle = item.title;
        state.batch.currentStage = `[${i + 1}/${validItems.length}] 正在处理：${item.title}`;
        state.batch.currentPercent = 5;
        state.batch.itemStatuses[item.id] = { status: 'running', stage: '准备中...', percent: 5 };
        scheduleSave();
        updateBadge(tabId, state);
        notifyTabAndPopup(tabId, state);

        const res = await executeSingleMediaExport(tabId, {
          url: item.url,
          kind: item.kind,
          mode: 'mp3',
          baseName: lessonBase,
          folderName: safeFolder,
          bitrate,
          referer: item.referer || state.pageUrl || 'https://pro.yuketang.cn/',
          waitComplete: true,
          onStatus: (stage, percent) => {
            state.batch.currentStage = `[${i + 1}/${validItems.length}] ${item.title} · ${stage}`;
            state.batch.currentPercent = percent;
            state.batch.itemStatuses[item.id] = { status: 'running', stage, percent };
            scheduleSave();
            notifyTabAndPopup(tabId, state);
          }
        });

        if (res.canceled || batchCancelFlags.get(tabId)) {
          state.batch.itemStatuses[item.id] = { status: 'skipped', stage: '已取消', percent: 0 };
          for (let k = i + 1; k < validItems.length; k++) {
            state.batch.itemStatuses[validItems[k].id] = { status: 'skipped', stage: '已取消', percent: 0 };
          }
          state.batch.status = 'stopped';
          state.batch.currentId = null;
          state.batch.currentStage = `已手动停止（已完成 ${state.batch.done}/${state.batch.total} 节）`;
          scheduleSave();
          updateBadge(tabId, state);
          notifyTabAndPopup(tabId, state);
          return;
        }

        if (res.ok) {
          state.batch.done++;
          state.batch.itemStatuses[item.id] = { status: 'done', stage: '已保存 MP3', percent: 100 };
        } else {
          state.batch.failed++;
          state.batch.itemStatuses[item.id] = { status: 'error', stage: res.error || '失败', percent: 0, error: res.error };
        }

        scheduleSave();
        updateBadge(tabId, state);
        notifyTabAndPopup(tabId, state);

        if (i < validItems.length - 1 && !batchCancelFlags.get(tabId)) {
          await new Promise(r => setTimeout(r, 300));
        }
      }

      state.batch.status = state.batch.failed === state.batch.total ? 'error' : 'done';
      state.batch.currentId = null;
      state.batch.currentPercent = 100;
      state.batch.currentStage = state.batch.failed > 0
        ? `批量完成：成功 ${state.batch.done} 节，失败 ${state.batch.failed} 节（已存至 下载/${safeFolder}/）`
        : `全部 ${state.batch.done} 节已导出至 下载/${safeFolder}/`;
      scheduleSave();
      updateBadge(tabId, state);
      notifyTabAndPopup(tabId, state);
    } finally {
      runningBatchTabs.delete(tabId);
      updateKeepAlive();
    }
  })();

  return { ok: true, started: true, total: validItems.length, folderName: safeFolder };
}

// =========================================================================
// 下载事件清理与安装自动注入
// =========================================================================

chrome.downloads.onChanged.addListener(delta => {
  if (!delta) return;
  const st = delta.state?.current;
  if (st === 'complete' || st === 'interrupted') {
    if (activeBlobUrls.has(delta.id)) {
      const blobUrl = activeBlobUrls.get(delta.id);
      activeBlobUrls.delete(delta.id);
      chrome.runtime.sendMessage({ target: 'offscreen', type: 'REVOKE_BLOB', blobUrl }).catch(() => {});
    }
  }
});

async function injectIntoExistingYuketangTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://*.yuketang.cn/*' });
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          files: ['page-hook.js'],
          world: 'MAIN'
        });
      } catch {}
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: false },
          files: ['content.js'],
          world: 'ISOLATED'
        });
      } catch {}
    }
  } catch {}
}

chrome.runtime.onInstalled.addListener(() => {
  injectIntoExistingYuketangTabs();
});

chrome.runtime.onStartup.addListener(() => {
  injectIntoExistingYuketangTabs();
});

chrome.tabs.onRemoved.addListener(async tabId => {
  await loadState();
  batchCancelFlags.set(tabId, true);
  delete tabStates[String(tabId)];
  scheduleSave();
});

// =========================================================================
// 消息分发
// =========================================================================

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.target === 'offscreen') return false;

  (async () => {
    try {
      await loadState();

      if (msg.type === 'OFFSCREEN_PROGRESS') {
        const { tabId, stage, percent } = msg.payload || {};
        if (tabId != null) {
          const st = getTabState(tabId);
          if (st.batch && st.batch.status === 'running' && st.batch.currentId) {
            const idx = st.batch.done + st.batch.failed + 1;
            st.batch.currentStage = `[${idx}/${st.batch.total}] ${st.batch.currentTitle} · ${stage}`;
            st.batch.currentPercent = percent;
            st.batch.itemStatuses[st.batch.currentId] = { status: 'running', stage, percent };
          } else {
            st.job = { ...(st.job || {}), status: 'running', stage, percent };
          }
          scheduleSave();
          notifyTabAndPopup(tabId, st);
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'ADD_HOST_REFERER') {
        const { tabId, hostUrl, referer } = msg.payload || {};
        const extraRuleId = DNR_RULE_BASE + 500 + (Math.abs(tabId || 0) % 400);
        await setTempRefererRule(extraRuleId, hostUrl, referer);
        sendResponse({ ok: true });
        return;
      }

      const tabId = msg.tabId ?? sender?.tab?.id;

      if (msg.type === 'PAGE_ROUTE_CHANGED') {
        if (tabId == null) return sendResponse({ ok: false });
        const st = getTabState(tabId);
        const { classroomId, lessonId, url, title } = msg.payload || {};
        if (lessonId && st.lessonId && lessonId !== st.lessonId) {
          st.tracks = [];
          st.blobDetected = false;
          st.job = null;
          st.title = '';
        }
        if (classroomId && st.classroomId && String(classroomId) !== String(st.classroomId)) {
          st.courseScan = null;
          if (!st.batch || st.batch.status !== 'running') {
            st.batch = null;
          }
        }
        if (classroomId) st.classroomId = String(classroomId);
        if (lessonId) st.lessonId = String(lessonId);
        if (url) st.pageUrl = url;
        if (title) st.title = title;
        scheduleSave();
        updateBadge(tabId, st);
        notifyTabAndPopup(tabId, st);
        sendResponse({ ok: true, state: st });
        return;
      }

      if (msg.type === 'PAGE_TITLE_UPDATED') {
        if (tabId != null && msg.payload?.title) {
          const st = getTabState(tabId);
          st.title = msg.payload.title;
          scheduleSave();
          notifyTabAndPopup(tabId, st);
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'PAGE_BLOB_DETECTED') {
        if (tabId != null) {
          const st = getTabState(tabId);
          st.blobDetected = true;
          scheduleSave();
          notifyTabAndPopup(tabId, st);
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'PAGE_MEDIA_FOUND') {
        if (tabId != null && msg.payload?.url) {
          await addTrack(tabId, msg.payload);
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'PAGE_COURSE_SCAN_PROGRESS') {
        if (tabId != null) {
          const st = getTabState(tabId);
          st.courseScan = {
            ...(st.courseScan || {}),
            status: 'scanning',
            classroomId: msg.payload?.classroomId || st.classroomId,
            courseName: msg.payload?.courseName || st.courseScan?.courseName || '',
            stage: msg.payload?.stage || '正在扫描整门课...',
            done: msg.payload?.done || 0,
            total: msg.payload?.total || 0,
            error: ''
          };
          scheduleSave();
          notifyTabAndPopup(tabId, st);
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'PAGE_COURSE_SCAN_DONE') {
        if (tabId != null) {
          const st = getTabState(tabId);
          const p = msg.payload || {};
          if (p.ok) {
            st.courseScan = {
              status: 'done',
              classroomId: p.classroomId || st.classroomId,
              courseName: p.courseName || '',
              totalLessons: p.totalLessons || 0,
              audioCount: p.audioCount || 0,
              lessons: p.lessons || [],
              stage: `扫描完成：共 ${p.totalLessons || 0} 节课，其中 ${p.audioCount || 0} 节有回放音频`,
              error: ''
            };
          } else {
            st.courseScan = {
              status: 'error',
              classroomId: p.classroomId || st.classroomId,
              courseName: p.courseName || st.courseScan?.courseName || '',
              lessons: [],
              stage: p.error || '扫描失败',
              error: p.error || '扫描失败'
            };
          }
          scheduleSave();
          notifyTabAndPopup(tabId, st);
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'GET_STATE') {
        if (tabId == null) return sendResponse({ ok: false, state: null });
        const st = getTabState(tabId);
        // 若 Service Worker 曾被浏览器休眠杀掉，自动恢复僵尸运行态，避免按钮永远锁死
        if (st.batch && st.batch.status === 'running' && !runningBatchTabs.has(tabId)) {
          st.batch.status = 'stopped';
          st.batch.currentId = null;
          st.batch.currentStage = `上次批量任务因后台休眠中断（已完成 ${st.batch.done}/${st.batch.total} 节），请重新点击导出`;
          scheduleSave();
        }
        sendResponse({ ok: true, state: st });
        return;
      }

      if (msg.type === 'CLEAR_TRACKS') {
        if (tabId != null) {
          const st = getTabState(tabId);
          st.tracks = [];
          st.job = null;
          scheduleSave();
          updateBadge(tabId, st);
          notifyTabAndPopup(tabId, st);
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'EXPORT_TRACK') {
        if (tabId == null) return sendResponse({ ok: false, error: '无效标签页' });
        const result = await handleExport(tabId, msg.payload || {});
        sendResponse(result);
        return;
      }

      if (msg.type === 'TRIGGER_PROBE') {
        if (tabId != null) chrome.tabs.sendMessage(tabId, { type: 'DO_PROBE' }).catch(() => {});
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'TRIGGER_MUTED_PLAY') {
        if (tabId != null) chrome.tabs.sendMessage(tabId, { type: 'DO_MUTED_PLAY' }).catch(() => {});
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'TRIGGER_COURSE_SCAN') {
        if (tabId != null) {
          const st = getTabState(tabId);
          st.courseScan = {
            ...(st.courseScan || {}),
            status: 'scanning',
            stage: '正在连接页面获取整门课课次列表...',
            done: 0,
            total: 0,
            error: ''
          };
          scheduleSave();
          notifyTabAndPopup(tabId, st);
          chrome.tabs.sendMessage(tabId, {
            type: 'DO_SCAN_COURSE',
            payload: { classroomId: msg.payload?.classroomId || st.classroomId || null }
          }).catch(() => {});
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg.type === 'START_BATCH_EXPORT') {
        if (tabId == null) return sendResponse({ ok: false, error: '无效标签页' });
        const res = await handleBatchExport(tabId, msg.payload || {});
        sendResponse(res);
        return;
      }

      if (msg.type === 'STOP_BATCH_EXPORT') {
        if (tabId != null) {
          batchCancelFlags.set(tabId, true);
          chrome.runtime.sendMessage({ target: 'offscreen', type: 'ABORT_TAB', tabId }).catch(() => {});
          const st = getTabState(tabId);
          if (st.batch && st.batch.status === 'running') {
            if (!runningBatchTabs.has(tabId)) {
              st.batch.status = 'stopped';
              st.batch.currentId = null;
              st.batch.currentStage = '已停止导出';
            } else {
              st.batch.currentStage = '正在立即中止当前下载...';
            }
            scheduleSave();
            updateBadge(tabId, st);
            notifyTabAndPopup(tabId, st);
          }
        }
        sendResponse({ ok: true });
        return;
      }

      sendResponse({ ok: false, error: 'Unknown message type' });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();

  return true;
});
