import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ALL_VIDEO_EXTENSIONS, getExtension, getMimeType, isSupportedVideo } from './formats.mjs';
import {
  clearCacheDir,
  dirSizeBytes,
  extractFramePng,
  getBinaries,
  hasReadyHlsSegment,
  isCompleteHlsCache,
  makeCacheKey,
  probeVideo,
  pruneCacheDir,
  remuxHlsToMp4,
  runFfmpegAttempt,
} from './transcoder.mjs';

const MAX_RECENT = 20;

export class VideoBroker {
  constructor({ dataDir, workspaceDir = null } = {}) {
    this.dataDir = path.resolve(dataDir || path.join(os.homedir(), '.videopane-mcp'));
    this.cacheDir = path.join(this.dataDir, 'cache');
    this.uploadsDir = path.join(this.dataDir, 'uploads');
    this.recentFile = path.join(this.dataDir, 'recent.json');
    this.workspaceDir = workspaceDir ? path.resolve(workspaceDir) : process.cwd();

    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.mkdirSync(this.uploadsDir, { recursive: true });

    this.jobs = new Map(); // id -> job record
    this.activeJobId = null;
    this.activeFfmpegChild = null;
    this.recent = this._loadRecent();
    this.uiAliveAt = 0;
    this.uiVisible = false;
    this.clientSupportsUi = true;
    this.bridgeInfo = null; // { port, token }
  }

  setClientSupportsUi(val) {
    this.clientSupportsUi = Boolean(val);
  }

  setBridgeInfo(info) {
    this.bridgeInfo = info;
  }

  _loadRecent() {
    try {
      if (!fs.existsSync(this.recentFile)) return [];
      const arr = JSON.parse(fs.readFileSync(this.recentFile, 'utf8'));
      return Array.isArray(arr) ? arr.filter(x => x && x.path) : [];
    } catch {
      return [];
    }
  }

