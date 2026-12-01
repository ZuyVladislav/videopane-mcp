import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { ReadResourceResultSchema } from '@modelcontextprotocol/sdk/types.js';

const IS_SIDECAR = typeof window !== 'undefined' && window.__VIDEOPANE_TRANSPORT__ === 'sidecar';

const el = {
  dropZone: document.getElementById('dropZone'),
  extBadge: document.getElementById('extBadge'),
  fileTitle: document.getElementById('fileTitle'),
  btnTogglePicker: document.getElementById('btnTogglePicker'),
  btnFfplay: document.getElementById('btnFfplay'),
  btnSystem: document.getElementById('btnSystem'),
  btnConvert: document.getElementById('btnConvert'),

  playerWrap: document.getElementById('playerWrap'),
  video: document.getElementById('videoEl'),
  stageOverlay: document.getElementById('stageOverlay'),
  overlayTitle: document.getElementById('overlayTitle'),
  progressBox: document.getElementById('progressBox'),
  progressFill: document.getElementById('progressFill'),
  progressMode: document.getElementById('progressMode'),
  progressPercent: document.getElementById('progressPercent'),
  overlayDesc: document.getElementById('overlayDesc'),
  btnOverlayFfplay: document.getElementById('btnOverlayFfplay'),
  btnOverlayPicker: document.getElementById('btnOverlayPicker'),

  speedGroup: document.getElementById('speedGroup'),
  btnStepBack5: document.getElementById('btnStepBack5'),
  btnStepFrameBack: document.getElementById('btnStepFrameBack'),
  btnStepFrameFwd: document.getElementById('btnStepFrameFwd'),
  btnStepFwd5: document.getElementById('btnStepFwd5'),
  btnSnapshot: document.getElementById('btnSnapshot'),

  snapshotBar: document.getElementById('snapshotBar'),
  snapshotImg: document.getElementById('snapshotImg'),
  snapshotInfo: document.getElementById('snapshotInfo'),
  snapshotDownload: document.getElementById('snapshotDownload'),
  btnCloseSnapshot: document.getElementById('btnCloseSnapshot'),
  metaBar: document.getElementById('metaBar'),

  pickerWrap: document.getElementById('pickerWrap'),
  viewerFallbackPanel: document.getElementById('viewerFallbackPanel'),
  viewerFallbackTitle: document.getElementById('viewerFallbackTitle'),
  viewerFallbackDesc: document.getElementById('viewerFallbackDesc'),
  matchedPathsList: document.getElementById('matchedPathsList'),
  btnBackToPlayer: document.getElementById('btnBackToPlayer'),
  pathForm: document.getElementById('pathForm'),
  pathInput: document.getElementById('pathInput'),
  recentPanel: document.getElementById('recentPanel'),
  recentList: document.getElementById('recentList'),
  btnUpDir: document.getElementById('btnUpDir'),
  rootsRow: document.getElementById('rootsRow'),
  cwdLine: document.getElementById('cwdLine'),
  browseList: document.getElementById('browseList'),

  statusMsg: document.getElementById('statusMsg'),
  cacheInfo: document.getElementById('cacheInfo'),
  btnClearCache: document.getElementById('btnClearCache'),
};

let app = null;
let currentState = null;
let loadedStreamKey = null;
let pickerMode = false;
let browseDir = null;
let browseParent = null;
let pollTimer = null;
let heartbeatTimer = null;
let snapshotBlobUrl = null;
let viewerFallbackInfo = null;
let handledViewerUri = null;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function setStatus(text, kind = '') {
  el.statusMsg.textContent = text || '';
  el.statusMsg.className = kind ? `status-msg ${kind}` : 'status-msg';
}

function applyThemeContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

async function callTool(name, args = {}) {
  if (IS_SIDECAR) {
    const resp = await fetch('./api/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: name, args }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data?.ok === false) {
      const err = new Error(data?.error || `Ошибка sidecar bridge (${resp.status})`);
      err.code = data?.code || 'ERROR';
      throw err;
    }
    return data?.result ?? data ?? {};
  }

  if (!app) {
    throw new Error('MCP App не подключен');
  }
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const msg = res?.structuredContent?.error || res?.content?.[0]?.text || 'Ошибка вызова инструмента';
    const err = new Error(msg);
    err.code = res?.structuredContent?.code || 'ERROR';
    throw err;
  }
  return res?.structuredContent ?? {};
}

