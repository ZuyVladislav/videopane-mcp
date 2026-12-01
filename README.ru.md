# VideoPane MCP

> **Видеоплеер в боковой панели для Antigravity и MCP-клиентов (`MCP Apps / SEP-1865` + Sidecar): воспроизводит `.avi`, `.mkv`, `.wmv`, `.mov`, `.flv`, `.ts`, `.mpg`, `.webm` и `.mp4` прямо сбоку в интерфейсе через локальный `ffmpeg`/`ffprobe` и потоковую отдачу `HTTP 206 Range`.**

[English version](README.md) · [История изменений](CHANGELOG.md)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Protocol: MCP & SEP-1865](https://img.shields.io/badge/Protocol-MCP%20%2B%20SEP--1865-2563EB.svg)](#архитектура)
[![Node.js: >=20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](#требования)

---

## Зачем нужен VideoPane MCP

Среды на базе Electron / Chromium (включая Antigravity) штатно играют H.264/VP9/AV1 внутри `.mp4` и `.webm`, но **не открывают `.avi` (Xvid/DivX/MJPEG/PCM), старые форматы (`.wmv`, `.flv`, `.vob`, `.mpg`) и многие `.mkv`/`.ts`**. А стандартный файловый просмотрщик `antigravity-file://` ограничен размером `10 MiB`.

**VideoPane MCP** решает эту задачу полностью локально, без облаков и сторонних серверов:

- **Автовыбор стратегии (`direct` / `remux` / `transcode`):**
  - **`direct`:** совместимые `.mp4`, `.m4v`, `.webm`, `.ogv` отдаются напрямую без перекодирования.
  - **`remux`:** `.mkv`, `.mov`, `.ts` и `.avi`, в которых уже лежит H.264 + AAC/MP3, мгновенно перепаковываются в MP4 (`-c copy -movflags +faststart`) без потери качества.
  - **`transcode` (мгновенный HLS-старт):** устаревшие кодеки (`mpeg4`, `XVID`, `divx`, `mjpeg`, `wmv3`, `pcm_s16le` и др.) перекодируются в 2-секундные MPEG-TS сегменты HLS через **`h264_nvenc`** (при наличии GPU) или **`libx264`** + **`aac`** и запускаются через встроенный **`hls.js`** сразу после готовности первого сегмента (~1 секунда) — даже многогигабайтные `.avi` начинают играть сразу, докачиваясь в фоне.
- **Плавная перемотка (`HTTP 206` и HLS):** нативные/ремуксированные файлы отдаются по `HTTP 206 Partial Content`, транскодируемые — через ключевые HLS-сегменты.
- **LRU-кэш на 2 GiB и быстрый экспорт в MP4:** общий кэш `.mp4` и `.hls` ограничен 2 GiB (LRU-очистка). При экспорте в `.mp4` готовый HLS-кэш пересобирается копированием (`-c copy`) без повторного перекодирования.
- **Удобный плеер и карточка в чате:**
  - Скорость воспроизведения `0.5x`, `1x`, `1.25x`, `1.5x`, `2x`, покадровый шаг (`-1 / +1 к`, `-5с / +5с`), метаданные `ffprobe` в пилюлях.
  - Снятие **PNG-снимка кадра** прямо из плеера (со скачиванием) и инструмент `videopane_snapshot` для передачи кадра агенту.
  - Встроенный проводник по локальным дискам, история недавних видео, Drag & Drop, запуск во внешнем `ffplay` / системном плеере и автопоиск совпадений на диске, если `antigravity-file://` превышает 10 МБ.

---

## Архитектура

1. **MCP + MCP Apps сервер (`src/server.mjs`):** регистрирует инструменты, ресурсы `ui://videopane/app.html`, `ui://videopane/file-viewer.html`, `ui://videopane/card.html` и динамически разрешает локальный мост `http://127.0.0.1:<port>` в `_meta.ui.csp`.
2. **Локальный HTTP-мост (`src/bridge.mjs`):** слушает `127.0.0.1:0` с одноразовым 256-битным `Bearer`-токеном (`timingSafeEqual`), отдаёт `HTTP 206` видеопотоки (`/api/stream/:id`), PNG-кадры (`/api/frame/:id`) и вызовы UI (`/api/call`).
3. **Sidecar-панель (`sidecars/pane/server.mjs`):** опциональный `AUX_PANE` сервер для Antigravity, который инжектит `window.__VIDEOPANE_TRANSPORT__="sidecar"` в `dist/app.html` и проксирует `/api/*` к активному мосту из `bridge.json`.

---

## Требования

- **Node.js:** `20+`
- **`ffmpeg` и `ffprobe`** в `PATH` (на Windows также подхватываются из Chocolatey, WinGet и `C:\ffmpeg\bin`, либо через переменные `VIDEOPANE_FFMPEG` / `VIDEOPANE_FFPROBE`).
- **`ffplay`** *(опционально)* — для кнопки быстрого запуска исходника во внешнем окне.

---

## Установка и подключение

### Для Antigravity (как нативный плагин)

```bash
git clone https://github.com/ZuyVladislav/videopane-mcp.git ~/.gemini/config/plugins/videopane-mcp
cd ~/.gemini/config/plugins/videopane-mcp
npm install
npm run build
npm test
```

Добавьте `"videopane-mcp": { "enabled": true }` в блок `"plugins"` файла `~/.gemini/config/config.json` и выполните `Developer: Reload Window` (или перезапустите Antigravity).

### Для других MCP-клиентов (Claude Desktop, Cursor, VS Code, Codex CLI)

```json
{
  "mcpServers": {
    "videopane": {
      "command": "node",
      "args": [
        "/путь/к/videopane-mcp/src/server.mjs",
        "--data-dir=/путь/к/videopane-data"
      ]
    }
  }
}
```

### Полезные переменные окружения

- `VIDEOPANE_FFMPEG`, `VIDEOPANE_FFPROBE`, `VIDEOPANE_FFPLAY` — явные пути к бинарникам.
- `VIDEOPANE_EXTRA_ROOTS` — дополнительные папки быстрого доступа (через `;` на Windows или `:` на Linux/macOS) для проводника и поиска по имени.
- `VIDEOPANE_DATA_DIR` — переопределение папки кэша и `bridge.json`.

---

## Инструменты MCP

| Инструмент | Назначение |
| --- | --- |
| `videopane_open` | Открыть видео (`.avi`, `.mkv`, `.wmv`, `.mp4` и др.) в панели VideoPane или открыть проводник (`{}`). |
| `videopane_card` | Показать кликабельную карточку видео прямо в чате (подготовка в VideoPane, `ffplay`, системный плеер, сохранение MP4). |
| `videopane_view_file` | Точка входа кастомного просмотрщика файлов (`com.google.antigravity/ui` `file`) для неподдерживаемых браузером форматов. |
| `videopane_status` | Получить статус активного видео, данные `ffprobe`, размер кэша и недавние файлы. |
| `videopane_snapshot` | Извлечь PNG-кадр на заданной секунде (`time_sec`) и вернуть в чат для визуального анализа. |
| `videopane_convert` | Сохранить постоянную копию в H.264/AAC `.mp4` рядом с исходником или по указанному пути. |

---

## Лицензия

[Apache License 2.0](LICENSE)