  _saveRecent() {
    try {
      const tmp = `${this.recentFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.recent.slice(0, MAX_RECENT), null, 2), 'utf8');
      fs.renameSync(tmp, this.recentFile);
    } catch {}
  }

  _recordRecent(meta) {
    const norm = path.resolve(meta.sourcePath);
    const entry = {
      path: norm,
      name: meta.name,
      extension: meta.extension,
      size: meta.size,
      durationSec: meta.durationSec,
      width: meta.width,
      height: meta.height,
      vcodec: meta.vcodec,
      openedAt: new Date().toISOString(),
    };
    this.recent = [entry, ...this.recent.filter(x => path.resolve(x.path).toLowerCase() !== norm.toLowerCase())].slice(0, MAX_RECENT);
    this._saveRecent();
  }

  resolveInputPath(inputPath) {
    const raw = String(inputPath || '').trim().replace(/^["']|["']$/g, '');
    if (!raw) throw new Error('Video path is empty');
    if (path.isAbsolute(raw)) return path.resolve(raw);
    return path.resolve(this.workspaceDir, raw);
  }

  async inspectFile(filePath, { title = null, note = null } = {}) {
    const resolved = this.resolveInputPath(filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Video file not found: ${resolved}`);
    }
    const st = fs.statSync(resolved);
    if (!st.isFile()) {
      throw new Error(`Path is not a file: ${resolved}`);
    }
    const probe = await probeVideo(resolved);
    return {
      path: resolved,
      name: title || path.basename(resolved),
      fileName: path.basename(resolved),
      extension: getExtension(resolved).replace(/^\./, '') || 'video',
      size: st.size,
      note: note || null,
      durationSec: probe.durationSec,
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      vcodec: probe.vcodec,
      acodec: probe.acodec,
      needsTranscode: probe.compat?.strategy !== 'direct',
      strategy: probe.compat?.strategy || 'transcode',
    };
  }

  listWorkspaceFiles(dir = null, maxResults = 60) {
    const base = dir ? path.resolve(dir) : this.workspaceDir;
    const files = [];
    const skipDirs = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next']);
    const queue = [{ dir: base, depth: 0 }];
    while (queue.length > 0 && files.length < maxResults) {
      const { dir: cur, depth } = queue.shift();
      let entries = [];
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (files.length >= maxResults) break;
        const full = path.join(cur, e.name);
        if (e.isDirectory()) {
          if (depth < 3 && !skipDirs.has(e.name) && !e.name.startsWith('.')) {
            queue.push({ dir: full, depth: depth + 1 });
          }
        } else if (e.isFile() && isSupportedVideo(e.name)) {
          try {
            const st = fs.statSync(full);
            files.push({
              path: full,
              name: e.name,
              extension: getExtension(e.name).replace(/^\./, ''),
              size: st.size,
              mtimeMs: st.mtimeMs,
              rel: path.relative(base, full),
            });
          } catch {}
        }
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return { root: base, files };
  }

  _getDefaultSearchDirs() {
    const home = os.homedir();
    const extra = String(process.env.VIDEOPANE_EXTRA_ROOTS || '')
      .split(path.delimiter)
      .map(s => s.trim())
      .filter(Boolean);
    return [
      this.workspaceDir,
      path.join(home, 'Desktop'),
      path.join(home, 'Downloads'),
      path.join(home, 'Videos'),
      path.join(home, 'Movies'),
      ...extra,
    ];
  }

  browse(dirPath = null) {
    const home = os.homedir();
    const quickRoots = [
      { label: 'Рабочий стол', path: path.join(home, 'Desktop') },
      { label: 'Загрузки', path: path.join(home, 'Downloads') },
      { label: 'Видео', path: path.join(home, 'Videos') },
      { label: 'Фильмы', path: path.join(home, 'Movies') },
      { label: 'Проект', path: this.workspaceDir },
    ].filter(r => fs.existsSync(r.path));

    const extra = String(process.env.VIDEOPANE_EXTRA_ROOTS || '')
      .split(path.delimiter)
      .map(s => s.trim())
      .filter(p => p && fs.existsSync(p));
    for (const p of extra) {
      quickRoots.push({ label: path.basename(p) || p, path: p });
    }

    if (process.platform === 'win32') {
      for (const letter of ['C', 'D', 'E', 'F']) {
        const drive = `${letter}:\\`;
        if (fs.existsSync(drive)) quickRoots.push({ label: `${letter}:`, path: drive });
      }
    } else {
      quickRoots.push({ label: '/', path: '/' });
    }

    const target = dirPath ? path.resolve(dirPath) : (fs.existsSync(this.workspaceDir) ? this.workspaceDir : home);
    if (!fs.existsSync(target)) {
      throw new Error(`Directory not found: ${target}`);
    }
    const parent = path.dirname(target);
    const dirs = [];
    const videos = [];

    for (const e of fs.readdirSync(target, { withFileTypes: true })) {
      if (e.name.startsWith('$') || e.name === 'System Volume Information') continue;
      const full = path.join(target, e.name);
      if (e.isDirectory()) {
        dirs.push({ name: e.name, path: full });
      } else if (e.isFile() && isSupportedVideo(e.name)) {
        try {
          const st = fs.statSync(full);
          videos.push({
            name: e.name,
            path: full,
            extension: getExtension(e.name).replace(/^\./, ''),
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        } catch {}
      }
    }

    dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    videos.sort((a, b) => b.mtimeMs - a.mtimeMs);

    return {
      currentDir: target,
      parentDir: parent !== target ? parent : null,
      quickRoots,
      dirs: dirs.slice(0, 120),
      videos: videos.slice(0, 120),
    };
  }

  findByName(fileName, maxResults = 15) {
    const clean = path.basename(String(fileName || '')).toLowerCase();
    if (!clean) return [];
    const found = new Map();
    const roots = this._getDefaultSearchDirs();

    for (const r of this.recent) {
      if (path.basename(r.path).toLowerCase() === clean && fs.existsSync(r.path)) {
        found.set(r.path.toLowerCase(), { path: r.path, name: path.basename(r.path), size: r.size });
      }
    }

    const skip = new Set(['node_modules', '.git', '.venv', '__pycache__', 'dist', 'build']);
    for (const root of roots) {
      if (!root || !fs.existsSync(root) || found.size >= maxResults) continue;
      const queue = [{ dir: root, depth: 0 }];
      let visited = 0;
      while (queue.length > 0 && found.size < maxResults && visited < 1500) {
        const { dir, depth } = queue.shift();
        visited += 1;
        let entries = [];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const e of entries) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            if (depth < 4 && !skip.has(e.name) && !e.name.startsWith('.')) {
              queue.push({ dir: full, depth: depth + 1 });
            }
          } else if (e.isFile() && e.name.toLowerCase() === clean) {
            try {
              const st = fs.statSync(full);
              found.set(full.toLowerCase(), { path: full, name: e.name, size: st.size });
            } catch {}
          }
        }
      }
    }
    return [...found.values()];
  }

  _cancelActiveTranscode() {
    if (this.activeFfmpegChild) {
      try {
        this.activeFfmpegChild.kill('SIGKILL');
      } catch {}
      this.activeFfmpegChild = null;
    }
  }

  _serializeJob(job) {
    if (!job) {
      return {
        open: false,
        supportedExtensions: ALL_VIDEO_EXTENSIONS,
        bridge: this.bridgeInfo ? { origin: `http://127.0.0.1:${this.bridgeInfo.port}`, token: this.bridgeInfo.token } : null,
        cache: this.getCacheStats(),
        recent: this.recent,
      };
    }
    const playableReady =
      job.status !== 'error' &&
      (job.streamMode === 'hls'
        ? Boolean(job.hlsDir && hasReadyHlsSegment(job.hlsDir))
        : job.status === 'ready' && Boolean(job.playablePath && fs.existsSync(job.playablePath)));

    return {
      open: true,
      id: job.id,
      name: job.name,
      sourcePath: job.sourcePath,
      extension: job.extension,
      size: job.size,
      durationSec: job.durationSec,
      width: job.width,
      height: job.height,
      fps: job.fps,
      vcodec: job.vcodec,
      acodec: job.acodec,
      bitrateKbps: job.bitrateKbps,
      strategy: job.strategy,
      strategyReason: job.strategyReason,
      status: job.status, // 'probing' | 'transcoding' | 'ready' | 'error'
      progress: job.progress,
      error: job.error || null,
      playableReady,
      streamMode: job.streamMode || 'range',
      streamMime: job.streamMode === 'hls' ? 'application/vnd.apple.mpegurl' : job.streamMime,
      streamPath: `/api/stream/${encodeURIComponent(job.id)}`,
      hlsPath: job.streamMode === 'hls' ? `/api/hls/${encodeURIComponent(job.id)}/index.m3u8` : null,
      bridge: this.bridgeInfo ? { origin: `http://127.0.0.1:${this.bridgeInfo.port}`, token: this.bridgeInfo.token } : null,
      cache: this.getCacheStats(),
      recent: this.recent,
    };
  }

  getCacheStats() {
    let files = 0;
    let bytes = 0;
    if (fs.existsSync(this.cacheDir)) {
      for (const name of fs.readdirSync(this.cacheDir)) {
        try {
          const full = path.join(this.cacheDir, name);
          const st = fs.statSync(full);
          if (st.isFile() && name.endsWith('.mp4')) {
            files += 1;
            bytes += st.size;
          } else if (st.isDirectory() && name.endsWith('.hls')) {
            files += 1;
            bytes += dirSizeBytes(full);
          }
        } catch {}
      }
    }
    return { files, bytes };
  }

  clearCache() {
    const keep = new Set();
    const cur = this.activeJobId ? this.jobs.get(this.activeJobId) : null;
    if (cur?.playablePath && cur.playablePath.startsWith(this.cacheDir)) {
      keep.add(cur.playablePath);
    }
    if (cur?.hlsDir && cur.hlsDir.startsWith(this.cacheDir)) {
      keep.add(cur.hlsDir);
    }
    return {
      cache: clearCacheDir(this.cacheDir, keep),
      uploads: clearCacheDir(this.uploadsDir),
    };
  }

  heartbeat({ visible = true } = {}) {
    this.uiAliveAt = Date.now();
    this.uiVisible = Boolean(visible);
    return this.status();
  }

  status() {
    const cur = this.activeJobId ? this.jobs.get(this.activeJobId) : null;
    return this._serializeJob(cur);
  }

  getPlayableTarget(jobId) {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'ready' || !job.playablePath || !fs.existsSync(job.playablePath)) {
      return null;
    }
    return { path: job.playablePath, mime: job.streamMime || 'video/mp4' };
  }

  getHlsFileTarget(jobId, fileName) {
    const job = this.jobs.get(jobId);
    if (!job || job.status === 'error' || !job.hlsDir) {
      return null;
    }
    const full = path.join(job.hlsDir, fileName);
    if (!fs.existsSync(full)) return null;
    return { path: full };
  }

  async open(inputPath, { waitReadyMs = 4000 } = {}) {
    const resolved = this.resolveInputPath(inputPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Video file not found: ${resolved}`);
    }
    const st = fs.statSync(resolved);
    if (!st.isFile()) {
      throw new Error(`Not a file: ${resolved}`);
    }

    const probe = await probeVideo(resolved);
    const id = makeCacheKey(resolved, st.size, st.mtimeMs);
    const existing = this.jobs.get(id);
    if (
      existing &&
      existing.status === 'ready' &&
      ((existing.streamMode === 'hls' && existing.hlsDir && isCompleteHlsCache(existing.hlsDir)) ||
        (existing.playablePath && fs.existsSync(existing.playablePath)))
    ) {
      this.activeJobId = id;
      this._recordRecent(existing);
      return this._serializeJob(existing);
    }
    if (existing && existing.status === 'transcoding') {
      this.activeJobId = id;
      return this._serializeJob(existing);
    }

    this._cancelActiveTranscode();

    const strategy = probe.compat?.strategy || 'transcode';
    const useHls = strategy === 'transcode';
    const job = {
      id,
      name: path.basename(resolved),
      sourcePath: resolved,
      extension: getExtension(resolved).replace(/^\./, '') || 'video',
      size: st.size,
      durationSec: probe.durationSec,
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      vcodec: probe.vcodec,
      acodec: probe.acodec,
      bitrateKbps: probe.bitrateKbps,
      strategy,
      strategyReason: probe.compat?.reason || '',
      status: strategy === 'direct' ? 'ready' : 'transcoding',
      progress: strategy === 'direct' ? { percent: 100, speed: 'direct', fps: 0 } : { percent: 0, speed: '', fps: 0 },
      error: null,
      streamMode: useHls ? 'hls' : 'range',
      playablePath: strategy === 'direct' ? resolved : null,
      hlsDir: null,
      streamMime: strategy === 'direct' ? getMimeType(resolved) : (useHls ? 'application/vnd.apple.mpegurl' : 'video/mp4'),
    };

    this.jobs.set(id, job);
    this.activeJobId = id;
    this._recordRecent(job);

    if (strategy === 'direct') {
      return this._serializeJob(job);
    }

    if (useHls) {
      const hlsDir = path.join(this.cacheDir, `${id}.hls`);
      if (isCompleteHlsCache(hlsDir)) {
        try {
          const now = new Date();
          fs.utimesSync(path.join(hlsDir, 'index.m3u8'), now, now);
        } catch {}
        job.hlsDir = hlsDir;
        job.status = 'ready';
        job.progress = { percent: 100, speed: 'cached', fps: 0, mode: 'hls' };
        return this._serializeJob(job);
      }

      let resolveFirstSeg;
      const firstSegPromise = new Promise(r => { resolveFirstSeg = r; });
      const bgPromise = this._prepareJobCache(job, probe, {
        hlsDir,
        onFirstSegment: () => resolveFirstSeg?.(),
      });
      if (waitReadyMs > 0) {
        await Promise.race([
          bgPromise.catch(() => {}),
          firstSegPromise,
          new Promise(r => setTimeout(r, waitReadyMs)),
        ]);
      }
      return this._serializeJob(job);
    }

    const cachedMp4 = path.join(this.cacheDir, `${id}.mp4`);
    if (fs.existsSync(cachedMp4) && fs.statSync(cachedMp4).size > 0) {
      try {
        const now = new Date();
        fs.utimesSync(cachedMp4, now, now);
      } catch {}
      job.playablePath = cachedMp4;
      job.status = 'ready';
      job.progress = { percent: 100, speed: 'cached', fps: 0 };
      return this._serializeJob(job);
    }

    const bgPromise = this._prepareJobCache(job, probe, { cachedMp4 });
    if (waitReadyMs > 0) {
      await Promise.race([
        bgPromise.catch(() => {}),
        new Promise(r => setTimeout(r, waitReadyMs)),
      ]);
    }
    return this._serializeJob(job);
  }

  async _prepareJobCache(job, probe, { cachedMp4 = null, hlsDir = null, onFirstSegment = null } = {}) {
    const tmpMp4 = cachedMp4 ? path.join(this.cacheDir, `${job.id}.${process.pid}.tmp.mp4`) : null;
    const cleanupAttempt = () => {
      try {
        if (tmpMp4 && fs.existsSync(tmpMp4)) fs.unlinkSync(tmpMp4);
        if (hlsDir) {
          fs.rmSync(hlsDir, { recursive: true, force: true });
          fs.mkdirSync(hlsDir, { recursive: true });
        }
      } catch {}
    };

    const attempts = [];
    if (job.strategy === 'remux' && !hlsDir) {
      attempts.push({ mode: 'remux', encoder: 'copy' });
    }
    attempts.push({ mode: 'transcode', encoder: 'h264_nvenc' });
    attempts.push({ mode: 'transcode', encoder: 'libx264' });

    let lastErr = null;
    for (const att of attempts) {
      if (this.activeJobId !== job.id && job.status !== 'transcoding') break;
      cleanupAttempt();
      let segTimer = null;
      let firstFired = false;
      const checkFirstSeg = () => {
        if (!hlsDir || firstFired) return;
        if (hasReadyHlsSegment(hlsDir)) {
          firstFired = true;
          job.hlsDir = hlsDir;
          onFirstSegment?.();
        }
      };

      try {
        const { child, promise } = runFfmpegAttempt({
          inputPath: job.sourcePath,
          outputPath: tmpMp4 || '',
          mode: att.mode,
          probe,
          encoder: att.encoder,
          durationSec: job.durationSec,
          hlsDir,
          onProgress: p => {
            job.progress = { ...p, encoder: att.encoder, mode: hlsDir ? 'hls' : att.mode };
            checkFirstSeg();
          },
        });
        this.activeFfmpegChild = child;
        if (hlsDir) {
          segTimer = setInterval(checkFirstSeg, 120);
        }
        await promise;
        if (segTimer) clearInterval(segTimer);
        this.activeFfmpegChild = null;

        if (hlsDir) {
          if (!isCompleteHlsCache(hlsDir)) {
            throw new Error('Produced incomplete HLS stream');
          }
          job.hlsDir = hlsDir;
          pruneCacheDir(this.cacheDir, undefined, new Set([hlsDir]));
          onFirstSegment?.();
        } else {
          if (!fs.existsSync(tmpMp4) || fs.statSync(tmpMp4).size === 0) {
            throw new Error('Produced empty MP4 file');
          }
          fs.renameSync(tmpMp4, cachedMp4);
          pruneCacheDir(this.cacheDir, undefined, new Set([cachedMp4]));
          job.playablePath = cachedMp4;
        }
        job.status = 'ready';
        job.progress = { percent: 100, speed: att.encoder, fps: 0, mode: hlsDir ? 'hls' : att.mode };
        return;
      } catch (err) {
        if (segTimer) clearInterval(segTimer);
        this.activeFfmpegChild = null;
        try {
          if (tmpMp4 && fs.existsSync(tmpMp4)) fs.unlinkSync(tmpMp4);
          if (hlsDir) fs.rmSync(hlsDir, { recursive: true, force: true });
        } catch {}
        lastErr = err;
        if (err?.code === 'CANCELLED') {
          job.status = 'error';
          job.error = 'Cancelled';
          return;
        }
      }
    }

    job.status = 'error';
    job.error = lastErr?.message || 'Failed to prepare video for playback';
  }

  async openUploadedBlob(fileName, buffer) {
    const safeName = path.basename(String(fileName || 'video.avi')).replace(/[^\w.\- ()\u0400-\u04FF]/g, '_') || 'video.avi';
    const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 12);
    const dir = path.join(this.uploadsDir, hash);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, safeName);
    if (!fs.existsSync(target) || fs.statSync(target).size !== buffer.length) {
      fs.writeFileSync(target, buffer);
    }
    return this.open(target, { waitReadyMs: 6000 });
  }

  async snapshot({ filePath = null, timeSec = null } = {}) {
    let targetPath = null;
    let duration = 0;
    if (filePath) {
      targetPath = this.resolveInputPath(filePath);
      const p = await probeVideo(targetPath);
      duration = p.durationSec || 0;
    } else if (this.activeJobId) {
      const cur = this.jobs.get(this.activeJobId);
      if (cur) {
        targetPath = cur.sourcePath;
        duration = cur.durationSec || 0;
      }
    }
    if (!targetPath || !fs.existsSync(targetPath)) {
      throw new Error('No video file open or specified for snapshot');
    }
    const seek = timeSec != null ? Math.max(0, Number(timeSec) || 0) : (duration > 2 ? Number((duration * 0.2).toFixed(2)) : 0);
    const pngBuf = await extractFramePng(targetPath, seek);
    return {
      sourcePath: targetPath,
      name: path.basename(targetPath),
      timeSec: seek,
      bytes: pngBuf.length,
      base64: pngBuf.toString('base64'),
    };
  }

  async convertToMp4(inputPath, outputPath = null) {
    const resolved = this.resolveInputPath(inputPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Video file not found: ${resolved}`);
    }
    const parsed = path.parse(resolved);
    const dest = outputPath
      ? this.resolveInputPath(outputPath)
      : path.join(parsed.dir, `${parsed.name}.mp4`);
    if (path.resolve(dest).toLowerCase() === path.resolve(resolved).toLowerCase()) {
      throw new Error('Output path must differ from source path');
    }

    const st = fs.statSync(resolved);
    const probe = await probeVideo(resolved);
    const strategy = probe.compat?.strategy || 'transcode';
    const tmpDest = `${dest}.${process.pid}.tmp.mp4`;

    // Reuse completed HLS cache if present so large videos export in seconds.
    const hlsDir = path.join(this.cacheDir, `${makeCacheKey(resolved, st.size, st.mtimeMs)}.hls`);
    if (isCompleteHlsCache(hlsDir)) {
      try {
        await remuxHlsToMp4(path.join(hlsDir, 'index.m3u8'), tmpDest, { hasAudio: probe.hasAudio });
        fs.renameSync(tmpDest, dest);
        const outStat = fs.statSync(dest);
        return {
          ok: true,
          sourcePath: resolved,
          outputPath: dest,
          size: outStat.size,
          encoder: 'hls-copy',
          mode: 'remux',
        };
      } catch {
        try { if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest); } catch {}
      }
    }

    const attempts = [];
    if (strategy === 'remux' || strategy === 'direct') {
      attempts.push({ mode: 'remux', encoder: 'copy' });
    }
    attempts.push({ mode: 'transcode', encoder: 'h264_nvenc' });
    attempts.push({ mode: 'transcode', encoder: 'libx264' });

    let lastErr = null;
    for (const att of attempts) {
      try {
        const { promise } = runFfmpegAttempt({
          inputPath: resolved,
          outputPath: tmpDest,
          mode: att.mode,
          probe,
          encoder: att.encoder,
          durationSec: probe.durationSec,
        });
        await promise;
        fs.renameSync(tmpDest, dest);
        const outStat = fs.statSync(dest);
        return {
          ok: true,
          sourcePath: resolved,
          outputPath: dest,
          size: outStat.size,
          encoder: att.encoder,
          mode: att.mode,
        };
      } catch (err) {
        try { if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest); } catch {}
        lastErr = err;
      }
    }
    throw lastErr || new Error('Conversion failed');
  }

  openInSystem(inputPath = null, { useFfplay = false } = {}) {
    const target = inputPath
      ? this.resolveInputPath(inputPath)
      : (this.activeJobId ? this.jobs.get(this.activeJobId)?.sourcePath : null);
    if (!target || !fs.existsSync(target)) {
      throw new Error('Video file not found');
    }
    if (useFfplay) {
      const { ffplay } = getBinaries();
      const child = spawn(ffplay, ['-autoexit', '-window_title', path.basename(target), target], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      return { ok: true, path: target, launcher: 'ffplay' };
    }
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', target], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [target], { detached: true, stdio: 'ignore' });
      child.unref();
    } else {
      const child = spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
      child.unref();
    }
    return { ok: true, path: target, launcher: 'system' };
  }

  async dispose() {
    this._cancelActiveTranscode();
  }
}
