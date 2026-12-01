# Changelog

## 0.1.0 - 2026-12-01

Initial public release of **VideoPane MCP**:

- Native Antigravity plugin (`plugin.json`, `mcp_config.json`, `sidecars/pane/sidecar.json`, `skills/videopane/SKILL.md`).
- MCP server (`@modelcontextprotocol/sdk` + `@modelcontextprotocol/ext-apps`) exposing `videopane_open`, `videopane_view_file`, `videopane_card`, `videopane_status`, `videopane_snapshot`, and `videopane_convert`.
- Dual-mode single-file UI bundles (`dist/app.html` and `dist/card.html`) supporting both Antigravity MCP Apps (`SEP-1865` + custom `file` viewer entrypoint) and `AUX_PANE` Sidecar proxy transport.
- Automatic playback strategy selection (`direct`, container `remux`, or hardware-accelerated `h264_nvenc` / `libx264` + `aac` transcoding with `-movflags +faststart`).
- Authenticated localhost HTTP `206 Partial Content` Range streaming bridge with 2 GiB LRU cache, frame PNG extraction, and permanent MP4 export.
- End-to-end test suite (`tests/test_videopane.mjs`) covering AVI/MKV/MP4 probing, ffmpeg transcoding, HTTP 206 streaming, sidecar proxying, and MCP stdio protocol handshakes.
