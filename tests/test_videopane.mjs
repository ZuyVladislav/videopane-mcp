import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { evaluateCompatibility, getExtension, isSupportedVideo } from '../src/formats.mjs';
import { getBinaries, probeVideo } from '../src/transcoder.mjs';
import { VideoBroker } from '../src/broker.mjs';
import { startSidecarBridge } from '../src/bridge.mjs';
import { createSidecarServer } from '../sidecars/pane/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');

let tmpRoot = '';
let sampleAvi = '';
let sampleCyrillicAvi = '';
let sampleRemuxMkv = '';
let sampleMp4 = '';

function genVideo(ffmpeg, args, outPath) {
  execFileSync(ffmpeg, ['-y', '-v', 'error', ...args, outPath], {
    windowsHide: true,
    stdio: 'pipe',
  });
}

before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'videopane-test-'));
  const videosDir = path.join(tmpRoot, 'videos');
  fs.mkdirSync(videosDir, { recursive: true });

  const { ffmpeg } = getBinaries();

  sampleAvi = path.join(videosDir, 'sample_xvid.avi');
  genVideo(
    ffmpeg,
    [
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
      '-c:v', 'mpeg4', '-vtag', 'XVID', '-q:v', '5',
      '-c:a', 'pcm_s16le',
    ],
    sampleAvi
  );

  sampleCyrillicAvi = path.join(videosDir, 'тест_запись.avi');
  fs.copyFileSync(sampleAvi, sampleCyrillicAvi);

  sampleRemuxMkv = path.join(videosDir, 'sample_remux.mkv');
  genVideo(
    ffmpeg,
    [
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=1.2',
      '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1.2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '96k',
    ],
    sampleRemuxMkv
  );

  sampleMp4 = path.join(videosDir, 'sample_direct.mp4');
  genVideo(
    ffmpeg,
    [
      '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=1.0',
      '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1.0',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart',
    ],
    sampleMp4
  );
});

