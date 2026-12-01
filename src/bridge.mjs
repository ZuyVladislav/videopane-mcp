import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { extractFramePng } from './transcoder.mjs';

const MAX_CALL_BODY_BYTES = 256 * 1024;
const MAX_UPLOAD_BODY_BYTES = 16 * 1024 * 1024;

function safeTokenEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function readJsonBody(req, maxBytes = MAX_CALL_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    ...extra,
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, corsHeaders({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }));
  res.end(body);
}

function extractPresentedToken(req, parsedUrl) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  return parsedUrl.searchParams.get('token') || '';
}

export async function dispatchUiTool(broker, tool, args = {}) {
  switch (tool) {
    case 'videopane_ui_status':
      return broker.heartbeat({ visible: args.visible !== false });
    case 'videopane_ui_open':
      return broker.open(args.path, { waitReadyMs: args.wait_ms ?? 1500 });
    case 'videopane_ui_browse':
      return broker.browse(args.dir || null);
    case 'videopane_ui_find_name':
      return { name: args.name, matches: broker.findByName(args.name) };
    case 'videopane_ui_upload_blob': {
      const buf = Buffer.from(String(args.base64 || ''), 'base64');
      return broker.openUploadedBlob(args.name || 'video.avi', buf);
    }
    case 'videopane_ui_open_system':
      return broker.openInSystem(args.path || null, { useFfplay: Boolean(args.ffplay) });
    case 'videopane_ui_clear_cache':
      return broker.clearCache();
    case 'videopane_ui_convert':
      return broker.convertToMp4(args.path, args.output_path || null);
    default:
      throw Object.assign(new Error(`Unsupported bridge tool: ${tool}`), { code: 'UNKNOWN_TOOL', statusCode: 400 });
  }
}

function serveRangeFile(req, res, filePath, mime) {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const range = req.headers.range;

  if (!range) {
    res.writeHead(200, corsHeaders({
      'Content-Type': mime,
      'Content-Length': total,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
    }));
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  if (!m) {
    res.writeHead(416, corsHeaders({ 'Content-Range': `bytes */${total}` }));
    res.end();
    return;
  }

  let start = m[1] ? Number(m[1]) : 0;
  let end = m[2] ? Number(m[2]) : total - 1;
  if (!m[1] && m[2]) {
    start = Math.max(0, total - Number(m[2]));
    end = total - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
    res.writeHead(416, corsHeaders({ 'Content-Range': `bytes */${total}` }));
    res.end();
    return;
  }
  end = Math.min(end, total - 1);
  const chunkSize = end - start + 1;

  res.writeHead(206, corsHeaders({
    'Content-Type': mime,
    'Content-Length': chunkSize,
    'Content-Range': `bytes ${start}-${end}/${total}`,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  }));
  const stream = fs.createReadStream(filePath, { start, end });
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}

export async function startSidecarBridge({ broker, dataDir }) {
  const resolvedDir = path.resolve(dataDir);
  fs.mkdirSync(resolvedDir, { recursive: true });
  const bridgeFile = path.join(resolvedDir, 'bridge.json');
  const token = crypto.randomBytes(32).toString('hex');

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders());
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const urlPath = parsedUrl.pathname;

    const presented = extractPresentedToken(req, parsedUrl);
    if (!safeTokenEqual(presented, token)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    if (req.method === 'GET' && urlPath === '/api/health') {
      sendJson(res, 200, { ok: true, pid: process.pid });
      return;
    }

    if (req.method === 'POST' && urlPath === '/api/call') {
      try {
        const body = await readJsonBody(req, MAX_CALL_BODY_BYTES);
        const tool = String(body?.tool || '');
        const args = (body?.args && typeof body.args === 'object') ? body.args : {};
        const result = await dispatchUiTool(broker, tool, args);
        sendJson(res, 200, { ok: true, result });
      } catch (err) {
        const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
        sendJson(res, status, {
          ok: false,
          error: err?.message || String(err),
          code: err?.code || 'ERROR',
        });
      }
      return;
    }

    if (req.method === 'POST' && urlPath === '/api/upload-blob') {
      try {
        const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES);
        const buf = Buffer.from(String(body?.base64 || ''), 'base64');
        const result = await broker.openUploadedBlob(body?.name || 'video.avi', buf);
        sendJson(res, 200, { ok: true, result });
      } catch (err) {
        sendJson(res, err?.statusCode || 400, { ok: false, error: err?.message || String(err) });
      }
      return;
    }

    if (req.method === 'GET' && urlPath.startsWith('/api/hls/')) {
      const rest = urlPath.slice('/api/hls/'.length);
      const slash = rest.indexOf('/');
      if (slash <= 0) {
        sendJson(res, 404, { ok: false, error: 'Invalid HLS path' });
        return;
      }
      const id = decodeURIComponent(rest.slice(0, slash));
      const fileName = decodeURIComponent(rest.slice(slash + 1));
      if (!/^(index\.m3u8|seg_\d+\.ts)$/.test(fileName)) {
        sendJson(res, 403, { ok: false, error: 'Forbidden HLS artifact' });
        return;
      }
      const target = broker.getHlsFileTarget(id, fileName);
      if (!target) {
        sendJson(res, 404, { ok: false, error: 'HLS file not ready' });
        return;
      }
      try {
        if (fileName.endsWith('.m3u8')) {
          const buf = fs.readFileSync(target.path);
          res.writeHead(200, corsHeaders({
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'Content-Length': buf.length,
            'Cache-Control': 'no-store',
          }));
          res.end(buf);
        } else {
          serveRangeFile(req, res, target.path, 'video/mp2t');
        }
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || String(err) });
      }
      return;
    }

    if (req.method === 'GET' && urlPath.startsWith('/api/stream/')) {
      const id = decodeURIComponent(urlPath.slice('/api/stream/'.length));
      const target = broker.getPlayableTarget(id);
      if (!target) {
        sendJson(res, 404, { ok: false, error: 'Stream not ready or not found' });
        return;
      }
      try {
        serveRangeFile(req, res, target.path, target.mime);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || String(err) });
      }
      return;
    }

    if (req.method === 'GET' && urlPath.startsWith('/api/frame/')) {
      const id = decodeURIComponent(urlPath.slice('/api/frame/'.length));
      const job = broker.jobs.get(id);
      if (!job || !job.sourcePath || !fs.existsSync(job.sourcePath)) {
        sendJson(res, 404, { ok: false, error: 'Video job not found' });
        return;
      }
      const t = Number(parsedUrl.searchParams.get('t') || '0');
      try {
        const png = await extractFramePng(job.playablePath || job.sourcePath, t);
        res.writeHead(200, corsHeaders({
          'Content-Type': 'image/png',
          'Content-Length': png.length,
          'Cache-Control': 'no-store',
        }));
        res.end(png);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || String(err) });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  broker.setBridgeInfo({ port, token });

  const meta = {
    port,
    token,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  const tmpFile = `${bridgeFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(meta, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, bridgeFile);

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    try {
      if (fs.existsSync(bridgeFile)) {
        const cur = JSON.parse(fs.readFileSync(bridgeFile, 'utf8'));
        if (cur?.pid === process.pid) {
          fs.unlinkSync(bridgeFile);
        }
      }
    } catch {}
    await new Promise(resolve => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  return { port, token, bridgeFile, close };
}