function buildStreamUrl(state) {
  if (!state?.id) return '';
  if (IS_SIDECAR) {
    return `./api/stream/${encodeURIComponent(state.id)}?v=${encodeURIComponent(state.id)}`;
  }
  if (state.bridge?.origin && state.bridge?.token) {
    return `${state.bridge.origin}/api/stream/${encodeURIComponent(state.id)}?token=${encodeURIComponent(state.bridge.token)}`;
  }
  return '';
}

function buildFrameUrl(state, timeSec) {
  if (!state?.id) return '';
  const t = Math.max(0, Number(timeSec) || 0).toFixed(3);
  if (IS_SIDECAR) {
    return `./api/frame/${encodeURIComponent(state.id)}?t=${encodeURIComponent(t)}`;
  }
  if (state.bridge?.origin && state.bridge?.token) {
    return `${state.bridge.origin}/api/frame/${encodeURIComponent(state.id)}?t=${encodeURIComponent(t)}&token=${encodeURIComponent(state.bridge.token)}`;
  }
  return '';
}

function stopPoll() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function schedulePoll(ms = 400) {
  stopPoll();
  pollTimer = setTimeout(async () => {
    try {
      const next = await callTool('videopane_ui_status', { visible: true });
      applyState(next);
    } catch {
      // Retry quietly on transient poll hiccup while transcoding.
      if (currentState?.status === 'transcoding') schedulePoll(1000);
    }
  }, ms);
}

function resetVideoElement() {
  loadedStreamKey = null;
  el.video.pause();
  el.video.removeAttribute('src');
  el.video.load();
}

function closeSnapshotBar() {
  if (snapshotBlobUrl) {
    URL.revokeObjectURL(snapshotBlobUrl);
    snapshotBlobUrl = null;
  }
  el.snapshotImg.removeAttribute('src');
  el.snapshotBar.hidden = true;
}

function renderMeta(state) {
  el.metaBar.textContent = '';
  const items = [];
  if (state.width && state.height) items.push(`${state.width}x${state.height}`);
  if (state.fps) items.push(`${Number(state.fps).toFixed(state.fps % 1 === 0 ? 0 : 1)} fps`);
  if (state.durationSec) items.push(formatDuration(state.durationSec));
  if (state.vcodec) items.push(state.acodec ? `${state.vcodec} + ${state.acodec}` : state.vcodec);
  if (state.bitrateKbps) items.push(`${state.bitrateKbps} кбит/с`);
  if (state.size) items.push(formatBytes(state.size));
  const modeLabel = state.progress?.mode || state.strategy || 'transcode';
  const encLabel = state.progress?.encoder ? ` (${state.progress.encoder})` : '';
  items.push(`режим: ${modeLabel}${encLabel}`);

  for (const text of items) {
    const span = document.createElement('span');
    span.className = 'pill';
    span.textContent = text;
    el.metaBar.appendChild(span);
  }
}

function renderRecent(list) {
  const arr = Array.isArray(list) ? list : [];
  el.recentList.textContent = '';
  el.recentPanel.hidden = arr.length === 0;
  for (const item of arr) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'list-item';
    btn.title = item.path;

    const tag = document.createElement('span');
    tag.className = 'item-tag vid';
    tag.textContent = (item.extension || 'VID').toUpperCase();

    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = item.name || item.path;

    const sub = document.createElement('span');
    sub.className = 'item-sub';
    const subParts = [];
    if (item.durationSec) subParts.push(formatDuration(item.durationSec));
    if (item.size) subParts.push(formatBytes(item.size));
    sub.textContent = subParts.join(' · ');

    btn.append(tag, name, sub);
    btn.addEventListener('click', () => openVideoPath(item.path));
    el.recentList.appendChild(btn);
  }
}

function renderViewerFallback() {
  if (!viewerFallbackInfo) {
    el.viewerFallbackPanel.hidden = true;
    return;
  }
  el.viewerFallbackPanel.hidden = false;
  el.viewerFallbackTitle.textContent = `Файл из редактора: ${viewerFallbackInfo.name || 'видео'}`;
  el.viewerFallbackDesc.textContent = viewerFallbackInfo.reason || 'Выберите файл из найденных на диске или укажите путь ниже.';
  el.matchedPathsList.textContent = '';
  for (const m of viewerFallbackInfo.matches || []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'list-item';
    btn.title = m.path;

    const tag = document.createElement('span');
    tag.className = 'item-tag vid';
    tag.textContent = 'ОТКРЫТЬ';

    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = m.path;

    const sub = document.createElement('span');
    sub.className = 'item-sub';
    sub.textContent = m.size ? formatBytes(m.size) : '';

    btn.append(tag, name, sub);
    btn.addEventListener('click', () => openVideoPath(m.path));
    el.matchedPathsList.appendChild(btn);
  }
}

