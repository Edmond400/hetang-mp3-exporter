// lib/ts-demuxer.js
// 纯 JS 容器检测、MPEG-TS 音频流解复用（支持 AAC/MP3）、HLS M3U8 解析与 AES-128 解密

export function concatUint8Arrays(arrays) {
  let total = 0;
  for (const a of arrays) total += a.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.byteLength;
  }
  return out;
}

export function detectAudioContainer(u8) {
  if (!u8 || u8.length < 4) return 'unknown';

  // 检查 MPEG-TS (188 字节包，0x47 同步字节)
  if (u8.length >= 376 && u8[0] === 0x47 && u8[188] === 0x47) {
    return 'ts';
  }
  // 在前 188 字节内搜索 TS 同步点
  if (u8.length >= 564) {
    for (let i = 0; i < 188; i++) {
      if (u8[i] === 0x47 && u8[i + 188] === 0x47 && u8[i + 376] === 0x47) {
        return 'ts';
      }
    }
  }

  // 跳过 ID3v2 标签头再判断
  let offset = 0;
  if (u8.length >= 10 && u8[0] === 0x49 && u8[1] === 0x44 && u8[2] === 0x33) {
    const id3Size =
      ((u8[6] & 0x7f) << 21) |
      ((u8[7] & 0x7f) << 14) |
      ((u8[8] & 0x7f) << 7) |
      (u8[9] & 0x7f);
    offset = 10 + id3Size;
    if (offset >= u8.length - 2) return 'mp3';
  }

  const b0 = u8[offset];
  const b1 = u8[offset + 1];

  // ADTS AAC: 12-bit syncword 0xFFF, layer bits == 00
  if (b0 === 0xff && (b1 & 0xf6) === 0xf0) {
    return 'aac';
  }

  // MP3 (MPEG Layer III): sync 11 bits (0xFFE0), layer == 01 (Layer III)
  if (b0 === 0xff && (b1 & 0xe0) === 0xe0 && ((b1 >> 1) & 0x03) === 1) {
    return 'mp3';
  }

  // 如果带有 ID3 标签且非 ADTS，通常为 MP3
  if (offset > 0) return 'mp3';

  // MP4 / M4A / fMP4
  if (u8.length >= 8) {
    const box = String.fromCharCode(u8[4], u8[5], u8[6], u8[7]);
    if (box === 'ftyp' || box === 'moof' || box === 'styp' || box === 'moov') {
      return 'mp4';
    }
  }

  // WAV
  if (
    u8.length >= 12 &&
    u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
    u8[8] === 0x57 && u8[9] === 0x41 && u8[10] === 0x56 && u8[11] === 0x45
  ) {
    return 'wav';
  }

  // OGG
  if (u8[0] === 0x4f && u8[1] === 0x67 && u8[2] === 0x67 && u8[3] === 0x53) {
    return 'ogg';
  }

  // FLAC
  if (u8[0] === 0x66 && u8[1] === 0x4c && u8[2] === 0x61 && u8[3] === 0x43) {
    return 'flac';
  }

  // WebM / Matroska
  if (u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3) {
    return 'webm';
  }

  return 'unknown';
}

/**
 * 从 MPEG-TS 数据中提取纯音频基本流（自动剥离视频流）
 * @param {Uint8Array} buf - MPEG-TS 字节流
 * @param {object} state - 可在多个分片间复用的 { pmtPid, audioPid, audioType }
 * @returns {{ audioType: 'aac'|'mp3'|'unknown', data: Uint8Array, state: object }}
 */
