import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { ReadResourceResultSchema } from '@modelcontextprotocol/sdk/types.js';
import Hls from 'hls.js';

const IS_SIDECAR = typeof window !== 'undefined' && window.__VIDEOPANE_TRANSPORT__ === 'sidecar';
const SPEED_STEPS = [1, 1.25, 1.5, 2, 0.5];

const FOLDER_SVG = '<svg class="row-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
const VIDEO_SVG = '<svg class="row-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2.5"/><polygon points="10 9 16 12 10 15 10 9" fill="currentColor" stroke="none"/></svg>';

const el = {
  dropZone: document.getElementById('dropZone'),
  fileTitle: document.getElementById('fileTitle'),
  metaInline: document.getElementById('metaInline'),

  btnSpeed: document.getElementById('btnSpeed'),
  btnStepBack: document.getElementById('btnStepBack'),
  btnStepFwd: document.getElementById('btnStepFwd'),
  btnSnapshot: document.getElementById('btnSnapshot'),
  btnConvert: document.getElementById('btnConvert'),
  btnTogglePicker: document.getElementById('btnTogglePicker'),

  btnMenu: document.getElementById('btnMenu'),
  menuPopover: document.getElementById('menuPopover'),
  menuFfplay: document.getElementById('menuFfplay'),
  menuSystem: document.getElementById('menuSystem'),
  menuTechInfo: document.getElementById('menuTechInfo'),
  menuClearCache: document.getElementById('menuClearCache'),

  playerWrap: document.getElementById('playerWrap'),
  bgTranscodeBar: document.getElementById('bgTranscodeBar'),
  bgTranscodeFill: document.getElementById('bgTranscodeFill'),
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

  snapshotBar: document.getElementById('snapshotBar'),
  snapshotImg: document.getElementById('snapshotImg'),
  snapshotInfo: document.getElementById('snapshotInfo'),
  snapshotDownload: document.getElementById('snapshotDownload'),
  btnCloseSnapshot: document.getElementById('btnCloseSnapshot'),
  toastEl: document.getElementById('toastEl'),

  pickerWrap: document.getElementById('pickerWrap'),
  viewerFallbackPanel: document.getElementById('viewerFallbackPanel'),
  viewerFallbackTitle: document.getElementById('viewerFallbackTitle'),
  viewerFallbackDesc: document.getElementById('viewerFallbackDesc'),
  matchedPathsList: document.getElementById('matchedPathsList'),
  pathForm: document.getElementById('pathForm'),
  pathInput: document.getElementById('pathInput'),
  recentSection: document.getElementById('recentSection'),
  recentList: document.getElementById('recentList'),
  btnUpDir: document.getElementById('btnUpDir'),
  rootsRow: document.getElementById('rootsRow'),
  cwdLine: document.getElementById('cwdLine'),
  browseList: document.getElementById('browseList'),
};

let app = null;
let currentState = null;
let loadedStreamKey = null;
let hlsInstance = null;
let pickerMode = false;
let browseDir = null;
let browseParent = null;
let pollTimer = null;
let toastTimer = null;
let snapshotBlobUrl = null;
let viewerFallbackInfo = null;
let handledViewerUri = null;
let speedIdx = 0;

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

