(() => {
  const HOOK_VERSION = '1.1.0';
  if (window.__HETANG_MP3_HOOK_VERSION__ === HOOK_VERSION) return;
  const alreadyHookedNet = Boolean(window.__HETANG_MP3_HOOK_INSTALLED__);
  window.__HETANG_MP3_HOOK_INSTALLED__ = true;
  window.__HETANG_MP3_HOOK_VERSION__ = HOOK_VERSION;

  const ORIGIN = location.origin;
  const MEDIA_EXT_RE = /\.(mp3|m4a|aac|wav|ogg|flac|m3u8|mp4|flv|webm)(\?|#|$)/i;
  const IGNORE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|ico|css|js|mjs|woff2?|ttf|eot|map|ts|m4s|vtt|srt|pdf|pptx?)(\?|#|$)/i;
  const NOISE_PATH_RE = /(\/|^)(beep|ding|ring|notify|notification|alert|danmu|prompt|tip|click|sound_effect|assets\/audio|static\/audio)[\w.-]*\.(mp3|wav|ogg|m4a)/i;
  const API_WATCH_RE = /(replay|live|playback|audio|video|media|lesson|timeline|playurl|classroom-report|record|stream|vod|presentation|summary|logs\/learn)/i;
  const KEY_HINT_RE = /(live|audio|voice|record|replay|play|media|video|stream|mp3|m3u8|url|src)/i;

  const buffer = [];
  const seenUrls = new Set();
  const capturedHeaders = {};
  let lastHref = location.href;
  let lastProbedLessonId = null;
  let cachedLessonTitle = '';
  let cachedClassroomId = null;
  let cachedCourseName = '';
  let scanningCourse = false;

  function emit(type, payload) {
    const msg = { __hetangMp3: true, type, payload };
    buffer.push(msg);
    if (buffer.length > 200) buffer.shift();
    try {
      window.postMessage(msg, ORIGIN);
    } catch {
      try {
        window.postMessage(msg, '*');
      } catch {}
    }
    if (window !== window.top) {
      try {
        window.top.postMessage(msg, '*');
      } catch {}
    }
  }

  function parseRoute(href = location.href) {
    try {
      const u = new URL(href);
      const p = u.pathname;
      let classroomId = null;
      let lessonId = null;
      let presentationId = null;

      const reportMatch = p.match(/student-lesson-report\/(\d+)\/(\d+)(?:\/(\d+))?/);
      if (reportMatch) {
        classroomId = reportMatch[1];
        lessonId = reportMatch[2];
        presentationId = reportMatch[3] || null;
      } else {
        const logMatch = p.match(/(?:studentLog|studentCards|classroom|lesson-list)\/(\d+)/i);
        if (logMatch) classroomId = logMatch[1];

        const courseMatch = p.match(/\/course\/\d+\/(\d+)/i);
        if (!classroomId && courseMatch) classroomId = courseMatch[1];

        const pbMatch = p.match(/playback\/(\d+)/);
        if (pbMatch) lessonId = pbMatch[1];

        const qCid = u.searchParams.get('classroom_id') || u.searchParams.get('classroomId');
        if (!classroomId && qCid) classroomId = qCid;

        const qLesson = u.searchParams.get('lesson_id') || u.searchParams.get('lessonId');
        if (!lessonId && qLesson) lessonId = qLesson;
      }

      if (classroomId) cachedClassroomId = classroomId;
      else if (cachedClassroomId && /yuketang\.cn/i.test(u.hostname)) {
        // 仅在子详情页回退使用缓存的 classroomId
        if (/playback|video-student|lesson-summary|replay/i.test(p)) {
          classroomId = cachedClassroomId;
        }
      }

      const isReplayPage = /student-lesson-report|playback|video-student|lesson-summary|replay/i.test(p);
      const isCoursePage = /studentLog|studentCards|\/course\//i.test(p);
      return {
        url: href,
        classroomId,
        lessonId,
        presentationId,
        isReplayPage,
        isCoursePage
      };
    } catch {
      return { url: href, classroomId: null, lessonId: null, presentationId: null, isReplayPage: false, isCoursePage: false };
    }
  }

  function guessExt(url) {
    try {
      const pathname = new URL(url, location.href).pathname;
      const m = pathname.match(/\.([a-z0-9]{2,5})$/i);
      return m ? m[1].toLowerCase() : '';
    } catch {
      return '';
    }
  }

  function inferKindFromUrl(url) {
    const ext = guessExt(url);
    if (['mp3', 'm3u8', 'm4a', 'aac', 'wav', 'ogg', 'flac', 'mp4', 'webm', 'flv'].includes(ext)) return ext;
    if (/m3u8/i.test(url)) return 'm3u8';
    if (/mp3/i.test(url)) return 'mp3';
    if (/m4a/i.test(url)) return 'm4a';
    if (/mp4/i.test(url)) return 'mp4';
    return ext || 'unknown';
  }

  function normalizeUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return null;
    if (trimmed.startsWith('blob:')) return trimmed;
    if (trimmed.startsWith('//')) return location.protocol + trimmed;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return null;
  }

  function reportMedia(rawUrl, meta = {}) {
    const url = normalizeUrl(rawUrl);
    if (!url) return;

    if (url.startsWith('blob:')) {
      emit('BLOB_DETECTED', { url, source: meta.source || 'dom', lessonId: parseRoute().lessonId });
      return;
    }

    if (IGNORE_EXT_RE.test(url) || NOISE_PATH_RE.test(url)) return;

    const ext = guessExt(url);
    const looksMedia = MEDIA_EXT_RE.test(url) || Boolean(meta.forceMedia);
    if (!looksMedia) return;

    const dedupeKey = url + '|' + (meta.source || '');
    if (seenUrls.has(dedupeKey)) return;
    seenUrls.add(dedupeKey);

    const route = parseRoute();
    emit('MEDIA_FOUND', {
      url,
      ext,
      source: meta.source || 'page-hook',
      pathHint: meta.pathHint || '',
      mimeHint: meta.mimeHint || '',
      duration: meta.duration || null,
      lessonId: route.lessonId,
      classroomId: route.classroomId,
      pageTitle: getBestTitle(),
      pageUrl: location.href,
      ts: Date.now()
    });
  }

  function getBestTitle() {
    if (cachedLessonTitle) return cachedLessonTitle;

    try {
      const candidates = [];
      const nodes = document.querySelectorAll('h1, h2, h3, [class*="title"], [class*="Title"], [class*="lesson"], [class*="header"] span, [class*="header"] div');
      for (const el of nodes) {
        if (!el || el.children.length > 2) continue;
        const text = (el.textContent || '').trim().replace(/\s+/g, ' ');
        if (text.length < 3 || text.length > 100) continue;
        if (/^(雨课堂|荷塘雨课堂|返回|返回旧版|课堂回顾|课件|全部|习题|不懂|收藏|课堂总览|课程班级|资源库|倍速|缺勤)/.test(text)) continue;
        if (/^开课时间/.test(text) || /^P\d+\s*\|/.test(text) || /^\d{2}:\d{2}/.test(text)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width > 40 && rect.height > 10 && rect.top >= 0 && rect.top < 160) {
          candidates.push({ text, top: rect.top, left: rect.left, fontSize: parseFloat(getComputedStyle(el).fontSize) || 14 });
        }
      }
      if (candidates.length) {
        candidates.sort((a, b) => b.fontSize - a.fontSize || a.top - b.top);
        const picked = candidates[0].text.replace(/开课时间.*$/, '').trim();
        if (picked.length >= 2) return picked;
      }
    } catch {}

    const docTitle = (document.title || '').trim();
    if (docTitle && docTitle !== '雨课堂' && docTitle !== '荷塘雨课堂') {
      return docTitle;
    }
    const route = parseRoute();
    return route.lessonId ? `荷塘雨课堂回放_${route.lessonId}` : '荷塘雨课堂回放';
  }

  /**
   * 递归从任意 JSON 对象中提取音视频链接列表（按优先级去重排序）
   */
  function collectMediaFromJson(obj, keyPath = '', depth = 0, out = []) {
    if (!obj || depth > 8) return out;

    if (typeof obj === 'string') {
      const u = normalizeUrl(obj);
      if (!u || u.startsWith('blob:')) return out;
      if (IGNORE_EXT_RE.test(u) || NOISE_PATH_RE.test(u)) return out;
      const isMediaExt = MEDIA_EXT_RE.test(u);
      const hasStrongAudioKey = /(live\[\d+\]\.url|audio|voice|record|replay|play_?url|m3u8|mp3)/i.test(keyPath);
      if (isMediaExt || (hasStrongAudioKey && !/\.(html?|php|jsp|aspx?)(\?|$)/i.test(u))) {
        const kind = inferKindFromUrl(u);
        let priority = 10;
        if (kind === 'mp3') priority = 100;
        else if (['m4a', 'aac', 'wav', 'ogg', 'flac'].includes(kind)) priority = 85;
        else if (kind === 'm3u8') priority = 75;
        else if (['mp4', 'webm', 'flv'].includes(kind)) priority = 55;
        if (/live\[\d+\]|audio|voice/i.test(keyPath)) priority += 15;
        out.push({ url: u, kind, pathHint: keyPath, priority });
      }
      return out;
    }

    if (Array.isArray(obj)) {
      for (let i = 0; i < Math.min(obj.length, 60); i++) {
        collectMediaFromJson(obj[i], `${keyPath}[${i}]`, depth + 1, out);
      }
      return out;
    }

    if (typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        const nextPath = keyPath ? `${keyPath}.${k}` : k;
        if (typeof v === 'string') {
          if (KEY_HINT_RE.test(nextPath) || MEDIA_EXT_RE.test(v)) {
            collectMediaFromJson(v, nextPath, depth + 1, out);
          }
        } else if (v && typeof v === 'object') {
          collectMediaFromJson(v, nextPath, depth + 1, out);
        }
      }
    }
    return out;
  }

  function scanJsonForMedia(obj, source, keyPath = '', depth = 0) {
    if (!obj || depth > 8) return;

    if (typeof obj === 'object' && !Array.isArray(obj)) {
      for (const titleKey of ['lessonTitle', 'lesson_title', 'title', 'lessonName', 'lesson_name']) {
        const val = obj[titleKey];
        if (typeof val === 'string' && val.trim().length >= 2 && val.trim().length <= 120) {
          if (!keyPath || /data|lesson|info/i.test(keyPath)) {
            if (!cachedLessonTitle || keyPath.includes('lesson')) {
              cachedLessonTitle = val.trim();
              emit('TITLE_UPDATED', { title: cachedLessonTitle, lessonId: parseRoute().lessonId });
            }
          }
        }
      }
    }

    const found = collectMediaFromJson(obj, keyPath, depth, []);
    for (const item of found) {
      reportMedia(item.url, { source, pathHint: item.pathHint, forceMedia: true });
    }
  }

  function recordHeader(name, value) {
    if (!name || value == null) return;
    const lower = String(name).toLowerCase();
    if (['xtbz', 'university-id', 'uv-id', 'x-client', 'classroom-id', 'xt-agent'].includes(lower)) {
      capturedHeaders[lower] = String(value);
      if (lower === 'classroom-id' && /^\d+$/.test(String(value))) {
        cachedClassroomId = String(value);
      }
    }
  }

  function buildAuthHeaders(classroomId = null) {
    const headers = { xtbz: capturedHeaders['xtbz'] || 'ykt' };
    for (const [k, v] of Object.entries(capturedHeaders)) {
      headers[k] = v;
    }
    if (classroomId) headers['classroom-id'] = String(classroomId);
    if (!headers['university-id']) {
      const m = document.cookie.match(/(?:^|;\s*)(?:university_id|uv_id)=([^;]+)/);
      if (m && m[1]) headers['university-id'] = decodeURIComponent(m[1]);
    }
    return headers;
  }

  async function apiGetJson(path, classroomId = null) {
    const headers = buildAuthHeaders(classroomId);
    const res = await origFetch.call(window, path, { credentials: 'include', headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    return JSON.parse(text);
  }

  async function probeLessonApis(force = false) {
    const route = parseRoute();
    if (!route.lessonId) return;
    if (!force && lastProbedLessonId === route.lessonId) return;
    lastProbedLessonId = route.lessonId;

    const endpoints = [
      `/api/v3/classroom-report/replay?lesson_id=${encodeURIComponent(route.lessonId)}&canFakeLive=1`,
      `/api/v3/classroom-report/student/lesson-info?lesson_id=${encodeURIComponent(route.lessonId)}`
    ];

    for (const ep of endpoints) {
      try {
        const json = await apiGetJson(ep, route.classroomId);
        scanJsonForMedia(json, ep.includes('replay') ? 'api-replay' : 'api-lesson-info');
      } catch {}
    }

    scanDomMedia();
  }

  // =========================================================================
  // 整门课扫描：拉取该 classroom_id 下的所有历史课堂并探测每节课的回放音频
  // =========================================================================

  async function fetchCourseName(classroomId) {
    if (cachedCourseName) return cachedCourseName;

    // 方式 1：/v2/api/web/classrooms/{cid}
    try {
      const info = await apiGetJson(`/v2/api/web/classrooms/${encodeURIComponent(classroomId)}`, classroomId);
      const d = info?.data || info;
      const name = d?.course?.name || d?.course_name || d?.name || d?.classroom_name || '';
      if (name && typeof name === 'string') {
        cachedCourseName = name.trim();
        return cachedCourseName;
      }
    } catch {}

    // 方式 2：/v2/api/web/courses/list?identity=2
    try {
      const listRes = await apiGetJson('/v2/api/web/courses/list?identity=2', classroomId);
      const list = listRes?.data?.list || listRes?.data?.courses || listRes?.list || [];
      if (Array.isArray(list)) {
        const hit = list.find(c => String(c.classroom_id || c.id) === String(classroomId));
        if (hit) {
          const name = hit.course?.name || hit.course_name || hit.name || hit.classroom_name || '';
          if (name) {
            cachedCourseName = String(name).trim();
            return cachedCourseName;
          }
        }
      }
    } catch {}

    // 方式 3：从当前页标题推断课程名前缀
    const fallbackTitle = getBestTitle();
    if (fallbackTitle && !fallbackTitle.startsWith('荷塘雨课堂回放')) {
      const trimmed = fallbackTitle.replace(/第[一二三四五六七八九十百零\d]+[讲课节次].*$/, '').trim();
      if (trimmed.length >= 2) return trimmed;
    }
    return `荷塘课程_${classroomId}`;
  }

  async function fetchAllClassroomActivities(classroomId) {
    const lessonMap = new Map();

    async function pullWithActype(actype) {
      const PAGE_SIZE = 50;
      for (let page = 0; page < 25; page++) {
        let json;
        try {
          json = await apiGetJson(
            `/v2/api/web/logs/learn/${encodeURIComponent(classroomId)}?actype=${actype}&page=${page}&offset=${PAGE_SIZE}&sort=-1`,
            classroomId
          );
        } catch {
          break;
        }
        const activities = json?.data?.activities || json?.activities || [];
        if (!Array.isArray(activities) || activities.length === 0) break;

        let addedInPage = 0;
        for (const act of activities) {
          const actType = Number(act.type);
          // type === 14 代表课堂（含直播/音频回放）；当显式传 actype=14 时全部接受
          if (actype !== 14 && actType !== 14) continue;
          const lid = String(act.courseware_id || act.lesson_id || act.id || '');
          if (!lid || lessonMap.has(lid)) continue;
          addedInPage++;
          lessonMap.set(lid, {
            lessonId: lid,
            title: String(act.title || act.name || `课堂_${lid}`).trim(),
            createTime: Number(act.create_time || act.start_time || act.created_at || 0) || 0,
            classroomId: String(classroomId)
          });
        }

        if (activities.length < PAGE_SIZE || addedInPage === 0) break;
      }
    }

    // 优先只拉取课堂类型 (actype=14)，若为空则回退拉取全部活动 (actype=-1) 再筛选 type===14
    await pullWithActype(14);
    if (lessonMap.size === 0) {
      await pullWithActype(-1);
    }

    // 按开课时间从早到晚排列（第 1 讲 -> 第 N 讲）
    const lessons = [...lessonMap.values()];
    lessons.sort((a, b) => {
      if (a.createTime && b.createTime && a.createTime !== b.createTime) {
        return a.createTime - b.createTime;
      }
      // Snowflake lessonId 本身按时间递增
      if (a.lessonId.length === b.lessonId.length) {
        return a.lessonId.localeCompare(b.lessonId);
      }
      return a.lessonId.length - b.lessonId.length;
    });
    return lessons;
  }

  function pickLessonMediaTracks(replayJson) {
    const raw = collectMediaFromJson(replayJson, '', 0, []);
    const seen = new Set();
    const deduped = [];
    for (const item of raw) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      deduped.push(item);
    }
    deduped.sort((a, b) => b.priority - a.priority);

    // 如果 data.live 数组里有多个音频分段（例如课间休息后老师重新开麦导致 2 段录音），全部保留
    const liveEntries = deduped.filter(x => /live\[\d+\]/i.test(x.pathHint) && ['mp3', 'm4a', 'aac', 'm3u8', 'mp4'].includes(x.kind));
    if (liveEntries.length >= 2) {
      return liveEntries;
    }
    return deduped.length > 0 ? [deduped[0]] : [];
  }

  async function scanWholeCourse(overrideClassroomId = null) {
    if (scanningCourse) return;
    const route = parseRoute();
    const classroomId = overrideClassroomId || route.classroomId || cachedClassroomId;

    if (!classroomId) {
      emit('COURSE_SCAN_DONE', {
        ok: false,
        error: '未能从当前页面识别出课程班级 ID（classroom_id），请先进入具体课程或课堂回放页再试。'
      });
      return;
    }

    scanningCourse = true;
    try {
      emit('COURSE_SCAN_PROGRESS', {
        classroomId,
        stage: '正在获取课程名称与课次列表...',
        done: 0,
        total: 0
      });

      const [courseName, lessons] = await Promise.all([
        fetchCourseName(classroomId),
        fetchAllClassroomActivities(classroomId)
      ]);

      if (!lessons.length) {
        emit('COURSE_SCAN_DONE', {
          ok: false,
          classroomId,
          courseName,
          error: '未在该课程下找到历史课堂记录（可能课程无课堂活动或当前账号无权限）。'
        });
        return;
      }

      const results = new Array(lessons.length);
      let completed = 0;
      const CONCURRENCY = 3;

      async function probeOne(index) {
        const lesson = lessons[index];
        let tracks = [];
        let duration = null;
        let resolvedTitle = lesson.title;

        try {
          const replayJson = await apiGetJson(
            `/api/v3/classroom-report/replay?lesson_id=${encodeURIComponent(lesson.lessonId)}&canFakeLive=1`,
            classroomId
          );
          tracks = pickLessonMediaTracks(replayJson);
          const d = replayJson?.data || replayJson;
          if (d?.lessonDuration) duration = Number(d.lessonDuration);
          else if (d?.duration) duration = Number(d.duration);
          if (d?.title && typeof d.title === 'string' && d.title.trim()) {
            resolvedTitle = d.title.trim();
          }
        } catch {}

        // 若 replay 没拿到链接，尝试兜底调 lesson-info
        if (tracks.length === 0) {
          try {
            const infoJson = await apiGetJson(
              `/api/v3/classroom-report/student/lesson-info?lesson_id=${encodeURIComponent(lesson.lessonId)}`,
              classroomId
            );
            tracks = pickLessonMediaTracks(infoJson);
            const d = infoJson?.data || infoJson;
            if (d?.title && typeof d.title === 'string' && d.title.trim()) {
              resolvedTitle = d.title.trim();
            }
          } catch {}
        }

        const expanded = [];
        if (tracks.length <= 1) {
          const t = tracks[0] || null;
          expanded.push({
            id: `${lesson.lessonId}_0`,
            lessonId: lesson.lessonId,
            index: index + 1,
            title: resolvedTitle,
            createTime: lesson.createTime,
            duration,
            url: t ? t.url : null,
            kind: t ? t.kind : null,
            hasAudio: Boolean(t),
            part: null,
            referer: `${location.origin}/v2/web/student-lesson-report/${classroomId}/${lesson.lessonId}/0`
          });
        } else {
          tracks.forEach((t, pIdx) => {
            expanded.push({
              id: `${lesson.lessonId}_${pIdx}`,
              lessonId: lesson.lessonId,
              index: index + 1,
              title: `${resolvedTitle}_分段${pIdx + 1}`,
              createTime: lesson.createTime,
              duration,
              url: t.url,
              kind: t.kind,
              hasAudio: true,
              part: pIdx + 1,
              referer: `${location.origin}/v2/web/student-lesson-report/${classroomId}/${lesson.lessonId}/0`
            });
          });
        }

        results[index] = expanded;
        completed++;
        emit('COURSE_SCAN_PROGRESS', {
          classroomId,
          courseName,
          stage: `正在探测回放音频 ${completed}/${lessons.length}：${resolvedTitle}`,
          done: completed,
          total: lessons.length
        });
      }

      // 限流并发扫描，避免高频请求
      let cursor = 0;
      async function worker() {
        while (cursor < lessons.length) {
          const idx = cursor++;
          await probeOne(idx);
          await new Promise(r => setTimeout(r, 120));
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, lessons.length) }, worker));

      const flatLessons = results.flat().filter(Boolean);
      const audioCount = flatLessons.filter(l => l.hasAudio).length;

      emit('COURSE_SCAN_DONE', {
        ok: true,
        classroomId: String(classroomId),
        courseName,
        totalLessons: lessons.length,
        audioCount,
        lessons: flatLessons
      });
    } catch (err) {
      emit('COURSE_SCAN_DONE', {
        ok: false,
        classroomId: String(classroomId),
        error: `扫描整门课失败：${err?.message || err}`
      });
    } finally {
      scanningCourse = false;
    }
  }

  function scanDomMedia() {
    try {
      const els = document.querySelectorAll('audio, video');
      for (const el of els) {
        const src = el.currentSrc || el.src;
        if (src) {
          reportMedia(src, {
            source: 'dom-media',
            duration: Number.isFinite(el.duration) ? el.duration : null,
            forceMedia: !src.startsWith('blob:')
          });
        }
        const sources = el.querySelectorAll('source');
        for (const s of sources) {
          if (s.src) {
            reportMedia(s.src, { source: 'dom-source', mimeHint: s.type || '', forceMedia: true });
          }
        }
      }
    } catch {}
  }

  // 1. 拦截 window.fetch（避免扩展热重载时重复包裹）
  const origFetch = window.__HETANG_ORIG_FETCH__ || window.fetch;
  window.__HETANG_ORIG_FETCH__ = origFetch;
  if (!alreadyHookedNet) {
  window.fetch = async function (...args) {
    let url = '';
    try {
      const req = args[0];
      const init = args[1];
      url = typeof req === 'string' ? req : (req && req.url) || '';

      if (init && init.headers) {
        if (init.headers instanceof Headers) {
          init.headers.forEach((v, k) => recordHeader(k, v));
        } else if (Array.isArray(init.headers)) {
          init.headers.forEach(([k, v]) => recordHeader(k, v));
        } else if (typeof init.headers === 'object') {
          Object.entries(init.headers).forEach(([k, v]) => recordHeader(k, v));
        }
      }

      if (MEDIA_EXT_RE.test(url)) {
        reportMedia(url, { source: 'fetch-direct', forceMedia: true });
      }
    } catch {}

    const response = await origFetch.apply(this, args);

    try {
      if (url && API_WATCH_RE.test(url)) {
        const ct = (response.headers && response.headers.get('content-type')) || '';
        if (/json|text|javascript/i.test(ct) || !ct) {
          response.clone().text().then(text => {
            if (!text || text.length > 5_000_000) return;
            try {
              const json = JSON.parse(text);
              scanJsonForMedia(json, 'fetch-json');
            } catch {}
          }).catch(() => {});
        } else if (/audio|mpegurl|video/i.test(ct)) {
          reportMedia(url, { source: 'fetch-media', mimeHint: ct, forceMedia: true });
        }
      }
    } catch {}

    return response;
  };

  // 2. 拦截 XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try {
      this.__hetangUrl = typeof url === 'string' ? url : String(url || '');
      if (MEDIA_EXT_RE.test(this.__hetangUrl)) {
        reportMedia(this.__hetangUrl, { source: 'xhr-direct', forceMedia: true });
      }
    } catch {}
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      recordHeader(name, value);
    } catch {}
    return origSetHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    try {
      const targetUrl = this.__hetangUrl || '';
      if (targetUrl && (API_WATCH_RE.test(targetUrl) || MEDIA_EXT_RE.test(targetUrl))) {
        this.addEventListener('load', () => {
          try {
            const ct = this.getResponseHeader('content-type') || '';
            if (/audio|mpegurl|video/i.test(ct)) {
              reportMedia(this.responseURL || targetUrl, { source: 'xhr-media', mimeHint: ct, forceMedia: true });
              return;
            }
            if (this.responseType === '' || this.responseType === 'text') {
              const txt = this.responseText;
              if (txt && txt.length < 5_000_000) {
                const json = JSON.parse(txt);
                scanJsonForMedia(json, 'xhr-json');
              }
            } else if (this.responseType === 'json' && this.response) {
              scanJsonForMedia(this.response, 'xhr-json');
            }
          } catch {}
        });
      }
    } catch {}
    return origSend.apply(this, args);
  };

  // 3. 拦截原生媒体播放事件
  for (const evt of ['play', 'loadedmetadata', 'canplay']) {
    document.addEventListener(evt, e => {
      try {
        const el = e.target;
        if (!el || (el.tagName !== 'AUDIO' && el.tagName !== 'VIDEO')) return;
        const src = el.currentSrc || el.src;
        if (src) {
          reportMedia(src, {
            source: 'dom-media',
            duration: Number.isFinite(el.duration) ? el.duration : null,
            forceMedia: !src.startsWith('blob:')
          });
        }
      } catch {}
    }, true);
  }

  // 4. PerformanceObserver 监听所有媒体资源加载
  try {
    const po = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry && entry.name && MEDIA_EXT_RE.test(entry.name)) {
          reportMedia(entry.name, { source: 'perf-resource', forceMedia: true });
        }
      }
    });
    po.observe({ type: 'resource', buffered: true });
  } catch {}

  // 5. 监听 Vue Router / SPA 路由变化
  function onRouteMaybeChanged() {
    if (location.href === lastHref) return;
    const prevRoute = parseRoute(lastHref);
    lastHref = location.href;
    const nextRoute = parseRoute(lastHref);
    if (prevRoute.lessonId !== nextRoute.lessonId) {
      cachedLessonTitle = '';
      seenUrls.clear();
      lastProbedLessonId = null;
    }
    if (prevRoute.classroomId && nextRoute.classroomId && prevRoute.classroomId !== nextRoute.classroomId) {
      cachedCourseName = '';
    }
    emit('ROUTE_CHANGED', { ...nextRoute, title: getBestTitle() });
    if (nextRoute.lessonId) {
      setTimeout(() => probeLessonApis(false), 600);
    }
  }

  const origPushState = history.pushState;
  history.pushState = function (...args) {
    const r = origPushState.apply(this, args);
    onRouteMaybeChanged();
    return r;
  };
  const origReplaceState = history.replaceState;
  history.replaceState = function (...args) {
    const r = origReplaceState.apply(this, args);
    onRouteMaybeChanged();
    return r;
  };
  window.addEventListener('popstate', onRouteMaybeChanged);
  setInterval(onRouteMaybeChanged, 1500);
  } // end if (!alreadyHookedNet)

  // 6. 响应来自 content.js 的指令（仅在顶层窗口执行整门课扫描，避免 iframe 重复执行）
  window.addEventListener('message', event => {
    if (!event.data || !event.data.__hetangMp3Cmd) return;
    const { type, payload } = event.data;
    if (type === 'SYNC_REQUEST') {
      const route = parseRoute();
      emit('ROUTE_CHANGED', { ...route, title: getBestTitle() });
      for (const item of buffer.slice()) {
        if (item.type === 'MEDIA_FOUND' || item.type === 'BLOB_DETECTED' || item.type === 'TITLE_UPDATED') {
          try {
            window.postMessage(item, ORIGIN);
          } catch {}
        }
      }
      scanDomMedia();
      if (route.lessonId) probeLessonApis(false);
    } else if (type === 'PROBE_NOW') {
      seenUrls.clear();
      probeLessonApis(true);
    } else if (type === 'SCAN_COURSE') {
      if (window === window.top) {
        scanWholeCourse(payload?.classroomId || null);
      }
    } else if (type === 'TRIGGER_MUTED_PLAY') {
      try {
        const media = document.querySelector('audio, video');
        if (media) {
          const prevMuted = media.muted;
          media.muted = true;
          const p = media.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              setTimeout(() => {
                media.pause();
                media.muted = prevMuted;
                scanDomMedia();
              }, 800);
            }).catch(() => {
              media.muted = prevMuted;
            });
          }
        }
        if (!media) {
          const playBtn = document.querySelector('[class*="play-btn"], [class*="playBtn"], .play-icon, button[aria-label*="play" i]');
          if (playBtn) playBtn.click();
        }
      } catch {}
    }
  });

  // 初始启动探测
  const initRoute = parseRoute();
  emit('ROUTE_CHANGED', { ...initRoute, title: getBestTitle() });
  if (initRoute.lessonId) {
    setTimeout(() => probeLessonApis(false), 700);
  }
  window.addEventListener('DOMContentLoaded', () => {
    emit('ROUTE_CHANGED', { ...parseRoute(), title: getBestTitle() });
    scanDomMedia();
  });
})();
