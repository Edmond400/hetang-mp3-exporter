// offscreen.js - 在独立 Offscreen 文档中执行 HLS 拉取、MPEG-TS 音频解复用与流式 MP3 编码
import { Mp3Encoder } from './lib/lame.mjs';
import {
  concatUint8Arrays,
  detectAudioContainer,
  demuxTsAudio,
  parseM3u8,
  buildAesIv,
  decryptAes128
} from './lib/ts-demuxer.js';

const MP3_FRAME_SAMPLES = 1152;
const VALID_MP3_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];
const activeAborters = new Map(); // tabId -> AbortController

function checkAborted(signal) {
  if (signal && signal.aborted) {
    const err = new Error('用户已取消');
    err.name = 'AbortError';
    throw err;
  }
}

function createDecoderContext(sampleRate) {
  if (typeof OfflineAudioContext !== 'undefined') {
    return new OfflineAudioContext(2, 1, sampleRate || 44100);
  }
  return sampleRate ? new AudioContext({ sampleRate }) : new AudioContext();
}

async function closeContextSafe(ctx) {
  if (ctx && typeof ctx.close === 'function') {
    await ctx.close().catch(() => {});
  }
}

function reportProgress(tabId, stage, percent) {
  chrome.runtime.sendMessage({
    type: 'OFFSCREEN_PROGRESS',
    payload: { tabId, stage, percent: Math.max(0, Math.min(99, Math.round(percent))) }
  }).catch(() => {});
}

function nearestMp3SampleRate(rate) {
  if (VALID_MP3_RATES.includes(rate)) return rate;
  let best = 44100;
  let bestDiff = Infinity;
  for (const r of VALID_MP3_RATES) {
    const d = Math.abs(r - rate);
    if (d < bestDiff) {
      bestDiff = d;
      best = r;
    }
  }
  return best;
}

function float32ToInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    let s = f32[i];
    if (s > 1) s = 1;
    else if (s < -1) s = -1;
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

async function encodeAudioBufferStreaming(encoder, targetChannels, audioBuffer, mp3Chunks, onProgress) {
  const numCh = audioBuffer.numberOfChannels;
  const totalLen = audioBuffer.length;
  const leftInt16 = float32ToInt16(audioBuffer.getChannelData(0));
  const rightInt16 = targetChannels === 2
    ? (numCh >= 2 ? float32ToInt16(audioBuffer.getChannelData(1)) : leftInt16)
    : null;

  let blockCounter = 0;
  for (let i = 0; i < totalLen; i += MP3_FRAME_SAMPLES) {
    const end = Math.min(i + MP3_FRAME_SAMPLES, totalLen);
    const lChunk = leftInt16.subarray(i, end);
    const encoded = targetChannels === 2
      ? encoder.encodeBuffer(lChunk, rightInt16.subarray(i, end))
      : encoder.encodeBuffer(lChunk);
    if (encoded && encoded.length > 0) {
      mp3Chunks.push(new Uint8Array(encoded));
    }
    blockCounter++;
    if (blockCounter % 220 === 0) {
      if (onProgress) onProgress(i / totalLen);
      await new Promise(r => setTimeout(r, 0));
    }
  }
}

async function fetchWithRetry(url, init = {}, retries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    checkAborted(init.signal);
    try {
      const res = await fetch(url, init);
      if (!res.ok) throw new Error(`HTTP ${res.status} (${url.slice(0, 60)})`);
      return res;
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      lastErr = e;
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, 400 * attempt));
      }
    }
  }
  throw lastErr;
}

async function registerHostReferer(tabId, targetUrl, referer) {
  try {
    await chrome.runtime.sendMessage({
      type: 'ADD_HOST_REFERER',
      payload: { tabId, hostUrl: targetUrl, referer }
    });
  } catch {}
}

/**
 * HLS (.m3u8) 流式拉取 + 音频解复用 + 低内存分批转 MP3
 */
