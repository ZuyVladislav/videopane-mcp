#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { VideoBroker } from './broker.mjs';
import { startSidecarBridge } from './bridge.mjs';
import { ALL_VIDEO_EXTENSIONS, VIEWER_FILE_EXTENSIONS } from './formats.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

export const APP_URI = 'ui://videopane/app.html';
export const CARD_URI = 'ui://videopane/card.html';
export const FILE_VIEW_URI = 'ui://videopane/file-viewer.html';
export const APP_MIME = 'text/html;profile=mcp-app';

function parseDataDir(argv) {
  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val && !val.includes('${PLUGIN_DATA}')) return val;
    }
  }
  if (process.env.VIDEOPANE_DATA_DIR) return process.env.VIDEOPANE_DATA_DIR;
  return path.join(os.homedir(), '.videopane-mcp');
}

function readBundledHtml(envKey, filename) {
  const htmlPath = process.env[envKey] || path.join(repoRoot, 'dist', filename);
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`MCP App UI bundle not found at ${htmlPath}. Run "npm run build:ui".`);
  }
  return fs.readFileSync(htmlPath, 'utf8');
}

function okResult(summaryText, structured) {
  return {
    content: [{ type: 'text', text: summaryText }],
    structuredContent: structured,
  };
}

function errResult(err) {
  const msg = err?.message || String(err);
  return {
    isError: true,
    content: [{ type: 'text', text: `Error: ${msg}` }],
    structuredContent: { ok: false, error: msg, code: err?.code || 'ERROR' },
  };
}