async function loadBrowse(dir = browseDir) {
  try {
    const data = await callTool('videopane_ui_browse', dir ? { dir } : {});
    browseDir = data.currentDir;
    browseParent = data.parentDir;
    el.cwdLine.textContent = data.currentDir || '';
    el.btnUpDir.disabled = !data.parentDir;

    el.rootsRow.textContent = '';
    for (const r of data.quickRoots || []) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = r.label;
      b.addEventListener('click', () => loadBrowse(r.path));
      el.rootsRow.appendChild(b);
    }

    el.browseList.textContent = '';
    for (const d of data.dirs || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'list-item';
      const tag = document.createElement('span');
      tag.className = 'item-tag';
      tag.textContent = 'DIR';
      const name = document.createElement('span');
      name.className = 'item-name';
      name.textContent = d.name;
      btn.append(tag, name);
      btn.addEventListener('click', () => loadBrowse(d.path));
      el.browseList.appendChild(btn);
    }

    for (const v of data.videos || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'list-item';
      btn.title = v.path;
      const tag = document.createElement('span');
      tag.className = 'item-tag vid';
      tag.textContent = (v.extension || 'VID').replace(/^\./, '').toUpperCase();
      const name = document.createElement('span');
      name.className = 'item-name';
      name.textContent = v.name;
      const sub = document.createElement('span');
      sub.className = 'item-sub';
      sub.textContent = formatBytes(v.size);
      btn.append(tag, name, sub);
      btn.addEventListener('click', () => openVideoPath(v.path));
      el.browseList.appendChild(btn);
    }

    if ((data.dirs?.length || 0) === 0 && (data.videos?.length || 0) === 0) {
      const empty = document.createElement('div');
      empty.style.padding = '8px';
      empty.style.color = 'var(--muted)';
      empty.textContent = 'В этой папке нет поддерживаемых видеофайлов.';
      el.browseList.appendChild(empty);
    }
  } catch (err) {
    setStatus(err?.message || 'Ошибка чтения папки', 'err');
  }
}

function setPickerVisible(show) {
  pickerMode = Boolean(show);
  el.pickerWrap.hidden = !pickerMode;
  el.playerWrap.hidden = pickerMode || !currentState?.open;
  el.btnTogglePicker.textContent = pickerMode && currentState?.open ? 'К видео' : 'Открыть';
  el.btnBackToPlayer.hidden = !currentState?.open;
  if (pickerMode && el.browseList.childElementCount === 0) {
    loadBrowse();
  }
}

