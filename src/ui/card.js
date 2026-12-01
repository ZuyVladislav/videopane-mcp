import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const el = {
  extBadge: document.getElementById('extBadge'),
  title: document.getElementById('titleEl'),
  specs: document.getElementById('specsEl'),
  path: document.getElementById('pathEl'),
  note: document.getElementById('noteEl'),
  status: document.getElementById('statusEl'),
  btnOpenPane: document.getElementById('btnOpenPane'),
  btnFfplay: document.getElementById('btnFfplay'),
  btnSystem: document.getElementById('btnSystem'),
  btnConvert: document.getElementById('btnConvert'),
};

let cardData = null;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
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
  el.status.textContent = text || '';
  el.status.className = kind ? `status ${kind}` : 'status';
}

function setBusy(busy) {
  el.btnOpenPane.disabled = busy || !cardData?.path;
  el.btnFfplay.disabled = busy || !cardData?.path;
  el.btnSystem.disabled = busy || !cardData?.path;
  el.btnConvert.disabled = busy || !cardData?.path;
}

function renderCard(data) {
  if (!data || !data.path) return;
  cardData = data;
  el.extBadge.textContent = (data.extension || 'VID').toUpperCase();
  el.title.textContent = data.title || data.name || data.fileName || 'Видео';
  el.path.textContent = data.path;

  const parts = [];
  if (data.width && data.height) parts.push(`${data.width}x${data.height}`);
  if (data.durationSec) parts.push(formatDuration(data.durationSec));
  if (data.fps) parts.push(`${Number(data.fps).toFixed(data.fps % 1 === 0 ? 0 : 1)} fps`);
  if (data.vcodec) parts.push(data.acodec ? `${data.vcodec} / ${data.acodec}` : data.vcodec);
  if (data.size) parts.push(formatBytes(data.size));
  parts.push(data.strategy === 'direct' ? 'прямой поток' : 'транскод в MP4');
  el.specs.textContent = parts.join(' · ');

  if (data.note) {
    el.note.textContent = data.note;
    el.note.hidden = false;
  } else {
    el.note.hidden = true;
  }
  setBusy(false);
}

function applyThemeContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

const app = new App({ name: 'videopane-card', version: '0.1.0' }, {});

app.ontoolinput = (params) => {
  const args = params?.arguments || {};
  if (args.path && !cardData) {
    renderCard({
      path: args.path,
      title: args.title,
      note: args.note,
      name: String(args.path).split(/[/\\]/).pop(),
      extension: String(args.path).split('.').pop() || 'avi',
    });
  }
};

app.ontoolresult = (result) => {
  if (result?.structuredContent?.path) {
    renderCard(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  applyThemeContext(ctx);
};

async function runAction(label, toolName, args) {
  if (!cardData?.path) return;
  setBusy(true);
  setStatus(label);
  try {
    const res = await app.callServerTool({ name: toolName, arguments: args });
    if (res?.isError) {
      const msg = res?.structuredContent?.error || res?.content?.[0]?.text || 'Ошибка';
      throw new Error(msg);
    }
    const sc = res?.structuredContent || {};
    if (toolName === 'videopane_ui_open') {
      setStatus(sc.status === 'ready' ? 'Готово в VideoPane' : `Подготовка (${sc.progress?.percent ?? 0}%)`, 'ok');
    } else if (toolName === 'videopane_ui_convert') {
      setStatus(`Сохранено: ${sc.outputPath ? sc.outputPath.split(/[/\\]/).pop() : 'MP4'}`, 'ok');
    } else {
      setStatus(`Открыто (${sc.launcher || 'ok'})`, 'ok');
    }
  } catch (err) {
    setStatus(err?.message || 'Ошибка выполнения', 'err');
  } finally {
    setBusy(false);
  }
}

el.btnOpenPane.addEventListener('click', () => {
  runAction('Подготовка потока...', 'videopane_ui_open', {
    path: cardData.path,
    wait_ms: 4000,
  });
});

el.btnFfplay.addEventListener('click', () => {
  runAction('Запуск ffplay...', 'videopane_ui_open_system', {
    path: cardData.path,
    ffplay: true,
  });
});

el.btnSystem.addEventListener('click', () => {
  runAction('Запуск плеера...', 'videopane_ui_open_system', {
    path: cardData.path,
    ffplay: false,
  });
});

el.btnConvert.addEventListener('click', () => {
  runAction('Конвертация в MP4...', 'videopane_ui_convert', {
    path: cardData.path,
  });
});

app.connect().then(() => {
  const ctx = app.getHostContext?.();
  applyThemeContext(ctx);
}).catch(() => {});