export function demuxTsAudio(buf, state = {}) {
  const ctx = {
    pmtPid: state.pmtPid ?? -1,
    audioPid: state.audioPid ?? -1,
    audioType: state.audioType ?? 'unknown'
  };

  let start = 0;
  const maxSyncSearch = Math.min(buf.length - 188, 376);
  while (start < maxSyncSearch) {
    if (buf[start] === 0x47 && (start + 188 >= buf.length || buf[start + 188] === 0x47)) {
      break;
    }
    start++;
  }

  const audioChunks = [];
  let inPes = false;

  // 第一遍：若尚未发现 audioPid，先扫描 PAT/PMT 或音频 PES stream_id (0xC0..0xDF)
  const scanForPid = () => {
    for (let pos = start; pos + 188 <= buf.length; pos += 188) {
      if (buf[pos] !== 0x47) continue;
      const pusi = (buf[pos + 1] & 0x40) !== 0;
      const pid = ((buf[pos + 1] & 0x1f) << 8) | buf[pos + 2];
      const afc = (buf[pos + 3] & 0x30) >> 4;
      if (afc === 0 || afc === 2) continue;

      let idx = pos + 4;
      if (afc === 3) {
        const adaptLen = buf[idx];
        idx += 1 + adaptLen;
      }
      if (idx >= pos + 188) continue;

      if (pid === 0x0000 && pusi) {
        idx += 1 + buf[idx]; // pointer_field
        if (idx + 8 < pos + 188 && buf[idx] === 0x00) {
          const sectionLen = ((buf[idx + 1] & 0x0f) << 8) | buf[idx + 2];
          const end = Math.min(pos + 188, idx + 3 + sectionLen - 4);
          for (let p = idx + 8; p + 4 <= end; p += 4) {
            const progNum = (buf[p] << 8) | buf[p + 1];
            const candidatePmt = ((buf[p + 2] & 0x1f) << 8) | buf[p + 3];
            if (progNum !== 0) {
              ctx.pmtPid = candidatePmt;
              break;
            }
          }
        }
      } else if (ctx.pmtPid !== -1 && pid === ctx.pmtPid && pusi) {
        idx += 1 + buf[idx]; // pointer_field
        if (idx + 12 < pos + 188 && buf[idx] === 0x02) {
          const sectionLen = ((buf[idx + 1] & 0x0f) << 8) | buf[idx + 2];
          const progInfoLen = ((buf[idx + 10] & 0x0f) << 8) | buf[idx + 11];
          const end = Math.min(pos + 188, idx + 3 + sectionLen - 4);
          let p = idx + 12 + progInfoLen;
          while (p + 5 <= end) {
            const streamType = buf[p];
            const elemPid = ((buf[p + 1] & 0x1f) << 8) | buf[p + 2];
            const esInfoLen = ((buf[p + 3] & 0x0f) << 8) | buf[p + 4];
            if (streamType === 0x0f || streamType === 0x11) {
              ctx.audioPid = elemPid;
              ctx.audioType = 'aac';
              return;
            }
            if (streamType === 0x03 || streamType === 0x04) {
              ctx.audioPid = elemPid;
              ctx.audioType = 'mp3';
              return;
            }
            p += 5 + esInfoLen;
          }
        }
      } else if (ctx.audioPid === -1 && pusi && idx + 9 < pos + 188) {
        // 兜底：无 PAT/PMT 时直接通过 PES 音频流 ID (0xC0~0xDF) 识别
        if (buf[idx] === 0x00 && buf[idx + 1] === 0x00 && buf[idx + 2] === 0x01) {
          const streamId = buf[idx + 3];
          if (streamId >= 0xc0 && streamId <= 0xdf) {
            ctx.audioPid = pid;
            const pesHeaderLen = buf[idx + 8];
            const esPos = idx + 9 + pesHeaderLen;
            if (esPos + 2 <= pos + 188) {
              const b0 = buf[esPos];
              const b1 = buf[esPos + 1];
              if (b0 === 0xff && (b1 & 0xf6) === 0xf0) ctx.audioType = 'aac';
              else if (b0 === 0xff && (b1 & 0xe0) === 0xe0 && ((b1 >> 1) & 3) === 1) ctx.audioType = 'mp3';
            }
          }
        }
      }
    }
  };

  if (ctx.audioPid === -1) {
    scanForPid();
  }

  if (ctx.audioPid === -1) {
    return { audioType: 'unknown', data: new Uint8Array(0), state: ctx };
  }

  // 第二遍：提取音频 PID 下的全部 PES 载荷
  for (let pos = start; pos + 188 <= buf.length; pos += 188) {
    if (buf[pos] !== 0x47) continue;
    const pid = ((buf[pos + 1] & 0x1f) << 8) | buf[pos + 2];
    if (pid !== ctx.audioPid) continue;

    const pusi = (buf[pos + 1] & 0x40) !== 0;
    const afc = (buf[pos + 3] & 0x30) >> 4;
    if (afc === 0 || afc === 2) continue;

    let idx = pos + 4;
    if (afc === 3) {
      const adaptLen = buf[idx];
      idx += 1 + adaptLen;
    }
    if (idx >= pos + 188) continue;

    if (pusi) {
      if (idx + 9 <= pos + 188 && buf[idx] === 0x00 && buf[idx + 1] === 0x00 && buf[idx + 2] === 0x01) {
        const pesHeaderLen = buf[idx + 8];
        const esStart = idx + 9 + pesHeaderLen;
        inPes = true;
        if (esStart < pos + 188) {
          audioChunks.push(buf.subarray(esStart, pos + 188));
        }
      }
    } else if (inPes) {
      audioChunks.push(buf.subarray(idx, pos + 188));
    }
  }

  const data = concatUint8Arrays(audioChunks);
  if (ctx.audioType === 'unknown' && data.length >= 4) {
    const detected = detectAudioContainer(data);
    if (detected === 'aac' || detected === 'mp3') ctx.audioType = detected;
  }

  return { audioType: ctx.audioType, data, state: ctx };
}

