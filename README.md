# VideoPane MCP

> **Side-pane video player MCP server & MCP App (`SEP-1865`) for Antigravity and MCP clients — play `.avi`, `.mkv`, `.wmv`, `.mov`, `.flv`, `.ts`, `.mpg`, `.webm`, and `.mp4` right inside your IDE side panel via local `ffmpeg`/`ffprobe` remuxing, transcoding, and `HTTP 206` Range streaming.**

[Русская версия](README.ru.md) · [Changelog](CHANGELOG.md)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Protocol: MCP & SEP-1865](https://img.shields.io/badge/Protocol-MCP%20%2B%20SEP--1865-2563EB.svg)](#architecture)
[![Node.js: >=20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](#requirements)
[![videopane-mcp MCP server on Glama](https://glama.ai/mcp/servers/ZuyVladislav/videopane-mcp/badges/score.svg)](https://glama.ai/mcp/servers/ZuyVladislav/videopane-mcp)

---

## Why VideoPane MCP

Electron / Chromium-based AI IDEs (including Antigravity) natively play H.264/VP9/AV1 inside `.mp4` and `.webm`, **but refuse `.avi` (Xvid/DivX/MJPEG/PCM), legacy containers (`.wmv`, `.flv`, `.vob`, `.mpg`), and many `.mkv`/`.ts` streams**. In addition, built-in custom file viewers using `antigravity-file://` enforce a `10 MiB` read cap.

**VideoPane MCP** solves both constraints locally with zero external services or cloud uploads:

- **Automatic Playback Strategy (`direct` / `remux` / `transcode`):**
  - **`direct`:** Native Chromium-compatible `.mp4` / `.m4v` / `.webm` / `.ogv` files stream straight from disk with zero conversion.
  - **`remux`:** Containers such as `.mkv`, `.mov`, `.ts`, or `.avi` that already hold H.264 + AAC/MP3 are remuxed into a fast-start MP4 (`-c copy -movflags +faststart`) in milliseconds without re-encoding.
  - **`transcode` (Instant-Start HLS):** Legacy codecs (`mpeg4`, `XVID`, `divx`, `mjpeg`, `wmv3`, `pcm_s16le`, etc.) are transcoded into 2-second MPEG-TS HLS segments (`h264_nvenc` with automatic fallback to `libx264` + `aac`) and played via bundled **`hls.js`** as soon as the first segment finishes encoding — even multi-gigabyte `.avi` files start playing within ~1 second while the rest encodes in the background.
- **Smooth Seeking (`HTTP 206` & HLS):** Native/remuxed MP4/WebM streams via `HTTP 206 Partial Content` (`Content-Range` + `Accept-Ranges: bytes`); transcoded streams use 2-second keyframe-aligned HLS VOD/event playlists.
- **2 GiB LRU Cache + Fast MP4 Export:** Both `.mp4` and `.hls` caches are tracked up to 2 GiB (auto-pruned by least recent access). Exporting a permanent `.mp4` copy reuses finished HLS segments (`-c copy`) when cached.
- **Interactive Side-Pane & Inline Chat Card UI:**
  - HTML5 `<video>` player with speed presets (`0.5x`, `1x`, `1.25x`, `1.5x`, `2x`), frame-accurate stepping (`-1 / +1 frame`, `-5s / +5s`), live transcode progress bar, and `ffprobe` metadata pills.
  - One-click **PNG frame capture** at the current timestamp (with instant download) and visual snapshot tool (`videopane_snapshot`) so the AI agent can inspect a video frame too.
  - Built-in local directory browser, recent files history, Drag & Drop support, external launcher (`ffplay` or OS default player), and fallback disk matcher when `antigravity-file://` exceeds `10 MiB`.

---

## Architecture

VideoPane uses a dual-transport architecture built with `@modelcontextprotocol/sdk` and `@modelcontextprotocol/ext-apps`:

1. **MCP + MCP Apps Server (`src/server.mjs`):** Registers tools, `ui://videopane/app.html`, `ui://videopane/file-viewer.html`, and `ui://videopane/card.html`, dynamically allowing `http://127.0.0.1:<port>` in `_meta.ui.csp` (`resourceDomains` and `connectDomains`).
2. **Local Range Bridge (`src/bridge.mjs`):** Binds to `127.0.0.1:0` with a per-session 256-bit `Bearer` token (`timingSafeEqual`), serving `HTTP 206` video streams (`/api/stream/:id`), PNG frames (`/api/frame/:id`), and UI tool calls (`/api/call`).
3. **Sidecar Server (`sidecars/pane/server.mjs`):** Optional `AUX_PANE` web host for Antigravity that injects `window.__VIDEOPANE_TRANSPORT__="sidecar"` into `dist/app.html` and proxies `/api/*` requests to the active bridge recorded in `bridge.json`.

---

## Supported Formats

| Extensions | Behavior |
| --- | --- |
| `.mp4`, `.m4v`, `.webm`, `.ogv` | Direct Range streaming if codec is browser-compatible; otherwise remux/transcode |
| `.avi`, `.divx`, `.xvid` | Registered for custom file viewer; automatic remux (H.264) or `h264_nvenc`/`libx264` + `aac` transcode |
| `.mkv`, `.mov`, `.wmv`, `.flv`, `.ts`, `.m2ts`, `.mpg`, `.mpeg`, `.3gp`, `.vob`, `.asf`, `.mxf` | Registered for custom file viewer; remux or transcode + external `ffplay`/OS player fallback |

---

## Requirements

- **Node.js:** `20+`
- **`ffmpeg` & `ffprobe`** installed and available on `PATH` (or on Windows via Chocolatey/WinGet/`C:\ffmpeg\bin`, or explicitly via `VIDEOPANE_FFMPEG` / `VIDEOPANE_FFPROBE`).
- **`ffplay`** *(optional)* — for the one-click external `ffplay` button.

---

## Installation

### 1. Antigravity Plugin (Recommended)

Clone directly into your Antigravity plugins directory (`~/.gemini/config/plugins/videopane-mcp`):

```bash
git clone https://github.com/ZuyVladislav/videopane-mcp.git ~/.gemini/config/plugins/videopane-mcp
cd ~/.gemini/config/plugins/videopane-mcp
npm install
npm run build
npm test
```

Enable `"videopane-mcp": { "enabled": true }` under `"plugins"` in `~/.gemini/config/config.json`, then run `Developer: Reload Window` (or restart Antigravity) so the MCP server, `file` viewer entrypoint, and `VideoPane` sidecar become active.

### 2. Standard MCP Clients (Claude Desktop, Cursor, VS Code, Codex CLI, etc.)

Clone and build anywhere on disk, then register the stdio server:

```json
{
  "mcpServers": {
    "videopane": {
      "command": "node",
      "args": [
        "/absolute/path/to/videopane-mcp/src/server.mjs",
        "--data-dir=/absolute/path/to/videopane-data"
      ]
    }
  }
}
```

### Environment Variables (Optional)

| Variable | Purpose |
| --- | --- |
| `VIDEOPANE_FFMPEG` | Custom path to `ffmpeg` executable |
| `VIDEOPANE_FFPROBE` | Custom path to `ffprobe` executable |
| `VIDEOPANE_FFPLAY` | Custom path to `ffplay` executable |
| `VIDEOPANE_EXTRA_ROOTS` | Extra directories (separated by `;` on Windows or `:` on POSIX) shown in the built-in browser and searched by `findByName` |
| `VIDEOPANE_DATA_DIR` | Override data/cache/bridge directory used by the sidecar |

---

## MCP Tools & UI Resources

| Tool | Description |
| --- | --- |
| `videopane_open` | Open a local video file (`.avi`, `.mkv`, `.wmv`, `.mp4`, etc.) in the VideoPane UI, or call with `{}` to open the file browser. |
| `videopane_card` | Render a compact, clickable inline video chip in chat with buttons for VideoPane preparation, `ffplay`, OS player, and MP4 export. |
| `videopane_view_file` | Host-invoked custom file viewer entrypoint (`com.google.antigravity/ui` `file`) for non-Chromium video extensions. |
| `videopane_status` | Return active video state, `ffprobe` metadata, cache stats, and recent video history. |
| `videopane_snapshot` | Extract a PNG frame at `time_sec` (defaults to 20% duration) and return it as an `image/png` content item. |
| `videopane_convert` | Save a permanent H.264/AAC `.mp4` copy next to the source file (or to `output_path`). |

UI Resources:
- `ui://videopane/app.html` (`dist/app.html`) — main player & browser UI (`aux_pane` / `global`)
- `ui://videopane/file-viewer.html` (`dist/app.html`) — custom file viewer entrypoint
- `ui://videopane/card.html` (`dist/card.html`) — compact chat chip UI

---

## Development & Tests

```bash
npm run build   # Bundles src/ui/app.js + card.js into dist/app.html & dist/card.html
npm test        # Generates synthetic XVID AVI / H.264 MKV / MP4 via ffmpeg and tests probing,
                # transcoding, HTTP 206 Range streaming, sidecar proxy, and MCP stdio handshake
```

## License

Licensed under the [Apache License 2.0](LICENSE).