after(() => {
  if (tmpRoot && fs.existsSync(tmpRoot)) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

describe('formats & compatibility detection', () => {
  it('recognizes .avi, .mkv, .wmv, .mp4 extensions', () => {
    assert.equal(getExtension('clip.AVI'), '.avi');
    assert.equal(isSupportedVideo('clip.AVI'), true);
    assert.equal(isSupportedVideo('movie.mkv'), true);
    assert.equal(isSupportedVideo('notes.docx'), false);
  });

  it('chooses correct playback strategy for AVI vs MKV vs MP4', () => {
    assert.equal(evaluateCompatibility(sampleAvi, { vcodec: 'mpeg4', acodec: 'pcm_s16le' }).strategy, 'transcode');
    assert.equal(evaluateCompatibility(sampleRemuxMkv, { vcodec: 'h264', acodec: 'aac' }).strategy, 'remux');
    assert.equal(evaluateCompatibility(sampleMp4, { vcodec: 'h264', acodec: 'aac' }).strategy, 'direct');
  });
});

describe('ffmpeg probing, transcoding & HTTP Range bridge/sidecar', () => {
  let broker;
  let bridge;
  let sidecar;
  let sidecarPort;

  before(async () => {
    const dataDir = path.join(tmpRoot, 'broker-data');
    broker = new VideoBroker({ dataDir, workspaceDir: path.join(tmpRoot, 'videos') });
    bridge = await startSidecarBridge({ broker, dataDir });

    process.env.VIDEOPANE_DATA_DIR = dataDir;
    sidecar = createSidecarServer();
    await new Promise((resolve) => sidecar.listen(0, '127.0.0.1', resolve));
    sidecarPort = sidecar.address().port;
  });

  after(async () => {
    delete process.env.VIDEOPANE_DATA_DIR;
    if (sidecar) {
      await new Promise((resolve) => {
        sidecar.close(() => resolve());
        sidecar.closeAllConnections?.();
      });
    }
    if (bridge) await bridge.close();
    if (broker) await broker.dispose();
  });

  it('probes synthetic XVID AVI correctly', async () => {
    const probe = await probeVideo(sampleAvi);
    assert.equal(probe.width, 320);
    assert.equal(probe.height, 240);
    assert.equal(probe.vcodec, 'mpeg4');
    assert.equal(probe.acodec, 'pcm_s16le');
    assert.ok(probe.durationSec >= 1.4 && probe.durationSec <= 1.7);
    assert.equal(probe.compat.strategy, 'transcode');
  });

  it('transcodes AVI to HLS segments and streams via bridge and sidecar, plus Range on direct MP4', async () => {
    const state = await broker.open(sampleAvi, { waitReadyMs: 15000 });
    assert.equal(state.open, true);
    assert.equal(state.streamMode, 'hls');
    assert.equal(state.playableReady, true);
    assert.equal(state.streamMime, 'application/vnd.apple.mpegurl');
    assert.ok(state.hlsPath);

    // Wait for background transcode completion if still finishing last segment.
    const deadline = Date.now() + 10000;
    let cur = state;
    while (cur.status === 'transcoding' && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 150));
      cur = broker.status();
    }
    assert.equal(cur.status, 'ready');

    const unauth = await fetch(`http://127.0.0.1:${bridge.port}/api/hls/${encodeURIComponent(state.id)}/index.m3u8`);
    assert.equal(unauth.status, 401);

    const traversal = await fetch(
      `http://127.0.0.1:${bridge.port}/api/hls/${encodeURIComponent(state.id)}/..%2Fsecret.txt?token=${encodeURIComponent(bridge.token)}`
    );
    assert.equal(traversal.status, 403);

    const m3u8Resp = await fetch(
      `http://127.0.0.1:${bridge.port}/api/hls/${encodeURIComponent(state.id)}/index.m3u8?token=${encodeURIComponent(bridge.token)}`
    );
    assert.equal(m3u8Resp.status, 200);
    assert.match(m3u8Resp.headers.get('content-type') || '', /mpegurl/i);
    const m3u8Text = await m3u8Resp.text();
    assert.ok(m3u8Text.includes('#EXTM3U'));
    assert.ok(m3u8Text.includes('seg_00000.ts'));
    assert.ok(m3u8Text.includes('#EXT-X-ENDLIST'));

    const segRangeResp = await fetch(
      `http://127.0.0.1:${bridge.port}/api/hls/${encodeURIComponent(state.id)}/seg_00000.ts?token=${encodeURIComponent(bridge.token)}`,
      { headers: { Range: 'bytes=0-187' } }
    );
    assert.equal(segRangeResp.status, 206);
    assert.equal(segRangeResp.headers.get('accept-ranges'), 'bytes');
    const segSlice = Buffer.from(await segRangeResp.arrayBuffer());
    assert.equal(segSlice.length, 188);
    assert.equal(segSlice[0], 0x47); // MPEG-TS sync byte

    // Sidecar HTML injection + proxy /api/call, /api/hls, and /api/frame
    const htmlResp = await fetch(`http://127.0.0.1:${sidecarPort}/`);
    assert.equal(htmlResp.status, 200);
    const htmlText = await htmlResp.text();
    assert.ok(htmlText.includes('window.__VIDEOPANE_TRANSPORT__="sidecar"'));
    assert.ok(htmlText.includes('VideoPane'));

    const callResp = await fetch(`http://127.0.0.1:${sidecarPort}/api/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'videopane_ui_status', args: { visible: true } }),
    });
    assert.equal(callResp.status, 200);
    const callJson = await callResp.json();
    assert.equal(callJson.ok, true);
    assert.equal(callJson.result.id, state.id);

    const sidecarM3u8 = await fetch(`http://127.0.0.1:${sidecarPort}/api/hls/${encodeURIComponent(state.id)}/index.m3u8`);
    assert.equal(sidecarM3u8.status, 200);
    assert.equal(await sidecarM3u8.text(), m3u8Text);

    const frameResp = await fetch(`http://127.0.0.1:${sidecarPort}/api/frame/${encodeURIComponent(state.id)}?t=0.4`);
    assert.equal(frameResp.status, 200);
    assert.equal(frameResp.headers.get('content-type'), 'image/png');
    const pngBuf = Buffer.from(await frameResp.arrayBuffer());
    assert.deepEqual(pngBuf.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    // Direct MP4 HTTP 206 Range streaming
    const mp4State = await broker.open(sampleMp4, { waitReadyMs: 5000 });
    assert.equal(mp4State.streamMode, 'range');
    assert.equal(mp4State.status, 'ready');
    const mp4Range = await fetch(`http://127.0.0.1:${sidecarPort}/api/stream/${encodeURIComponent(mp4State.id)}`, {
      headers: { Range: 'bytes=0-1023' },
    });
    assert.equal(mp4Range.status, 206);
    assert.equal((await mp4Range.arrayBuffer()).byteLength, 1024);
  });

  it('remuxes MKV (h264/aac) and converts AVI to standalone MP4 using HLS cache', async () => {
    const mkvState = await broker.open(sampleRemuxMkv, { waitReadyMs: 10000 });
    assert.equal(mkvState.status, 'ready');
    assert.equal(mkvState.strategy, 'remux');
    assert.equal(mkvState.streamMode, 'range');

    const outMp4 = path.join(tmpRoot, 'converted_output.mp4');
    const conv = await broker.convertToMp4(sampleAvi, outMp4);
    assert.equal(conv.ok, true);
    assert.equal(conv.encoder, 'hls-copy');
    assert.ok(fs.existsSync(outMp4));
    const probedOut = await probeVideo(outMp4);
    assert.equal(probedOut.vcodec, 'h264');
  });

  it('browses workspace and extracts snapshot PNG', async () => {
    const browseRes = broker.browse(path.join(tmpRoot, 'videos'));
    assert.ok(browseRes.videos.some(v => v.name === 'sample_xvid.avi'));

    const snap = await broker.snapshot({ filePath: sampleAvi, timeSec: 0.3 });
    assert.ok(snap.bytes > 100);
    const buf = Buffer.from(snap.base64, 'base64');
    assert.deepEqual(buf.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });
});

describe('MCP stdio protocol end-to-end', () => {
  let client;
  let transport;

  before(async () => {
    const mcpDataDir = path.join(tmpRoot, 'mcp-stdio-data');
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(PLUGIN_ROOT, 'src', 'server.mjs'), `--data-dir=${mcpDataDir}`],
      cwd: PLUGIN_ROOT,
    });
    client = new Client({ name: 'videopane-test-client', version: '0.1.0' }, {});
    await client.connect(transport);
  });

  after(async () => {
    if (client) await client.close().catch(() => {});
  });

  it('exposes UI resources with bridge CSP and handles videopane_card & Cyrillic .avi', async () => {
    const tools = await client.listTools();
    const names = tools.tools.map(t => t.name);
    for (const expected of ['videopane_open', 'videopane_view_file', 'videopane_card', 'videopane_status', 'videopane_snapshot', 'videopane_convert']) {
      assert.ok(names.includes(expected), `Missing tool ${expected}`);
    }

    const resources = await client.listResources();
    const uris = resources.resources.map(r => r.uri);
    assert.ok(uris.includes('ui://videopane/app.html'));
    assert.ok(uris.includes('ui://videopane/file-viewer.html'));
    assert.ok(uris.includes('ui://videopane/card.html'));

    const uiRes = await client.readResource({ uri: 'ui://videopane/app.html' });
    const item = uiRes.contents[0];
    assert.equal(item.mimeType, 'text/html;profile=mcp-app');
    assert.ok(item.text.includes('VideoPane'));
    const domains = item._meta?.ui?.csp?.resourceDomains || [];
    assert.ok(domains.some(d => d.startsWith('http://127.0.0.1:')), `Expected localhost bridge CSP domain, got ${JSON.stringify(domains)}`);

    const cardRes = await client.callTool({
      name: 'videopane_card',
      arguments: { path: sampleCyrillicAvi, note: 'Тестовый ролик' },
    });
    assert.notEqual(cardRes.isError, true);
    assert.equal(cardRes.structuredContent.name, 'тест_запись.avi');
    assert.equal(cardRes.structuredContent.extension, 'avi');

    const openRes = await client.callTool({
      name: 'videopane_open',
      arguments: { path: sampleCyrillicAvi },
    });
    assert.notEqual(openRes.isError, true);
    assert.ok(['ready', 'transcoding'].includes(openRes.structuredContent.status));
    assert.equal(openRes.structuredContent.streamMode, 'hls');
    assert.equal(openRes.structuredContent.playableReady, true);

    const snapRes = await client.callTool({
      name: 'videopane_snapshot',
      arguments: { time_sec: 0.2 },
    });
    assert.notEqual(snapRes.isError, true);
    assert.ok(snapRes.content.some(c => c.type === 'image' && c.mimeType === 'image/png'));
  });
});