/**
 * 解析 M3U8 属性列表，例如 METHOD=AES-128,URI="https://...",IV=0x...
 */
function parseAttributes(str) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/gi;
  let m;
  while ((m = re.exec(str)) !== null) {
    attrs[m[1].toUpperCase()] = m[3] !== undefined ? m[3] : m[4];
  }
  return attrs;
}

function resolveUrl(uri, baseUrl) {
  try {
    return new URL(uri, baseUrl).href;
  } catch {
    return uri;
  }
}

/**
 * 解析 HLS M3U8（同时支持 Master Playlist 与 Media Playlist）
 */
export function parseM3u8(text, baseUrl) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  // 判断是否为 Master Playlist
  const audioTracks = [];
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      if (attrs.TYPE === 'AUDIO' && attrs.URI) {
        audioTracks.push({
          uri: resolveUrl(attrs.URI, baseUrl),
          name: attrs.NAME || '',
          default: attrs.DEFAULT === 'YES'
        });
      }
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      const next = lines[i + 1];
      if (next && !next.startsWith('#')) {
        variants.push({
          uri: resolveUrl(next, baseUrl),
          bandwidth: parseInt(attrs.BANDWIDTH || '0', 10) || 0,
          codecs: attrs.CODECS || ''
        });
      }
    }
  }

  if (audioTracks.length > 0 || variants.length > 0) {
    // 优先独立的纯音频流；否则选带宽最小的变体以最快提取音频
    let chosenUrl = null;
    if (audioTracks.length > 0) {
      const def = audioTracks.find(a => a.default) || audioTracks[0];
      chosenUrl = def.uri;
    } else {
      variants.sort((a, b) => a.bandwidth - b.bandwidth);
      chosenUrl = variants[0].uri;
    }
    return { isMaster: true, nextUrl: chosenUrl, audioTracks, variants };
  }

  // Media Playlist
  let mediaSequence = 0;
  let currentKey = null;
  let initMapUrl = null;
  let pendingDuration = 0;
  let pendingByteRange = null;
  let lastByteEnd = 0;
  const segments = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = parseInt(line.split(':')[1], 10) || 0;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs.URI) initMapUrl = resolveUrl(attrs.URI, baseUrl);
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      if (attrs.METHOD === 'NONE') {
        currentKey = null;
      } else {
        currentKey = {
          method: attrs.METHOD || 'AES-128',
          uri: attrs.URI ? resolveUrl(attrs.URI, baseUrl) : null,
          iv: attrs.IV || null
        };
      }
    } else if (line.startsWith('#EXTINF:')) {
      pendingDuration = parseFloat(line.slice('#EXTINF:'.length).split(',')[0]) || 0;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const val = line.slice('#EXT-X-BYTERANGE:'.length);
      const [lenStr, offStr] = val.split('@');
      const len = parseInt(lenStr, 10);
      const offset = offStr !== undefined ? parseInt(offStr, 10) : lastByteEnd;
      pendingByteRange = { offset, length: len };
      lastByteEnd = offset + len;
    } else if (!line.startsWith('#')) {
      const seq = mediaSequence + segments.length;
      segments.push({
        url: resolveUrl(line, baseUrl),
        duration: pendingDuration,
        seq,
        key: currentKey ? { ...currentKey } : null,
        byteRange: pendingByteRange
      });
      pendingDuration = 0;
      pendingByteRange = null;
    }
  }

  return { isMaster: false, initMapUrl, mediaSequence, segments };
}

export function buildAesIv(ivHex, seq) {
  const iv = new Uint8Array(16);
  if (ivHex) {
    const clean = ivHex.replace(/^0x/i, '').padStart(32, '0').slice(-32);
    for (let i = 0; i < 16; i++) {
      iv[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return iv;
  }
  // 默认 IV 为大端序的 media sequence
  let n = BigInt(seq);
  for (let i = 15; i >= 0; i--) {
    iv[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return iv;
}

export async function decryptAes128(encryptedBytes, rawKeyBytes, ivBytes) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    rawKeyBytes,
    { name: 'AES-CBC' },
    false,
    ['decrypt']
  );
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-CBC', iv: ivBytes },
    cryptoKey,
    encryptedBytes
  );
  return new Uint8Array(decrypted);
}