function showToast(text, kind = '') {
  if (!text) return;
  if (toastTimer) clearTimeout(toastTimer);
  el.toastEl.textContent = text;
  el.toastEl.className = kind === 'err' ? 'toast err' : 'toast';
  el.toastEl.hidden = false;
  toastTimer = setTimeout(() => {
    el.toastEl.hidden = true;
  }, 3000);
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
      const err = new Error(data?.error || `Ошибка sidecar (${resp.status})`);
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

function buildPlaybackTarget(state) {
  if (!state?.id) return null;
  if (state.streamMode === 'hls' && state.hlsPath) {
    if (IS_SIDECAR) {
      return { mode: 'hls', url: `./api/hls/${encodeURIComponent(state.id)}/index.m3u8`, token: '' };
    }
    if (state.bridge?.origin && state.bridge?.token) {
      return {
        mode: 'hls',
        url: `${state.bridge.origin}/api/hls/${encodeURIComponent(state.id)}/index.m3u8`,
        token: state.bridge.token,
      };
    }
    return null;
  }
  if (IS_SIDECAR) {
    return { mode: 'range', url: `./api/stream/${encodeURIComponent(state.id)}?v=${encodeURIComponent(state.id)}`, token: '' };
  }
  if (state.bridge?.origin && state.bridge?.token) {
    return {
      mode: 'range',
      url: `${state.bridge.origin}/api/stream/${encodeURIComponent(state.id)}?token=${encodeURIComponent(state.bridge.token)}`,
      token: state.bridge.token,
    };
  }
  return null;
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

function schedulePoll(ms = 350) {
  stopPoll();
  pollTimer = setTimeout(async () => {
    try {
      const next = await callTool('videopane_ui_status', { visible: true });
      applyState(next);
    } catch {
      if (currentState?.status === 'transcoding') schedulePoll(1000);
    }
  }, ms);
}

function destroyHls() {
  if (hlsInstance) {
    hlsInstance.destroy();
    hlsInstance = null;
  }
}

function resetVideoElement() {
  loadedStreamKey = null;
  destroyHls();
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
  if (!state?.open) {
    el.metaInline.textContent = '';
    el.menuTechInfo.textContent = 'Нет активного видео';
    return;
  }
  const summary = [];
  if (state.width && state.height) summary.push(`${state.width}×${state.height}`);
  if (state.fps) summary.push(`${Number(state.fps).toFixed(state.fps % 1 === 0 ? 0 : 1)} fps`);
  if (state.vcodec) summary.push(state.vcodec);
  if (state.size) summary.push(formatBytes(state.size));
  if (state.playableReady && state.status === 'transcoding') {
    const pct = Math.max(0, Math.min(99, Number(state.progress?.percent ?? 0)));
    summary.push(`поток ${pct}%`);
  }
  el.metaInline.textContent = summary.length ? `· ${summary.join(' · ')}` : '';

  const tech = [];
  if (state.extension) tech.push(state.extension.toUpperCase());
  if (state.vcodec) tech.push(state.acodec ? `${state.vcodec} + ${state.acodec}` : state.vcodec);
  if (state.bitrateKbps) tech.push(`${state.bitrateKbps} кбит/с`);
  const mode = state.progress?.mode || state.strategy || 'transcode';
  const enc = state.progress?.encoder ? ` (${state.progress.encoder})` : '';
  tech.push(`${mode}${enc}`);
  el.menuTechInfo.textContent = tech.join(' · ');
}

function createRowButton({ isDir, title, name, meta, onClick }) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'list-row';
  btn.title = title || name;
  btn.innerHTML = isDir ? FOLDER_SVG : VIDEO_SVG;

  const nameSpan = document.createElement('span');
  nameSpan.className = 'row-name';
  nameSpan.textContent = name;

  const metaSpan = document.createElement('span');
  metaSpan.className = 'row-meta';
  metaSpan.textContent = meta || '';

  btn.append(nameSpan, metaSpan);
  btn.addEventListener('click', onClick);
  return btn;
}

function renderRecent(list) {
  const arr = Array.isArray(list) ? list : [];
  el.recentList.textContent = '';
  el.recentSection.hidden = arr.length === 0;
  for (const item of arr) {
    const parts = [];
    if (item.durationSec) parts.push(formatDuration(item.durationSec));
    if (item.size) parts.push(formatBytes(item.size));
    el.recentList.appendChild(
      createRowButton({
        isDir: false,
        title: item.path,
        name: item.name || item.path,
        meta: parts.join(' · '),
        onClick: () => openVideoPath(item.path),
      })
    );
  }
}

function renderViewerFallback() {
  if (!viewerFallbackInfo) {
    el.viewerFallbackPanel.hidden = true;
    return;
  }
  el.viewerFallbackPanel.hidden = false;
  el.viewerFallbackTitle.textContent = viewerFallbackInfo.name || 'Видеофайл';
  el.viewerFallbackDesc.textContent = viewerFallbackInfo.reason || 'Выберите путь к файлу ниже:';
  el.matchedPathsList.textContent = '';
  for (const m of viewerFallbackInfo.matches || []) {
    el.matchedPathsList.appendChild(
      createRowButton({
        isDir: false,
        title: m.path,
        name: m.path,
        meta: m.size ? formatBytes(m.size) : '',
        onClick: () => openVideoPath(m.path),
      })
    );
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
      b.className = 'root-chip';
      b.textContent = r.label;
      b.addEventListener('click', () => loadBrowse(r.path));
      el.rootsRow.appendChild(b);
    }

    el.browseList.textContent = '';
    for (const d of data.dirs || []) {
      el.browseList.appendChild(
        createRowButton({
          isDir: true,
          title: d.path,
          name: d.name,
          meta: '',
          onClick: () => loadBrowse(d.path),
        })
      );
    }

    for (const v of data.videos || []) {
      const ext = (v.extension || '').replace(/^\./, '').toUpperCase();
      el.browseList.appendChild(
        createRowButton({
          isDir: false,
          title: v.path,
          name: v.name,
          meta: `${ext ? `${ext} · ` : ''}${formatBytes(v.size)}`,
          onClick: () => openVideoPath(v.path),
        })
      );
    }
  } catch (err) {
    showToast(err?.message || 'Ошибка чтения папки', 'err');
  }
}

