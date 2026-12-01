import path from 'node:path';

export const NATIVE_WEB_EXTENSIONS = ['.mp4', '.m4v', '.webm', '.ogv'];

export const VIEWER_FILE_EXTENSIONS = [
  '.avi',
  '.mkv',
  '.wmv',
  '.mov',
  '.flv',
  '.ts',
  '.m2ts',
  '.mpg',
  '.mpeg',
  '.3gp',
  '.vob',
  '.asf',
  '.divx',
  '.xvid',
  '.mxf',
];

export const ALL_VIDEO_EXTENSIONS = [
  ...VIEWER_FILE_EXTENSIONS,
  ...NATIVE_WEB_EXTENSIONS,
];

const MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.wmv': 'video/x-ms-wmv',
  '.mov': 'video/quicktime',
  '.flv': 'video/x-flv',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.3gp': 'video/3gpp',
  '.vob': 'video/dvd',
  '.asf': 'video/x-ms-asf',
  '.divx': 'video/divx',
  '.xvid': 'video/x-xvid',
  '.mxf': 'application/mxf',
};

const CHROMIUM_COMPAT_VCODECS_MP4 = new Set(['h264', 'vp9', 'av1']);
const CHROMIUM_COMPAT_ACODECS_MP4 = new Set(['aac', 'mp3', 'opus', 'flac']);
const CHROMIUM_COMPAT_VCODECS_WEBM = new Set(['vp8', 'vp9', 'av1']);
const CHROMIUM_COMPAT_ACODECS_WEBM = new Set(['opus', 'vorbis']);
const CHROMIUM_COMPAT_PIX_FMTS = new Set(['yuv420p', 'yuvj420p', 'nv12', '']);

export function getExtension(filePath) {
  return path.extname(String(filePath || '')).toLowerCase();
}

export function isSupportedVideo(filePath) {
  return ALL_VIDEO_EXTENSIONS.includes(getExtension(filePath));
}

export function getMimeType(filePath) {
  return MIME_BY_EXT[getExtension(filePath)] || 'application/octet-stream';
}

export function evaluateCompatibility(filePath, probe) {
  const ext = getExtension(filePath);
  const vcodec = String(probe?.vcodec || '').toLowerCase();
  const acodec = String(probe?.acodec || '').toLowerCase();
  const pixFmt = String(probe?.pixFmt || '').toLowerCase();
  const pixOk = CHROMIUM_COMPAT_PIX_FMTS.has(pixFmt) || pixFmt.startsWith('yuv420p(');

  if (ext === '.mp4' || ext === '.m4v') {
    const vOk = !vcodec || (CHROMIUM_COMPAT_VCODECS_MP4.has(vcodec) && pixOk);
    const aOk = !acodec || CHROMIUM_COMPAT_ACODECS_MP4.has(acodec);
    if (vOk && aOk) {
      return { strategy: 'direct', reason: 'Native MP4/H.264 stream' };
    }
  }

  if (ext === '.webm') {
    const vOk = !vcodec || (CHROMIUM_COMPAT_VCODECS_WEBM.has(vcodec) && pixOk);
    const aOk = !acodec || CHROMIUM_COMPAT_ACODECS_WEBM.has(acodec);
    if (vOk && aOk) {
      return { strategy: 'direct', reason: 'Native WebM stream' };
    }
  }

  if (ext === '.ogv') {
    if ((!vcodec || vcodec === 'theora') && (!acodec || acodec === 'vorbis' || acodec === 'opus')) {
      return { strategy: 'direct', reason: 'Native Ogg stream' };
    }
  }

  if (vcodec === 'h264' && pixOk) {
    const copyAudio = !acodec || acodec === 'aac' || acodec === 'mp3';
    return {
      strategy: 'remux',
      copyAudio,
      reason: copyAudio
        ? `Fast remux (${ext} H.264 -> MP4)`
        : `Video copy + audio AAC (${ext} H.264+${acodec} -> MP4)`,
    };
  }

  return {
    strategy: 'transcode',
    copyAudio: acodec === 'aac' || acodec === 'mp3',
    reason: `Transcode ${vcodec || ext} -> H.264 MP4`,
  };
}