function applyState(state, { forceShowPlayer = false } = {}) {
  if (!state || typeof state !== 'object') return;
  currentState = state;

  if (state.cache) {
    el.cacheInfo.textContent = `Кэш: ${state.cache.files || 0} (${formatBytes(state.cache.bytes || 0)})`;
  }
  renderRecent(state.recent);

  const hasVideo = Boolean(state.open);
  el.extBadge.hidden = !hasVideo;
  el.btnFfplay.disabled = !hasVideo;
  el.btnSystem.disabled = !hasVideo;
  el.btnConvert.disabled = !hasVideo;

  if (!hasVideo) {
    el.fileTitle.textContent = 'Видео не выбрано';
    el.fileTitle.title = '';
    resetVideoElement();
    closeSnapshotBar();
    stopPoll();
    setPickerVisible(true);
    return;
  }

  el.extBadge.textContent = (state.extension || 'VID').toUpperCase();
  el.fileTitle.textContent = state.name || 'Видео';
  el.fileTitle.title = state.sourcePath || '';
  if (state.sourcePath) {
    el.pathInput.value = state.sourcePath;
  }

  if (forceShowPlayer) {
    viewerFallbackInfo = null;
    el.viewerFallbackPanel.hidden = true;
    pickerMode = false;
  }

  setPickerVisible(pickerMode);
  renderMeta(state);

  if (state.status === 'transcoding' || state.status === 'probing') {
    const pct = Math.max(0, Math.min(100, Number(state.progress?.percent ?? 0)));
    el.stageOverlay.hidden = false;
    el.progressBox.hidden = false;
    el.overlayTitle.textContent = state.strategy === 'remux'
      ? 'Перепаковка контейнера в MP4...'
      : 'Подготовка видеопотока через ffmpeg...';
    el.progressFill.style.width = `${pct}%`;
    const speedPart = state.progress?.speed ? ` · ${state.progress.speed}` : '';
    const fpsPart = state.progress?.fps ? ` · ${Math.round(state.progress.fps)} fps` : '';
    el.progressMode.textContent = `${state.progress?.encoder || state.strategy || 'ffmpeg'}${speedPart}${fpsPart}`;
    el.progressPercent.textContent = `${pct}%`;
    el.overlayDesc.textContent = state.strategyReason || 'Перекодирование с сохранением в локальный кэш для плавной перемотки.';
    setStatus(`Подготовка потока: ${pct}%`);
    schedulePoll(350);
    return;
  }

  if (state.status === 'error') {
    stopPoll();
    resetVideoElement();
    el.stageOverlay.hidden = false;
    el.progressBox.hidden = true;
    el.overlayTitle.textContent = 'Не удалось подготовить видео для встроенного плеера';
    el.overlayDesc.textContent = state.error || 'Неизвестная ошибка ffmpeg';
    setStatus(state.error || 'Ошибка подготовки', 'err');
    return;
  }

  stopPoll();
  if (state.playableReady) {
    const streamUrl = buildStreamUrl(state);
    const nextKey = `${state.id}:${streamUrl}`;
    if (!streamUrl) {
      el.stageOverlay.hidden = false;
      el.progressBox.hidden = true;
      el.overlayTitle.textContent = 'Локальный стриминг-мост недоступен';
      el.overlayDesc.textContent = 'Откройте боковую панель VideoPane (sidecar) или используйте ffplay.';
      return;
    }

    el.stageOverlay.hidden = true;
    if (loadedStreamKey !== nextKey) {
      closeSnapshotBar();
      loadedStreamKey = nextKey;
      el.video.src = streamUrl;
      setStatus('Готово к воспроизведению', 'ok');
    }
  }
}