function setPickerVisible(show) {
  pickerMode = Boolean(show);
  el.pickerWrap.hidden = !pickerMode;
  el.playerWrap.hidden = pickerMode || !currentState?.open;
  el.btnTogglePicker.classList.toggle('active', pickerMode && Boolean(currentState?.open));
  el.btnTogglePicker.title = pickerMode && currentState?.open ? 'Вернуться к видео' : 'Открыть другой файл';
  if (pickerMode && el.browseList.childElementCount === 0) {
    loadBrowse();
  }
}

function updateControlsAvailability(hasVideo, playableReady) {
  el.btnSpeed.disabled = !playableReady;
  el.btnStepBack.disabled = !playableReady;
  el.btnStepFwd.disabled = !playableReady;
  el.btnSnapshot.disabled = !playableReady;
  el.btnConvert.disabled = !hasVideo;
  el.menuFfplay.disabled = !hasVideo;
  el.menuSystem.disabled = !hasVideo;
}

function applyState(state, { forceShowPlayer = false } = {}) {
  if (!state || typeof state !== 'object') return;
  currentState = state;

  if (state.cache) {
    el.menuClearCache.textContent = `Очистить кэш (${formatBytes(state.cache.bytes || 0)})`;
  }
  renderRecent(state.recent);

  const hasVideo = Boolean(state.open);
  updateControlsAvailability(hasVideo, Boolean(state.playableReady));

  if (!hasVideo) {
    el.fileTitle.textContent = 'Выберите видео';
    el.fileTitle.title = '';
    renderMeta(state);
    resetVideoElement();
    closeSnapshotBar();
    stopPoll();
    setPickerVisible(true);
    return;
  }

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

  if (state.status === 'error') {
    stopPoll();
    el.bgTranscodeBar.hidden = true;
    resetVideoElement();
    el.stageOverlay.hidden = false;
    el.progressBox.hidden = true;
    el.overlayTitle.textContent = 'Не удалось подготовить видео';
    el.overlayDesc.textContent = state.error || 'Ошибка ffmpeg';
    return;
  }

  if (state.playableReady) {
    const target = buildPlaybackTarget(state);
    if (!target) {
      stopPoll();
      el.bgTranscodeBar.hidden = true;
      el.stageOverlay.hidden = false;
      el.progressBox.hidden = true;
      el.overlayTitle.textContent = 'Поток недоступен';
      el.overlayDesc.textContent = 'Откройте панель VideoPane или запустите через ffplay.';
      return;
    }

    el.stageOverlay.hidden = true;
    const isBgTranscoding = state.status === 'transcoding';
    if (isBgTranscoding) {
      const pct = Math.max(0, Math.min(99, Number(state.progress?.percent ?? 0)));
      el.bgTranscodeBar.hidden = false;
      el.bgTranscodeFill.style.width = `${pct}%`;
      schedulePoll(450);
    } else {
      el.bgTranscodeBar.hidden = true;
      stopPoll();
    }

    const nextKey = `${state.id}:${target.mode}:${target.url}`;
    if (loadedStreamKey !== nextKey) {
      closeSnapshotBar();
      destroyHls();
      loadedStreamKey = nextKey;

      if (target.mode === 'hls') {
        if (Hls.isSupported()) {
          hlsInstance = new Hls({
            enableWorker: false,
            lowLatencyMode: false,
            maxBufferLength: 30,
            xhrSetup: (xhr) => {
              if (!IS_SIDECAR && target.token) {
                xhr.setRequestHeader('Authorization', `Bearer ${target.token}`);
              }
            },
          });
          hlsInstance.on(Hls.Events.ERROR, (_ev, data) => {
            if (!data?.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              hlsInstance?.startLoad();
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hlsInstance?.recoverMediaError();
            } else {
              showToast('Ошибка HLS-потока — попробуйте ffplay', 'err');
            }
          });
          hlsInstance.loadSource(target.url);
          hlsInstance.attachMedia(el.video);
        } else if (el.video.canPlayType('application/vnd.apple.mpegurl')) {
          el.video.src = target.token ? `${target.url}?token=${encodeURIComponent(target.token)}` : target.url;
        } else {
          showToast('MSE/HLS не поддерживается браузером', 'err');
        }
      } else {
        el.video.src = target.url;
      }
      el.video.playbackRate = SPEED_STEPS[speedIdx] || 1;
    }
    return;
  }

  el.bgTranscodeBar.hidden = true;
  if (state.status === 'transcoding' || state.status === 'probing') {
    const pct = Math.max(0, Math.min(100, Number(state.progress?.percent ?? 0)));
    el.stageOverlay.hidden = false;
    el.progressBox.hidden = false;
    el.overlayTitle.textContent = state.strategy === 'remux'
      ? 'Перепаковка в MP4...'
      : 'Запуск потока...';
    el.progressFill.style.width = `${pct}%`;
    const speedPart = state.progress?.speed ? ` · ${state.progress.speed}` : '';
    el.progressMode.textContent = `${state.progress?.encoder || state.strategy || 'ffmpeg'}${speedPart}`;
    el.progressPercent.textContent = `${pct}%`;
    el.overlayDesc.textContent = 'Видео запустится сразу после подготовки первого 2-сек сегмента.';
    schedulePoll(250);
    return;
  }

  stopPoll();
}

