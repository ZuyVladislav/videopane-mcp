import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { evaluateCompatibility, getExtension } from './formats.mjs';

const execFileAsync = promisify(execFile);

const MAX_CACHE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB LRU cap
let cachedBins = null;

function findBinary(name) {
  const candidates = [];
  if (process.platform === 'win32') {
    candidates.push(
      path.join(process.env.ProgramData || 'C:\\ProgramData', 'chocolatey', 'bin', `${name}.exe`),
      path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', `${name}.exe`),
      `C:\\ffmpeg\\bin\\${name}.exe`,
    );
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return name;
}

export function getBinaries() {
  if (!cachedBins) {
    cachedBins = {
      ffmpeg: process.env.VIDEOPANE_FFMPEG || findBinary('ffmpeg'),
      ffprobe: process.env.VIDEOPANE_FFPROBE || findBinary('ffprobe'),
      ffplay: process.env.VIDEOPANE_FFPLAY || findBinary('ffplay'),
    };
  }
  return cachedBins;
}

function parseFps(rateStr) {
  if (!rateStr || rateStr === '0/0') return null;
  const parts = String(rateStr).split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num / den)) {
      return Number((num / den).toFixed(2));
    }
  }
  const v = Number(rateStr);
  return Number.isFinite(v) && v > 0 ? Number(v.toFixed(2)) : null;
}

export async function probeVideo(filePath) {
  const { ffprobe } = getBinaries();
  const stat = fs.statSync(filePath);
  try {
    const { stdout } = await execFileAsync(
      ffprobe,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 15000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
    );
    const json = JSON.parse(stdout || '{}');
    const streams = Array.isArray(json.streams) ? json.streams : [];
    const v = streams.find(s => s.codec_type === 'video') || null;
    const a = streams.find(s => s.codec_type === 'audio') || null;
    const fmt = json.format || {};
    const durationSec = Number(fmt.duration || v?.duration || 0);
    const bitrate = Number(fmt.bit_rate || 0);
    const info = {
      ok: true,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      durationSec: Number.isFinite(durationSec) && durationSec > 0 ? Number(durationSec.toFixed(2)) : 0,
      formatName: fmt.format_name || getExtension(filePath).slice(1),
      vcodec: v?.codec_name || '',
      vcodecLong: v?.codec_long_name || '',
      pixFmt: v?.pix_fmt || '',
      width: Number(v?.width || 0),
      height: Number(v?.height || 0),
      fps: parseFps(v?.avg_frame_rate || v?.r_frame_rate),
      hasVideo: Boolean(v),
      acodec: a?.codec_name || '',
      channels: Number(a?.channels || 0),
      sampleRate: Number(a?.sample_rate || 0),
      hasAudio: Boolean(a),
      bitrateKbps: bitrate > 0 ? Math.round(bitrate / 1000) : 0,
    };
    return { ...info, compat: evaluateCompatibility(filePath, info) };
  } catch (err) {
    return {
      ok: false,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      durationSec: 0,
      formatName: getExtension(filePath).slice(1),
      vcodec: '',
      pixFmt: '',
      width: 0,
      height: 0,
      fps: null,
      hasVideo: true,
      acodec: '',
      hasAudio: false,
      bitrateKbps: 0,
      probeError: err?.message || String(err),
      compat: evaluateCompatibility(filePath, {}),
    };
  }
}

export function makeCacheKey(filePath, size, mtimeMs) {
  return crypto
    .createHash('sha1')
    .update(`${path.resolve(filePath)}|${size}|${Math.round(mtimeMs)}`)
    .digest('hex')
    .slice(0, 20);
}

export function pruneCacheDir(cacheDir, maxBytes = MAX_CACHE_BYTES, preserveFiles = new Set()) {
  if (!fs.existsSync(cacheDir)) return { freedBytes: 0, totalBytes: 0 };
  const entries = [];
  let totalBytes = 0;
  for (const name of fs.readdirSync(cacheDir)) {
    const full = path.join(cacheDir, name);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      totalBytes += st.size;
      if (name.endsWith('.tmp.mp4')) {
        // Stale temp file older than 30 min
        if (Date.now() - st.mtimeMs > 30 * 60 * 1000 && !preserveFiles.has(full)) {
          fs.unlinkSync(full);
          totalBytes -= st.size;
        }
        continue;
      }
      entries.push({ full, size: st.size, atimeMs: Math.max(st.atimeMs, st.mtimeMs) });
    } catch {}
  }
  let freedBytes = 0;
  if (totalBytes > maxBytes) {
    entries.sort((a, b) => a.atimeMs - b.atimeMs);
    for (const item of entries) {
      if (totalBytes <= maxBytes) break;
      if (preserveFiles.has(item.full)) continue;
      try {
        fs.unlinkSync(item.full);
        totalBytes -= item.size;
        freedBytes += item.size;
      } catch {}
    }
  }
  return { freedBytes, totalBytes };
}