async function openVideoPath(inputPath) {
  const cleaned = String(inputPath || '').trim().replace(/^["']|["']$/g, '');
  if (!cleaned) return;
  setStatus('Анализ и загрузка видео...');
  try {
    const next = await callTool('videopane_ui_open', { path: cleaned, wait_ms: 4000 });
    applyState(next, { forceShowPlayer: true });
  } catch (err) {
    setStatus(err?.message || 'Не удалось открыть видео', 'err');
  }
}

async function handleFileViewerPayload(viewerFile, matchedPaths = []) {
  if (!viewerFile?.resourceUri) return;
  if (handledViewerUri === viewerFile.resourceUri) return;
  handledViewerUri = viewerFile.resourceUri;

  const matches = Array.isArray(matchedPaths) ? matchedPaths : [];
  if (app && viewerFile.resourceUri.startsWith('antigravity-file://')) {
    try {
      setStatus(`Чтение ${viewerFile.name || 'файла'}...`);
      const res = await app.request(
        { method: 'resources/read', params: { uri: viewerFile.resourceUri } },
        ReadResourceResultSchema
      );
      const item = res?.contents?.[0];
      if (item?.blob) {
        const next = await callTool('videopane_ui_upload_blob', {
          name: viewerFile.name || 'video.avi',
          base64: item.blob,
        });
        applyState(next, { forceShowPlayer: true });
        return;
      }
    } catch {
      // Files >10 MiB exceed antigravity-file:// read limit; fall back to matched disk paths.
    }
  }

  if (matches.length === 1 && matches[0]?.path) {
    await openVideoPath(matches[0].path);
    return;
  }

  viewerFallbackInfo = {
    name: viewerFile.name,
    matches,
    reason: matches.length > 0
      ? 'Файл превышает лимит 10 МБ для прямой передачи из проводника. Выберите совпадение на диске:'
      : 'Файл превышает лимит 10 МБ для прямой передачи из проводника. Укажите полный путь или выберите в проводнике ниже:',
  };
  renderViewerFallback();
  setPickerVisible(true);
  setStatus('Выберите путь к видео на диске');
}

function stepSeconds(delta) {
  if (!Number.isFinite(el.video.duration) && el.video.readyState < 1) return;
  const target = Math.max(0, (el.video.currentTime || 0) + delta);
  el.video.currentTime = Number.isFinite(el.video.duration)
    ? Math.min(el.video.duration, target)
    : target;
}

function stepFrame(dir) {
  el.video.pause();
  const fps = Number(currentState?.fps) > 1 ? Number(currentState.fps) : 30;
  stepSeconds(dir * (1 / fps));
}

async function takeSnapshot() {
  if (!currentState?.id) return;
  const timeSec = el.video.currentTime || 0;
  const frameUrl = buildFrameUrl(currentState, timeSec);
  if (!frameUrl) return;
  setStatus('Извлечение кадра PNG...');
  try {
    const resp = await fetch(frameUrl);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    closeSnapshotBar();
    snapshotBlobUrl = URL.createObjectURL(blob);
    el.snapshotImg.src = snapshotBlobUrl;
    el.snapshotDownload.href = snapshotBlobUrl;
    const base = (currentState.name || 'frame').replace(/\.[^.]+$/, '');
    el.snapshotDownload.download = `${base}_${timeSec.toFixed(2)}s.png`;
    el.snapshotInfo.textContent = `Кадр на ${timeSec.toFixed(2)} сек (${formatBytes(blob.size)})`;
    el.snapshotBar.hidden = false;
    setStatus('Кадр сохранен для просмотра', 'ok');
  } catch (err) {
    setStatus(`Ошибка снимка: ${err?.message || err}`, 'err');
  }
}

el.video.addEventListener('error', () => {
  if (!currentState?.playableReady) return;
  const mediaErr = el.video.error;
  el.stageOverlay.hidden = false;
  el.progressBox.hidden = true;
  el.overlayTitle.textContent = 'Браузер не смог воспроизвести поток';
  el.overlayDesc.textContent = `Код ошибки MediaError: ${mediaErr?.code || '?'}. Попробуйте открыть файл в ffplay или через боковую панель VideoPane.`;
  setStatus('Ошибка воспроизведения <video>', 'err');
});

el.speedGroup.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-speed]');
  if (!btn) return;
  const rate = Number(btn.dataset.speed) || 1;
  el.video.playbackRate = rate;
  for (const b of el.speedGroup.querySelectorAll('button[data-speed]')) {
    b.classList.toggle('active', b === btn);
  }
});

el.btnStepBack5.addEventListener('click', () => stepSeconds(-5));
el.btnStepFwd5.addEventListener('click', () => stepSeconds(5));
el.btnStepFrameBack.addEventListener('click', () => stepFrame(-1));
el.btnStepFrameFwd.addEventListener('click', () => stepFrame(1));
el.btnSnapshot.addEventListener('click', takeSnapshot);
el.btnCloseSnapshot.addEventListener('click', closeSnapshotBar);

el.btnTogglePicker.addEventListener('click', () => {
  setPickerVisible(!pickerMode);
});
el.btnBackToPlayer.addEventListener('click', () => {
  if (currentState?.open) setPickerVisible(false);
});
el.btnOverlayPicker.addEventListener('click', () => setPickerVisible(true));
el.btnUpDir.addEventListener('click', () => {
  if (browseParent) loadBrowse(browseParent);
});

el.pathForm.addEventListener('submit', (e) => {
  e.preventDefault();
  openVideoPath(el.pathInput.value);
});

el.btnFfplay.addEventListener('click', async () => {
  try {
    await callTool('videopane_ui_open_system', { path: currentState?.sourcePath, ffplay: true });
    setStatus('Запущен ffplay', 'ok');
  } catch (err) {
    setStatus(err?.message || 'Ошибка ffplay', 'err');
  }
});

el.btnOverlayFfplay.addEventListener('click', () => el.btnFfplay.click());

el.btnSystem.addEventListener('click', async () => {
  try {
    await callTool('videopane_ui_open_system', { path: currentState?.sourcePath, ffplay: false });
    setStatus('Открыто в системном плеере', 'ok');
  } catch (err) {
    setStatus(err?.message || 'Ошибка запуска плеера', 'err');
  }
});

el.btnConvert.addEventListener('click', async () => {
  if (!currentState?.sourcePath) return;
  el.btnConvert.disabled = true;
  setStatus('Сохранение постоянного .mp4...');
  try {
    const res = await callTool('videopane_ui_convert', { path: currentState.sourcePath });
    setStatus(`Сохранено: ${res.outputPath || 'MP4'}`, 'ok');
  } catch (err) {
    setStatus(err?.message || 'Ошибка конвертации', 'err');
  } finally {
    el.btnConvert.disabled = !currentState?.open;
  }
});