async function openVideoPath(inputPath) {
  const cleaned = String(inputPath || '').trim().replace(/^["']|["']$/g, '');
  if (!cleaned) return;
  try {
    const next = await callTool('videopane_ui_open', { path: cleaned, wait_ms: 4000 });
    applyState(next, { forceShowPlayer: true });
  } catch (err) {
    showToast(err?.message || 'Не удалось открыть видео', 'err');
  }
}

async function handleFileViewerPayload(viewerFile, matchedPaths = []) {
  if (!viewerFile?.resourceUri) return;
  if (handledViewerUri === viewerFile.resourceUri) return;
  handledViewerUri = viewerFile.resourceUri;

  const matches = Array.isArray(matchedPaths) ? matchedPaths : [];
  if (app && viewerFile.resourceUri.startsWith('antigravity-file://')) {
    try {
      const res = await app.request(
        { method: 'resources/read', params: { uri: viewerFile.resourceUri } },
        ReadResourceResultSchema
      );
      const item = res?.contents?.[0];
      if (item?.blob) {
        // Estimate exact byte size from base64 length to check if it matches a unique disk path.
        const b64 = item.blob;
        const pad = b64.endsWith('==') ? 2 : (b64.endsWith('=') ? 1 : 0);
        const exactBytes = Math.floor((b64.length * 3) / 4) - pad;
        if (matches.length === 1 && matches[0]?.path && matches[0]?.size === exactBytes) {
          await openVideoPath(matches[0].path);
          return;
        }
        const next = await callTool('videopane_ui_upload_blob', {
          name: viewerFile.name || 'video.avi',
          base64: b64,
        });
        applyState(next, { forceShowPlayer: true });
        return;
      }
    } catch {
      // >10 MiB files exceed antigravity-file:// read limit; use disk path matching.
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
      ? 'Файл превышает лимит 10 МБ для прямой передачи. Выберите совпадение на диске:'
      : 'Файл превышает лимит 10 МБ для прямой передачи. Укажите путь или выберите файл ниже:',
  };
  renderViewerFallback();
  setPickerVisible(true);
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
    el.snapshotInfo.textContent = `${timeSec.toFixed(2)} сек · ${formatBytes(blob.size)}`;
    el.snapshotBar.hidden = false;
  } catch (err) {
    showToast(`Ошибка снимка: ${err?.message || err}`, 'err');
  }
}

function closeMenu() {
  el.menuPopover.hidden = true;
}

el.video.addEventListener('error', () => {
  if (!currentState?.playableReady) return;
  const mediaErr = el.video.error;
  el.stageOverlay.hidden = false;
  el.progressBox.hidden = true;
  el.overlayTitle.textContent = 'Не удалось воспроизвести поток в браузере';
  el.overlayDesc.textContent = `MediaError ${mediaErr?.code || '?'} — откройте файл через ffplay.`;
});

el.btnSpeed.addEventListener('click', () => {
  speedIdx = (speedIdx + 1) % SPEED_STEPS.length;
  const rate = SPEED_STEPS[speedIdx];
  el.video.playbackRate = rate;
  el.btnSpeed.textContent = `${rate}×`;
});

el.btnStepBack.addEventListener('click', () => stepFrame(-1));
el.btnStepFwd.addEventListener('click', () => stepFrame(1));
el.btnSnapshot.addEventListener('click', takeSnapshot);
el.btnCloseSnapshot.addEventListener('click', closeSnapshotBar);

el.btnTogglePicker.addEventListener('click', () => {
  closeMenu();
  if (!currentState?.open) {
    setPickerVisible(true);
    return;
  }
  setPickerVisible(!pickerMode);
});
el.btnOverlayPicker.addEventListener('click', () => setPickerVisible(true));
el.btnUpDir.addEventListener('click', () => {
  if (browseParent) loadBrowse(browseParent);
});

el.pathForm.addEventListener('submit', (e) => {
  e.preventDefault();
  openVideoPath(el.pathInput.value);
});

el.btnMenu.addEventListener('click', (e) => {
  e.stopPropagation();
  el.menuPopover.hidden = !el.menuPopover.hidden;
});

document.addEventListener('click', (e) => {
  if (!el.menuPopover.hidden && !el.menuPopover.contains(e.target) && e.target !== el.btnMenu) {
    closeMenu();
  }
});

async function launchExternal(ffplay) {
  closeMenu();
  try {
    await callTool('videopane_ui_open_system', { path: currentState?.sourcePath, ffplay });
    showToast(ffplay ? 'Запущен ffplay' : 'Открыто в системном плеере');
  } catch (err) {
    showToast(err?.message || 'Ошибка запуска плеера', 'err');
  }
}

el.menuFfplay.addEventListener('click', () => launchExternal(true));
el.btnOverlayFfplay.addEventListener('click', () => launchExternal(true));
el.menuSystem.addEventListener('click', () => launchExternal(false));

el.menuClearCache.addEventListener('click', async () => {
  closeMenu();
  try {
    const res = await callTool('videopane_ui_clear_cache', {});
    const freed = (res?.cache?.freedBytes || 0) + (res?.uploads?.freedBytes || 0);
    showToast(`Кэш очищен (${formatBytes(freed)})`);
    const st = await callTool('videopane_ui_status', { visible: true });
    applyState(st);
  } catch (err) {
    showToast(err?.message || 'Ошибка очистки кэша', 'err');
  }
});

el.btnConvert.addEventListener('click', async () => {
  if (!currentState?.sourcePath) return;
  el.btnConvert.disabled = true;
  showToast('Сохранение .mp4...');
  try {
    const res = await callTool('videopane_ui_convert', { path: currentState.sourcePath });
    const name = res.outputPath ? res.outputPath.split(/[/\\]/).pop() : 'MP4';
    showToast(`Сохранено: ${name}`);
  } catch (err) {
    showToast(err?.message || 'Ошибка конвертации', 'err');
  } finally {
    el.btnConvert.disabled = !currentState?.open;
  }
});

document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || pickerMode || !currentState?.playableReady) return;
  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    stepSeconds(-5);
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    stepSeconds(5);
  } else if (e.key === ',' || e.key === '<' || e.key.toLowerCase() === 'б') {
    e.preventDefault();
    stepFrame(-1);
  } else if (e.key === '.' || e.key === '>' || e.key.toLowerCase() === 'ю') {
    e.preventDefault();
    stepFrame(1);
  } else if (e.key === ' ' && document.activeElement !== el.video) {
    e.preventDefault();
    if (el.video.paused) el.video.play().catch(() => {});
    else el.video.pause();
  } else if (e.key.toLowerCase() === 's' || e.key.toLowerCase() === 'ы') {
    e.preventDefault();
    takeSnapshot();
  }
});

el.dropZone.addEventListener('dragover', (e) => e.preventDefault());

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
    showToast('Для файлов >16 МБ выберите путь в проводнике', 'err');
    setPickerVisible(true);
    return;
  }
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
    showToast(err?.message || 'Не удалось загрузить файл', 'err');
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
        showToast(err?.message || 'Ожидание MCP bridge...', 'err');
        setPickerVisible(true);
      }
    }
    setInterval(() => {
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
    if (args.path) el.pathInput.value = args.path;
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
  showToast(err?.message || 'Ошибка инициализации VideoPane', 'err');
});