export function createVideoPaneServer({ dataDir, workspaceDir = null } = {}) {
  const broker = new VideoBroker({ dataDir, workspaceDir });

  const server = new McpServer(
    { name: 'videopane-mcp', version: '0.1.0' },
    { capabilities: { tools: {}, resources: {} } }
  );

  server.server.oninitialized = () => {
    try {
      const caps = server.server.getClientCapabilities?.() || {};
      const clientInfo = server.server.getClientVersion?.() || {};
      const name = String(clientInfo.name || '').toLowerCase();
      const hasUiCap = Boolean(
        caps?.extensions?.['io.modelcontextprotocol/ui'] ||
        caps?.experimental?.ui ||
        name.includes('antigravity') ||
        name.includes('claude-desktop') ||
        name.includes('claude-ai')
      );
      broker.setClientSupportsUi(hasUiCap);
    } catch {}
  };

  function getAppResourceMeta() {
    const origins = [];
    if (broker.bridgeInfo?.port) {
      origins.push(`http://127.0.0.1:${broker.bridgeInfo.port}`);
      origins.push(`http://localhost:${broker.bridgeInfo.port}`);
    }
    return {
      ui: {
        prefersBorder: false,
        csp: {
          resourceDomains: origins,
          connectDomains: origins,
        },
      },
    };
  }

  server.registerResource(
    'videopane-app',
    APP_URI,
    {
      title: 'VideoPane Side-Pane Video Player',
      description: 'Interactive side-pane player supporting .avi, .mkv, .wmv, .mov, .flv, .ts, .mp4, and .webm via local ffmpeg/ffprobe.',
      mimeType: APP_MIME,
    },
    async () => {
      const meta = getAppResourceMeta();
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME,
            text: readBundledHtml('VIDEOPANE_APP_HTML', 'app.html'),
            _meta: meta,
          },
        ],
      };
    }
  );

  server.registerResource(
    'videopane-file-viewer',
    FILE_VIEW_URI,
    {
      title: 'VideoPane File Viewer (.avi, .mkv, .wmv, ...)',
      description: 'Custom file viewer for non-Chromium video containers in the Antigravity side panel.',
      mimeType: APP_MIME,
    },
    async () => {
      const meta = getAppResourceMeta();
      return {
        contents: [
          {
            uri: FILE_VIEW_URI,
            mimeType: APP_MIME,
            text: readBundledHtml('VIDEOPANE_APP_HTML', 'app.html'),
            _meta: meta,
          },
        ],
      };
    }
  );

  server.registerResource(
    'videopane-card',
    CARD_URI,
    {
      title: 'VideoPane Inline Video Card',
      description: 'Compact clickable video chip rendered inline in chat with one-click Open in VideoPane / System / MP4 actions.',
      mimeType: APP_MIME,
      _meta: { ui: { prefersBorder: false } },
    },
    async () => ({
      contents: [
        {
          uri: CARD_URI,
          mimeType: APP_MIME,
          text: readBundledHtml('VIDEOPANE_CARD_HTML', 'card.html'),
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    })
  );

  const PANE_META = {
    ui: { resourceUri: APP_URI },
    'ui/resourceUri': APP_URI,
    'com.google.antigravity/ui': {
      entrypoints: [
        { type: 'aux_pane', title: 'VideoPane' },
        { type: 'global', title: 'VideoPane' },
      ],
    },
  };

  const FILE_VIEWER_META = {
    ui: { resourceUri: FILE_VIEW_URI, visibility: ['app'] },
    'ui/resourceUri': FILE_VIEW_URI,
    'com.google.antigravity/ui': {
      entrypoints: [
        {
          type: 'file',
          title: 'VideoPane',
          extensions: VIEWER_FILE_EXTENSIONS,
        },
      ],
    },
  };

  const CARD_META = {
    ui: { resourceUri: CARD_URI },
    'ui/resourceUri': CARD_URI,
  };

  const APP_ONLY_META = {
    ui: { visibility: ['app'] },
  };

  // ── Model & Entrypoint Tools ───────────────────────────────────────────────

  server.registerTool(
    'videopane_open',
    {
      title: 'Open Video in VideoPane',
      description:
        'Open a local video file (.avi, .mkv, .wmv, .mov, .flv, .ts, .mpg, .mp4, .webm, etc.) in the Antigravity VideoPane side panel. Non-browser formats like .avi are automatically remuxed or fast-transcoded via local ffmpeg for smooth seeking. Call with {} to open the built-in file browser.',
      inputSchema: {
        path: z.string().optional().describe('Absolute or workspace-relative path to the video file. Omit to open the VideoPane file browser.'),
      },
      _meta: PANE_META,
    },
    async ({ path: filePath } = {}) => {
      try {
        if (!filePath || !filePath.trim()) {
          const st = broker.status();
          const listing = broker.listWorkspaceFiles(process.cwd());
          const payload = { ...st, workspace: listing };
          const text = st.open
            ? `VideoPane open: ${st.name} (${st.width}x${st.height}, ${st.vcodec || st.extension}, status=${st.status}).`
            : `VideoPane ready (${listing.files.length} videos found in workspace). Supported: ${ALL_VIDEO_EXTENSIONS.join(', ')}.`;
          return okResult(text, payload);
        }
        const st = await broker.open(filePath, { waitReadyMs: 5000 });
        return okResult(
          `VideoPane: "${st.name}" (${st.width}x${st.height}, ${st.vcodec || st.extension}, ${st.durationSec}s, status=${st.status}${st.status === 'transcoding' ? ` ${st.progress?.percent || 0}%` : ''}).`,
          st
        );
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'videopane_view_file',
    {
      title: 'VideoPane File Viewer',
      description: 'Host-invoked custom file viewer entrypoint for .avi and other non-Chromium video files.',
      inputSchema: {
        file: z.object({
          name: z.string().optional(),
          resourceUri: z.string().optional(),
        }).optional(),
      },
      _meta: FILE_VIEWER_META,
    },
    async ({ file } = {}) => {
      const name = file?.name || '';
      const matches = name ? broker.findByName(name) : [];
      const st = broker.status();
      return okResult(
        `VideoPane file viewer for ${name || 'video'}`,
        {
          ...st,
          viewerFile: file || null,
          matchedPaths: matches,
        }
      );
    }
  );

  server.registerTool(
    'videopane_card',
    {
      title: 'Show Clickable Video Card in Chat',
      description:
        'Render a compact, clickable inline video chip directly inside chat (without starting transcoding until clicked) with 1-click buttons to play in VideoPane, open in external player, or save MP4.',
      inputSchema: {
        path: z.string().describe('Absolute or workspace-relative path to a local video file (.avi, .mkv, .mp4, etc.).'),
        title: z.string().optional().describe('Optional friendly display title.'),
        note: z.string().optional().describe('Optional short note displayed on the chip.'),
      },
      _meta: CARD_META,
    },
    async ({ path: filePath, title, note }) => {
      try {
        const meta = await broker.inspectFile(filePath, { title: title || null, note: note || null });
        return okResult(
          `Video card: ${meta.name} (${meta.extension.toUpperCase()}, ${meta.width}x${meta.height}, ${meta.durationSec}s) — ${meta.path}`,
          meta
        );
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'videopane_status',
    {
      title: 'VideoPane Status',
      description: 'Return playback/transcoding status, ffprobe metadata, cache stats, and recent video files.',
      inputSchema: {},
    },
    async () => {
      const st = broker.status();
      const text = st.open
        ? `VideoPane: "${st.name}" (${st.width}x${st.height}, ${st.vcodec}/${st.acodec || 'none'}, ${st.durationSec}s, status=${st.status}, strategy=${st.strategy}).`
        : `VideoPane idle. Cache: ${st.cache?.files || 0} files.`;
      return okResult(text, st);
    }
  );

  server.registerTool(
    'videopane_snapshot',
    {
      title: 'Capture Video Frame Snapshot',
      description: 'Extract a PNG frame from the currently open video (or a given path) at time_sec and return it as an image for visual inspection.',
      inputSchema: {
        path: z.string().optional().describe('Optional video path (uses the currently open video if omitted).'),
        time_sec: z.number().min(0).optional().describe('Timestamp in seconds (defaults to 20% into the video).'),
      },
    },
    async ({ path: filePath, time_sec } = {}) => {
      try {
        const res = await broker.snapshot({ filePath: filePath || null, timeSec: time_sec ?? null });
        return {
          content: [
            { type: 'text', text: `Captured frame of "${res.name}" at ${res.timeSec}s (${res.bytes} bytes).` },
            { type: 'image', data: res.base64, mimeType: 'image/png' },
          ],
          structuredContent: {
            sourcePath: res.sourcePath,
            name: res.name,
            timeSec: res.timeSec,
            bytes: res.bytes,
          },
        };
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'videopane_convert',
    {
      title: 'Convert Video to MP4',
      description: 'Save a permanent Chromium-compatible H.264/AAC .mp4 copy of an .avi/.mkv/.wmv file using local ffmpeg (remux or NVENC/x264).',
      inputSchema: {
        path: z.string().describe('Path to the source video file.'),
        output_path: z.string().optional().describe('Optional destination .mp4 path (defaults to same directory with .mp4 extension).'),
      },
    },
    async ({ path: filePath, output_path } = {}) => {
      try {
        const res = await broker.convertToMp4(filePath, output_path || null);
        return okResult(`Converted "${res.sourcePath}" -> "${res.outputPath}" (${res.size} bytes, ${res.mode}/${res.encoder}).`, res);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  // ── App-Only UI Bridge Tools ───────────────────────────────────────────────

  server.registerTool(
    'videopane_ui_status',
    {
      title: 'VideoPane UI Status',
      description: 'Poll current video status and transcode progress from the VideoPane UI.',
      inputSchema: { visible: z.boolean().optional() },
      _meta: APP_ONLY_META,
    },
    async ({ visible } = {}) => okResult('ok', broker.heartbeat({ visible: visible !== false }))
  );

  server.registerTool(
    'videopane_ui_open',
    {
      title: 'Open Video (UI)',
      description: 'Open a video path from the VideoPane UI.',
      inputSchema: { path: z.string(), wait_ms: z.number().int().min(0).max(15000).optional() },
      _meta: APP_ONLY_META,
    },
    async ({ path: filePath, wait_ms } = {}) => {
      try {
        const st = await broker.open(filePath, { waitReadyMs: wait_ms ?? 1500 });
        return okResult(`Opened ${st.name}`, st);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'videopane_ui_browse',
    {
      title: 'Browse Videos (UI)',
      description: 'List folders and video files for the VideoPane built-in file browser.',
      inputSchema: { dir: z.string().optional() },
      _meta: APP_ONLY_META,
    },
    async ({ dir } = {}) => {
      try {
        return okResult('ok', broker.browse(dir || null));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'videopane_ui_find_name',
    {
      title: 'Find Video by Name (UI)',
      description: 'Search local directories for a video file matching the given filename.',
      inputSchema: { name: z.string() },
      _meta: APP_ONLY_META,
    },
    async ({ name }) => okResult('ok', { name, matches: broker.findByName(name) })
  );

  server.registerTool(
    'videopane_ui_upload_blob',
    {
      title: 'Upload Blob to VideoPane (UI)',
      description: 'Upload small <=10MiB video bytes read from antigravity-file:// into local cache for playback.',
      inputSchema: { name: z.string(), base64: z.string() },
      _meta: APP_ONLY_META,
    },
    async ({ name, base64 }) => {
      try {
        const st = await broker.openUploadedBlob(name, Buffer.from(base64, 'base64'));
        return okResult(`Loaded ${st.name}`, st);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'videopane_ui_open_system',
    {
      title: 'Open Video Externally (UI)',
      description: 'Open video in default OS player or ffplay.',
      inputSchema: { path: z.string().optional(), ffplay: z.boolean().optional() },
      _meta: APP_ONLY_META,
    },
    async ({ path: filePath, ffplay } = {}) => {
      try {
        return okResult('ok', broker.openInSystem(filePath || null, { useFfplay: Boolean(ffplay) }));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'videopane_ui_clear_cache',
    {
      title: 'Clear VideoPane Cache (UI)',
      description: 'Clear cached transcoded MP4 files.',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    async () => okResult('Cache cleared', broker.clearCache())
  );

  server.registerTool(
    'videopane_ui_convert',
    {
      title: 'Convert Video to MP4 (UI)',
      description: 'Convert and save MP4 beside the source file from UI.',
      inputSchema: { path: z.string(), output_path: z.string().optional() },
      _meta: APP_ONLY_META,
    },
    async ({ path: filePath, output_path } = {}) => {
      try {
        return okResult('Converted', await broker.convertToMp4(filePath, output_path || null));
      } catch (err) {
        return errResult(err);
      }
    }
  );

  return { server, broker };
}

async function main() {
  const dataDir = parseDataDir(process.argv.slice(2));
  const { server, broker } = createVideoPaneServer({ dataDir });
  const transport = new StdioServerTransport();
  let bridge = null;
  try {
    bridge = await startSidecarBridge({ broker, dataDir });
  } catch (err) {
    process.stderr.write(`videopane-mcp sidecar bridge warning: ${err?.message || err}\n`);
  }

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await bridge?.close().catch(() => {});
    await broker.dispose().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('end', shutdown);

  await server.connect(transport);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch(err => {
    process.stderr.write(`videopane-mcp fatal: ${err?.stack || err}\n`);
    process.exit(1);
  });
}
