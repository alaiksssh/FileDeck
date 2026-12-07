// shelf://app/ serves the UI and the files, by id only: the page can never request an arbitrary path.
const fs = require('node:fs/promises');
const path = require('node:path');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.gif': 'image/gif', '.bmp': 'image/bmp',
  '.avif': 'image/avif', '.mp4': 'video/mp4', '.ogv': 'video/ogg', '.m4v': 'video/mp4', '.mov': 'video/mp4',
  '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv', '.ts': 'video/mp2t',
  // Sound tracks of the editor, and its music.
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav',
  '.flac': 'audio/flac', '.aac': 'audio/aac', '.json': 'application/json',
};
const CHUNK = 1024 * 1024;

// Since 1.6.0 the library holds any file, written by anyone: a web page, an SVG or a script downloaded
// once must never run as part of FileDeck's page (or HubStation's, for a phone). Any file that is
// neither a video nor a picture goes out as plain text (what can be read in the page), as sound, or
// as bytes to download; and every file of the library carries a sandbox that forbids scripts even when
// opened alone.
const TEXT_FILES = new Set(['.txt', '.md', '.log', '.nfo', '.srt', '.ass', '.vtt', '.sub', '.csv', '.json', '.xml', '.yml',
  '.yaml', '.toml', '.ini', '.cfg']);
const SOUND_FILES = new Set(['.m4a', '.mp3', '.ogg', '.opus', '.wav', '.flac', '.aac']);

/** The headers a file of the library is served with: `clip` is that of the library (kind, path). */
function libraryHeaders(clip) {
  const headers = { 'Content-Security-Policy': "sandbox; default-src 'none'", 'X-Content-Type-Options': 'nosniff' };
  if (clip.kind !== 'file') return headers;
  const extension = path.extname(clip.path).toLowerCase();
  if (TEXT_FILES.has(extension)) headers['Content-Type'] = 'text/plain; charset=utf-8';
  else if (!SOUND_FILES.has(extension)) {
    headers['Content-Type'] = 'application/octet-stream';
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(clip.path))}`;
  }
  return headers;
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) return [Math.max(0, size - Number(match[2])), size - 1];
  return [Number(match[1]), match[2] ? Math.min(Number(match[2]), size - 1) : size - 1];
}

async function serveFile(file, rangeHeader) {
  const { size } = await fs.stat(file);
  const range = parseRange(rangeHeader, size);
  if (range && range[0] > range[1]) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  const [start, end] = range || [0, size - 1];
  let position = start;

  const body = new ReadableStream({
    async pull(controller) {
      if (position > end) {
        controller.close();
        return;
      }
      // Opened per chunk, so a paused player never locks a file against rename or delete.
      const handle = await fs.open(file, 'r');
      try {
        const length = Math.min(CHUNK, end - position + 1);
        const { bytesRead, buffer } = await handle.read(Buffer.alloc(length), 0, length, position);
        position += bytesRead;
        if (bytesRead) controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
        else controller.close();
      } catch (error) {
        // The player cancels streams on every seek; enqueue then throws, which is expected.
        if (error.code !== 'ERR_INVALID_STATE') throw error;
      } finally {
        await handle.close();
      }
    },
  });

  const headers = {
    'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  return new Response(body, { status: range ? 206 : 200, headers });
}

/**
 * The file behind `/<kind>/<id>` for a file of the library: the file itself, its thumbnail, the copy
 * the player reads, or what the editor needs. The page of the PC and the phones (remote.js) both
 * ask here. Null when there is no such kind.
 */
async function fileOf(kind, clip, { library, derived }, index) {
  const routes = {
    media: () => clip.path,
    thumb: () => derived.thumb(clip, library.thumbOf(clip)),
    // The copy the player reads, once `playable` made it.
    play: async () => (await derived.readyCopy(clip)) || Promise.reject(new Error('Not ready')),
    // The editor: pictures of its film strip, each sound track alone, a light copy of the picture.
    strip: () => derived.strip(clip, Number(index) || 0),
    track: () => derived.track(clip, Number(index) || 0),
    proxy: () => derived.proxy(clip),
  };
  if (!Object.hasOwn(routes, kind)) return null;
  if (kind !== 'media' && (!clip.key || (clip.broken && clip.kind !== 'image'))) throw new Error('Not made');
  return routes[kind]();
}

const FILE_KINDS = new Set(['media', 'thumb', 'play', 'strip', 'track', 'proxy']);

function createHandler({ library, derived, privacy, music }) {
  const source = path.join(__dirname, '..');

  return async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== 'app') return new Response(null, { status: 404 });
      const [kind, id, index] = url.pathname.slice(1).split('/');

      let file;
      if (FILE_KINDS.has(kind)) {
        const clip = library.get(id);
        // A locked file, or its thumbnail, only once the PIN is typed.
        if (privacy && !privacy.allows(clip)) return new Response(null, { status: 404 });
        file = await fileOf(kind, clip, { library, derived }, index);
        const response = await serveFile(file, request.headers.get('range'));
        if (kind === 'media') for (const [name, value] of Object.entries(libraryHeaders(clip))) response.headers.set(name, value);
        return response;
      } else {
        file = path.join(source, decodeURIComponent(url.pathname === '/' ? '/ui/index.html' : url.pathname));
        if (kind === 'music') {
          file = music?.fileOf(id || '');
          if (!file) return new Response(null, { status: 404 });
          return await serveFile(file, request.headers.get('range'));
        }
        const allowed = ['ui', 'shared'].some((dir) => file.startsWith(path.join(source, dir) + path.sep));
        if (!allowed) return new Response(null, { status: 404 });
      }
      return await serveFile(file, request.headers.get('range'));
    } catch {
      return new Response(null, { status: 404 });
    }
  };
}

module.exports = { createHandler, parseRange, serveFile, fileOf, libraryHeaders };