async function convertHlsToMp3({ tabId, url, bitrate = 128, referer, signal }) {
  reportProgress(tabId, '正在解析 M3U8 播放列表...', 5);

  let playlistUrl = url;
  let parsed = null;
  for (let hop = 0; hop < 3; hop++) {
    checkAborted(signal);
    await registerHostReferer(tabId, playlistUrl, referer);
    const res = await fetchWithRetry(playlistUrl, { signal });
    const text = await res.text();
    parsed = parseM3u8(text, playlistUrl);
    if (parsed.isMaster && parsed.nextUrl) {
      playlistUrl = parsed.nextUrl;
    } else {
      break;
    }
  }

  if (!parsed || !parsed.segments || parsed.segments.length === 0) {
    throw new Error('M3U8 中未找到有效的音视频分片');
  }

  const segments = parsed.segments;
  const total = segments.length;

  // 若分片域名与播放列表不同，先补充临时 Referer 规则
  if (segments[0]?.url) {
    await registerHostReferer(tabId, segments[0].url, referer);
  }

  // 下载 fMP4 init segment（如有）
  let initSegmentBytes = null;
  if (parsed.initMapUrl) {
    reportProgress(tabId, '正在下载初始化分片...', 8);
    const r = await fetchWithRetry(parsed.initMapUrl);
    initSegmentBytes = new Uint8Array(await r.arrayBuffer());
  }

  // AES-128 密钥缓存
  const keyCache = new Map();
  async function getKeyBytes(keyUri) {
    if (keyCache.has(keyUri)) return keyCache.get(keyUri);
    await registerHostReferer(tabId, keyUri, referer);
    const r = await fetchWithRetry(keyUri);
    const bytes = new Uint8Array(await r.arrayBuffer());
    keyCache.set(keyUri, bytes);
    return bytes;
  }

  const rawMp3Chunks = [];
  const encodedMp3Chunks = [];
  let encoder = null;
  let encoderChannels = 1;
  let audioCtx = null;
  let tsState = {};
  let detectedMode = null; // 'raw-mp3' | 'decode-stream'

  let pendingAudioBatch = [];
  let pendingBatchBytes = 0;
  const BATCH_BYTE_LIMIT = 450_000; // 每 ~450KB 音频分批解码编码，保持峰值内存 < 40MB

  async function flushDecodeBatch(isFmp4 = false) {
    if (pendingAudioBatch.length === 0) return;
    const batchData = isFmp4 && initSegmentBytes
      ? concatUint8Arrays([initSegmentBytes, ...pendingAudioBatch])
      : concatUint8Arrays(pendingAudioBatch);
    pendingAudioBatch = [];
    pendingBatchBytes = 0;

    if (batchData.byteLength < 64) return;

    if (!audioCtx) {
      audioCtx = createDecoderContext(44100);
    }

    // decodeAudioData 会 detach ArrayBuffer，故传入独立切片
    const ab = batchData.buffer.slice(batchData.byteOffset, batchData.byteOffset + batchData.byteLength);
    let audioBuffer;
    try {
      audioBuffer = await audioCtx.decodeAudioData(ab);
    } catch {
      // 极个别首尾损坏分片跳过而非整段中断
      return;
    }

    if (!encoder) {
      const targetRate = nearestMp3SampleRate(audioBuffer.sampleRate);
      if (targetRate !== audioBuffer.sampleRate) {
        await closeContextSafe(audioCtx);
        audioCtx = createDecoderContext(targetRate);
        const ab2 = batchData.buffer.slice(batchData.byteOffset, batchData.byteOffset + batchData.byteLength);
        audioBuffer = await audioCtx.decodeAudioData(ab2);
      }
      encoderChannels = Math.min(2, Math.max(1, audioBuffer.numberOfChannels));
      encoder = new Mp3Encoder(encoderChannels, audioBuffer.sampleRate, bitrate);
    }

    await encodeAudioBufferStreaming(encoder, encoderChannels, audioBuffer, encodedMp3Chunks);
  }

  // 分批并发下载（每批 4 个），保持严格顺序送入解复用/编码管道
  const CONCURRENCY = 4;
  let doneCount = 0;
  let isFmp4Stream = Boolean(initSegmentBytes);

  for (let startIdx = 0; startIdx < total; startIdx += CONCURRENCY) {
    checkAborted(signal);
    const slice = segments.slice(startIdx, Math.min(startIdx + CONCURRENCY, total));
    const downloaded = await Promise.all(
      slice.map(async seg => {
        const init = { signal };
        if (seg.byteRange) {
          const endByte = seg.byteRange.offset + seg.byteRange.length - 1;
          init.headers = { Range: `bytes=${seg.byteRange.offset}-${endByte}` };
        }
        const res = await fetchWithRetry(seg.url, init);
        let bytes = new Uint8Array(await res.arrayBuffer());
        if (seg.key && seg.key.method === 'AES-128' && seg.key.uri) {
          const keyBytes = await getKeyBytes(seg.key.uri);
          const ivBytes = buildAesIv(seg.key.iv, seg.seq);
          bytes = await decryptAes128(bytes, keyBytes, ivBytes);
        }
        return bytes;
      })
    );

    for (const segBytes of downloaded) {
      doneCount++;
      const container = detectAudioContainer(segBytes);

      if (container === 'ts') {
        const demuxed = demuxTsAudio(segBytes, tsState);
        tsState = demuxed.state;
        if (demuxed.data.byteLength > 0) {
          if (demuxed.audioType === 'mp3') {
            detectedMode = 'raw-mp3';
            rawMp3Chunks.push(demuxed.data);
          } else {
            detectedMode = 'decode-stream';
            pendingAudioBatch.push(demuxed.data);
            pendingBatchBytes += demuxed.data.byteLength;
          }
        }
      } else if (container === 'mp3') {
        detectedMode = 'raw-mp3';
        rawMp3Chunks.push(segBytes);
      } else if (container === 'mp4' || isFmp4Stream) {
        isFmp4Stream = true;
        detectedMode = 'decode-stream';
        pendingAudioBatch.push(segBytes);
        pendingBatchBytes += segBytes.byteLength;
      } else {
        // 裸 AAC / WAV / OGG / 其他浏览器可直接解码的分片
        detectedMode = 'decode-stream';
        pendingAudioBatch.push(segBytes);
        pendingBatchBytes += segBytes.byteLength;
      }

      if (detectedMode === 'decode-stream' && pendingBatchBytes >= BATCH_BYTE_LIMIT) {
        await flushDecodeBatch(isFmp4Stream);
      }
    }

    const pct = 10 + (doneCount / total) * 85;
    reportProgress(tabId, `处理回放分片 ${doneCount}/${total}...`, pct);
  }

  if (detectedMode === 'decode-stream') {
    reportProgress(tabId, '正在收尾封装 MP3...', 96);
    await flushDecodeBatch(isFmp4Stream);
  }

  if (audioCtx) {
    await closeContextSafe(audioCtx);
  }

  if (detectedMode === 'raw-mp3' && rawMp3Chunks.length > 0) {
    const blob = new Blob(rawMp3Chunks, { type: 'audio/mpeg' });
    return { blobUrl: URL.createObjectURL(blob), ext: 'mp3', size: blob.size };
  }

  if (!encoder || encodedMp3Chunks.length === 0) {
    throw new Error('未能从 M3U8 流中提取出可解码的音频轨，建议使用弹窗中的“复制 FFmpeg 命令”进行转换。');
  }

  const tail = encoder.flush();
  if (tail && tail.length > 0) {
    encodedMp3Chunks.push(new Uint8Array(tail));
  }

  const blob = new Blob(encodedMp3Chunks, { type: 'audio/mpeg' });
  return { blobUrl: URL.createObjectURL(blob), ext: 'mp3', size: blob.size };
}

