---
name: videopane
description: >-
  Play and inspect local video files (.avi, .mkv, .wmv, .mov, .flv, .ts, .mpg,
  .mpeg, .mp4, .webm) inside the Antigravity side pane via the videopane-mcp
  plugin, or extract video frames and metadata via ffprobe/ffmpeg.
---

# VideoPane Local Video Player

Use the `videopane-mcp_videopane` MCP tools when the user wants to watch or inspect local video files (especially `.avi`, `.mkv`, `.wmv`, `.mov`, `.flv`, `.ts`, which Chromium cannot play natively) in the Antigravity side pane (`aux_pane`).

## Quick Reference

| Goal | Tool |
| --- | --- |
| Open a video file in the side pane | `videopane_open(path="<abs-or-rel-path>")` |
| Open the VideoPane browser/picker | `videopane_open({})` |
| Send a clickable video chip in chat | `videopane_card(path="<abs-or-rel-path>", title?, note?)` |
| Check current playback/transcode status | `videopane_status()` |
| Capture a PNG frame at a timestamp for AI vision | `videopane_snapshot(path?, time_sec?)` |
| Save a permanent `.mp4` copy next to an `.avi` | `videopane_convert(path, output_path?)` |

If the VideoPane sidecar panel is useful in chat, you may surface a one-click pill `[VideoPane](sidecar://videopane-mcp/pane/)` (only if the sidecar is enabled and running).