export function clearCacheDir(cacheDir, preserveFiles = new Set()) {
  if (!fs.existsSync(cacheDir)) return { removedFiles: 0, freedBytes: 0 };
  let removedFiles = 0;
  let freedBytes = 0;
  for (const name of fs.readdirSync(cacheDir)) {
    const full = path.join(cacheDir, name);
    if (preserveFiles.has(full)) continue;
    try {
      const st = fs.statSync(full);
      if (st.isDirectory()) {
        const sub = clearCacheDir(full, preserveFiles);
        removedFiles += sub.removedFiles;
        freedBytes += sub.freedBytes;
        try {
          if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
        } catch {}
        continue;
      }
      if (!st.isFile()) continue;
      fs.unlinkSync(full);
      removedFiles += 1;
      freedBytes += st.size;
    } catch {}
  }
  return { removedFiles, freedBytes };
}

function buildFfmpegArgs({ inputPath, outputPath, mode, probe, encoder }) {
  const args = ['-hide_banner', '-y', '-fflags', '+genpts', '-i', inputPath];
  const hasAudio = probe?.hasAudio !== false;

  if (mode === 'remux') {
    args.push('-c:v', 'copy');
    if (hasAudio) {
      if (probe?.compat?.copyAudio) {
        args.push('-c:a', 'copy');
      } else {
        args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
      }
    } else {
      args.push('-an');
    }
    args.push('-movflags', '+faststart', '-f', 'mp4', outputPath);
    return args;
  }

  // Ensure even dimensions for H.264 yuv420p (older AVI captures sometimes have odd widths/heights)
  args.push('-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2');

  if (encoder === 'h264_nvenc') {
    args.push('-c:v', 'h264_nvenc', '-preset', 'p3', '-rc', 'vbr', '-cq', '21', '-b:v', '0', '-pix_fmt', 'yuv420p');
  } else {
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p');
  }

  if (hasAudio) {
    if (probe?.compat?.copyAudio) {
      args.push('-c:a', 'copy');
    } else {
      args.push('-c:a', 'aac', '-b:a', '192k', '-ac', '2');
    }
  } else {
    args.push('-an');
  }

  args.push('-movflags', '+faststart', '-f', 'mp4', outputPath);
  return args;
}

export function runFfmpegAttempt({ inputPath, outputPath, mode, probe, encoder, durationSec, onProgress }) {
  const { ffmpeg } = getBinaries();
  const args = ['-progress', 'pipe:1', '-nostats', ...buildFfmpegArgs({ inputPath, outputPath, mode, probe, encoder })];
  const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

  let stderrTail = '';
  let stdoutBuf = '';
  const curProgress = { outTimeSec: 0, speed: '', fps: 0, percent: 0 };

  const emit = () => {
    if (durationSec > 0) {
      curProgress.percent = Math.min(99, Math.max(0, Math.round((curProgress.outTimeSec / durationSec) * 100)));
    }
    onProgress?.({ ...curProgress });
  };

  child.stdout.on('data', chunk => {
    stdoutBuf += chunk.toString('utf8');
    let nl;
    while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const k = line.slice(0, eq);
      const v = line.slice(eq + 1).trim();
      if (k === 'out_time_us' || k === 'out_time_ms') {
        const num = Number(v);
        if (Number.isFinite(num) && num >= 0) curProgress.outTimeSec = num / 1_000_000;
      } else if (k === 'speed') {
        curProgress.speed = v;
      } else if (k === 'fps') {
        const f = Number(v);
        if (Number.isFinite(f)) curProgress.fps = f;
      } else if (k === 'progress') {
        emit();
      }
    }
  });

  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
  });

  const promise = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve({ ok: true });
      } else {
        const err = new Error(`ffmpeg (${mode}/${encoder || 'copy'}) exited with code ${code}${signal ? ` (${signal})` : ''}: ${stderrTail.trim().split('\n').slice(-3).join(' | ')}`);
        err.code = signal ? 'CANCELLED' : 'FFMPEG_FAILED';
        err.exitCode = code;
        reject(err);
      }
    });
  });

  return { child, promise };
}

export async function extractFramePng(filePath, timeSec = 0) {
  const { ffmpeg } = getBinaries();
  const seek = Math.max(0, Number(timeSec) || 0).toFixed(3);
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      ['-hide_banner', '-loglevel', 'error', '-ss', seek, '-i', filePath, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const out = [];
    let errText = '';
    child.stdout.on('data', c => out.push(c));
    child.stderr.on('data', c => { errText += c.toString('utf8'); });
    child.on('error', reject);
    child.on('close', code => {
      const buf = Buffer.concat(out);
      if (code === 0 && buf.length > 0) {
        resolve(buf);
      } else {
        reject(new Error(`Failed to extract frame at ${seek}s: ${errText || `exit ${code}`}`));
      }
    });
  });
}