/**
 * 单文件拉取与转 MP3（支持 .mp3 直存、.m4a / .aac / .mp4 / .wav / .ogg / .webm 转 MP3）
 */
async function convertSingleFileToMp3({ tabId, url, kind, forceRaw, bitrate = 128, referer, signal }) {
  checkAborted(signal);
  await registerHostReferer(tabId, url, referer);
  reportProgress(tabId, '正在下载回放媒体文件...', 5);

  const res = await fetchWithRetry(url, { signal });
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const totalBytes = parseInt(res.headers.get('content-length') || '0', 10) || 0;

  // 若实际返回的是 M3U8 文本
  if (contentType.includes('mpegurl')) {
    return convertHlsToMp3({ tabId, url, bitrate, referer, signal });
  }

  // 流式读取以便汇报下载进度
  const chunks = [];
  let loaded = 0;
  if (res.body && res.body.getReader) {
    const reader = res.body.getReader();
    while (true) {
      checkAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      if (totalBytes > 0) {
        const dlPct = 5 + (loaded / totalBytes) * (forceRaw ? 90 : 45);
        const mb = (loaded / 1048576).toFixed(1);
        const totalMb = (totalBytes / 1048576).toFixed(1);
        reportProgress(tabId, `正在下载 ${mb} MB / ${totalMb} MB...`, dlPct);
      } else {
        const mb = (loaded / 1048576).toFixed(1);
        reportProgress(tabId, `已下载 ${mb} MB...`, 25);
      }
    }
  } else {
    const ab = await res.arrayBuffer();
    chunks.push(new Uint8Array(ab));
    loaded = ab.byteLength;
  }

  let fileBytes = concatUint8Arrays(chunks);
  let magic = detectAudioContainer(fileBytes);

  // 若单个直链本身就是 MPEG-TS，先剥离音频轨
  if (!forceRaw && magic === 'ts') {
    const demuxed = demuxTsAudio(fileBytes);
    if (demuxed.data.byteLength > 0) {
      fileBytes = demuxed.data;
      magic = demuxed.audioType;
    }
  }

  // 如果原本就是标准 MP3（或者用户选择下载原始文件），零转码直接返回！
  if (forceRaw || magic === 'mp3' || contentType.includes('audio/mpeg')) {
    const outExt = forceRaw && magic !== 'mp3' ? (kind && kind !== 'unknown' ? kind : magic) : 'mp3';
    const blob = new Blob([fileBytes], { type: outExt === 'mp3' ? 'audio/mpeg' : (contentType || 'application/octet-stream') });
    return { blobUrl: URL.createObjectURL(blob), ext: outExt, size: blob.size };
  }

  // 对超大视频文件（> 260 MB）避免浏览器 decodeAudioData 内存溢出
  if (fileBytes.byteLength > 260 * 1024 * 1024) {
    throw new Error(`原视频文件过大（${(fileBytes.byteLength / 1048576).toFixed(0)} MB），浏览器内存难以直接转码。请点“下载原文件”或“复制 FFmpeg 命令”在本地 3 秒无损转 MP3。`);
  }

  reportProgress(tabId, '正在解码音轨（长课时约需数秒）...', 55);

  // 大于 35MB 的长音频使用 24kHz 采样率解码，保证人声清晰同时大幅降低内存占用
  const decodeRate = fileBytes.byteLength > 35 * 1024 * 1024 ? 24000 : 44100;
  const audioCtx = createDecoderContext(decodeRate);
  let audioBuffer;
  try {
    const ab = fileBytes.buffer.slice(fileBytes.byteOffset, fileBytes.byteOffset + fileBytes.byteLength);
    audioBuffer = await audioCtx.decodeAudioData(ab);
  } finally {
    await closeContextSafe(audioCtx);
  }

  const outRate = nearestMp3SampleRate(audioBuffer.sampleRate);
  const channels = Math.min(2, Math.max(1, audioBuffer.numberOfChannels));
  const encoder = new Mp3Encoder(channels, outRate, bitrate);
  const mp3Chunks = [];

  reportProgress(tabId, '正在编码 MP3...', 62);
  await encodeAudioBufferStreaming(encoder, channels, audioBuffer, mp3Chunks, ratio => {
    reportProgress(tabId, `正在编码 MP3 (${Math.round(ratio * 100)}%)...`, 62 + ratio * 35);
  });

  const tail = encoder.flush();
  if (tail && tail.length > 0) {
    mp3Chunks.push(new Uint8Array(tail));
  }

  const blob = new Blob(mp3Chunks, { type: 'audio/mpeg' });
  return { blobUrl: URL.createObjectURL(blob), ext: 'mp3', size: blob.size };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;

  if (msg.type === 'REVOKE_BLOB') {
    if (msg.blobUrl) {
      try {
        URL.revokeObjectURL(msg.blobUrl);
      } catch {}
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'ABORT_TAB') {
    const ctrl = activeAborters.get(msg.tabId);
    if (ctrl) {
      ctrl.abort();
      activeAborters.delete(msg.tabId);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'CONVERT_TO_MP3') {
    (async () => {
      const p = msg.payload || {};
      const ctrl = new AbortController();
      if (p.tabId != null) {
        const prev = activeAborters.get(p.tabId);
        if (prev) prev.abort();
        activeAborters.set(p.tabId, ctrl);
      }
      try {
        const isHls = p.kind === 'm3u8' || /\.m3u8(\?|#|$)/i.test(p.url || '');
        const opts = { ...p, signal: ctrl.signal };
        const res = isHls && !p.forceRaw
          ? await convertHlsToMp3(opts)
          : await convertSingleFileToMp3(opts);
        sendResponse({ ok: true, ...res });
      } catch (err) {
        sendResponse({ ok: false, canceled: err?.name === 'AbortError', error: err?.message || String(err) });
      } finally {
        if (p.tabId != null && activeAborters.get(p.tabId) === ctrl) {
          activeAborters.delete(p.tabId);
        }
      }
    })();
    return true;
  }

  return false;
});