el.btnClearCache.addEventListener('click', async () => {
  try {
    const res = await callTool('videopane_ui_clear_cache', {});
    const freed = (res?.cache?.freedBytes || 0) + (res?.uploads?.freedBytes || 0);
    setStatus(`Кэш очищен (освобождено ${formatBytes(freed)})`, 'ok');
    const st = await callTool('videopane_ui_status', { visible: true });
    applyState(st);
  } catch (err) {
    setStatus(err?.message || 'Ошибка очистки кэша', 'err');
  }
});

// Drag & Drop support (file:// path text or <=16 MiB file blob upload).
el.dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
});

el.dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  const uriText = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain') || '';
  if (uriText) {
    const firstLine = uriText.split(/\r?\n/).find((l) => l && !l.startsWith('#')) || '';
    if (firstLine.startsWith('file:///')) {
      const localPath = decodeURIComponent(firstLine.replace(/^file:\/\/\//, '')).replace(/\//g, '\\');
      await openVideoPath(localPath);
      return;
    }
    if (/^[A-Za-z]:[\\/]/.test(firstLine.trim())) {
      await openVideoPath(firstLine.trim());
      return;
    }
  }

  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  if (file.size > 16 * 1024 * 1024) {
    setStatus('Для файлов >16 МБ выберите файл в проводнике или вставьте путь', 'err');
    setPickerVisible(true);
    return;
  }
  setStatus(`Загрузка ${file.name}...`);
  try {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const base64 = btoa(binary);
    if (IS_SIDECAR) {
      const resp = await fetch('./api/upload-blob', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, base64 }),
      });
      const data = await resp.json();
      if (!resp.ok || !data?.ok) throw new Error(data?.error || 'Upload failed');
      applyState(data.result, { forceShowPlayer: true });
    } else {
      const next = await callTool('videopane_ui_upload_blob', { name: file.name, base64 });
      applyState(next, { forceShowPlayer: true });
    }
  } catch (err) {
    setStatus(err?.message || 'Не удалось загрузить файл', 'err');
  }
});

async function boot() {
  if (IS_SIDECAR) {
    const params = new URLSearchParams(window.location.search);
    const fileParam = params.get('file');
    if (fileParam) {
      await openVideoPath(fileParam);
    } else {
      try {
        const st = await callTool('videopane_ui_status', { visible: true });
        applyState(st, { forceShowPlayer: Boolean(st?.open) });
      } catch (err) {
        setStatus(err?.message || 'Ожидание MCP bridge...', 'err');
        setPickerVisible(true);
      }
    }
    heartbeatTimer = setInterval(() => {
      if (document.visibilityState !== 'hidden' && currentState?.status !== 'transcoding') {
        callTool('videopane_ui_status', { visible: true }).then((st) => {
          if (st?.id !== currentState?.id || st?.status !== currentState?.status) {
            applyState(st, { forceShowPlayer: Boolean(st?.open && !currentState?.open) });
          }
        }).catch(() => {});
      }
    }, 3000);
    return;
  }

  app = new App({ name: 'videopane-mcp', version: '0.1.0' }, {});

  app.ontoolinput = (params) => {
    const args = params?.arguments || {};
    if (args.path) {
      el.pathInput.value = args.path;
      setStatus(`Открытие: ${args.path}`);
    }
    if (args.file?.name) {
      setStatus(`Подготовка: ${args.file.name}`);
    }
  };

  app.ontoolresult = async (result) => {
    const sc = result?.structuredContent;
    if (!sc) return;
    if (sc.viewerFile?.resourceUri) {
      await handleFileViewerPayload(sc.viewerFile, sc.matchedPaths);
      return;
    }
    applyState(sc, { forceShowPlayer: Boolean(sc.open) });
  };

  app.onhostcontextchanged = (ctx) => applyThemeContext(ctx);

  await app.connect();
  applyThemeContext(app.getHostContext?.());

  try {
    const st = await callTool('videopane_ui_status', { visible: true });
    if (!currentState) {
      applyState(st, { forceShowPlayer: Boolean(st?.open) });
    }
  } catch {}
}

boot().catch((err) => {
  setStatus(err?.message || 'Ошибка инициализации VideoPane', 'err');
});
