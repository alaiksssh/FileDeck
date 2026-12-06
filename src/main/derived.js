// Everything made from the files (thumbnails, copies the player can read) lives in the app cache.
const fs = require('node:fs/promises');
const path = require('node:path');
const { ffmpeg, limiter } = require('./ffmpeg');
const { analyse } = require('./audio');
const { t } = require('./i18n');

// The editor's film strip: one picture every 3 s, between 14 and 80 of them.
const filmFrames = (duration) => Math.round(Math.min(80, Math.max(14, duration / 3)));

const END_MARGIN = 0.25; // Seconds kept before the end of a video when taking a picture.
const THUMB_DAYS = 30;
const PLAY_DAYS = 3; // Copies for the player weigh as much as the video: they go soon.

// What the player of the window reads as it is. Anything else gets a copy it can read (`playable`).
const VIDEO_OK = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1', 'theora']);
const AUDIO_OK = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);
const CONTAINER_OK = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', 'ogv']);

/**
 * How the player can read a video: 'direct', 'remux' (the picture is copied into an MP4, the sound
 * made AAC: quick) or 'encode' (the picture is encoded again: slow).
 */
function playMode(clip) {
  if (!VIDEO_OK.has(clip.codec)) return 'encode';
  const sound = clip.audio?.[0];
  if (CONTAINER_OK.has(clip.ext) && (!sound || AUDIO_OK.has(sound.codec))) return 'direct';
  return 'remux';
}

class Derived {
  /** `imageThumb(file, out, width)` writes a JPEG thumbnail of a picture (Windows reads its rotation). */
  constructor(dir, { imageThumb = null } = {}) {
    this.dir = dir;
    this.imageThumb = imageThumb;
    this.pending = new Map();
    this.images = limiter(4);
  }

  /** Everything here can be made again, so old files are dropped to keep the cache small. */
  async prune() {
    const now = Date.now();
    for (const name of await fs.readdir(this.dir).catch(() => [])) {
      const file = path.join(this.dir, name);
      const stat = await fs.stat(file).catch(() => null);
      // Copies as big as the videos go soon: those for the player and the editor's proxies.
      const days = name.endsWith('-play.mp4') || name.endsWith('-proxy.mp4') ? PLAY_DAYS : THUMB_DAYS;
      if (stat?.isFile() && stat.mtimeMs < now - days * 864e5) await fs.rm(file, { force: true }).catch(() => {});
    }
  }

  async cached(name, make) {
    const target = path.join(this.dir, name);
    if (this.pending.has(target)) return this.pending.get(target);
    const job = (async () => {
      if (await fs.stat(target).then((s) => s.size > 0, () => false)) return target;
      await fs.mkdir(this.dir, { recursive: true });
      const temp = path.join(this.dir, `tmp-${name}`);
      try {
        await make(temp);
        await fs.rename(temp, target);
      } catch (error) {
        await fs.rm(temp, { force: true }).catch(() => {});
        throw error;
      }
      return target;
    })().finally(() => this.pending.delete(target));
    this.pending.set(target, job);
    return job;
  }

  /** `time` is the picture the user chose for the card, if any: each choice has a file of its own. */
  thumbOf(clip, time) {
    if (!Number.isFinite(time)) return { time: clip.duration * 0.4, name: `${clip.key}-thumb.jpg` };
    const at = Math.min(Math.max(0, time), Math.max(0, clip.duration - END_MARGIN));
    return { time: at, name: `${clip.key}-thumb-${Math.round(at * 1000)}.jpg` };
  }

  thumb(clip, chosen) {
    const { time, name } = this.thumbOf(clip, chosen);
    if (clip.kind === 'image') {
      return this.cached(name, (out) => this.images(async () => {
        if (this.imageThumb) await this.imageThumb(clip.path, out, 480);
        else await ffmpeg(['-i', clip.path, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', '-y', out], { low: true });
      }));
    }
    return this.cached(name, (out) => this.images(() => ffmpeg([
      '-ss', String(time), '-i', clip.path, '-an', '-frames:v', '1',
      '-vf', 'scale=480:-2', '-q:v', '4', '-update', '1', '-y', out,
    ], { low: true })));
  }

  /** A picture of a video at `time`, `width` pixels wide, kept as `name`. */
  frame(clip, time, width, name) {
    return this.cached(name, (out) => this.images(() => ffmpeg([
      '-ss', String(time), '-i', clip.path, '-an', '-frames:v', '1',
      '-vf', `scale=${width}:-2`, '-q:v', '4', '-update', '1', '-y', out,
    ], { low: true })));
  }

  /** The `index`th picture of the editor's film strip. */
  strip(clip, index) {
    const count = filmFrames(clip.duration);
    const i = Math.min(count - 1, Math.max(0, Math.floor(index)));
    // Past the start of the last picture, ffmpeg writes nothing and says nothing: in a video of a
    // second or two at a low frame rate, the last pictures of the strip would fall there.
    const time = Math.min((clip.duration * (i + 0.5)) / count, Math.max(0, clip.duration - END_MARGIN));
    return this.frame(clip, time, 192, `${clip.key}-film${count}-${i}.jpg`);
  }

  /** One sound track alone, which the editor plays next to the picture. */
  track(clip, index) {
    const stream = clip.audio[index];
    if (!stream) throw new Error(t('derived.noTrack'));
    const codec = stream.codec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k'];
    return this.cached(`${clip.key}-track${index}.m4a`, (out) => ffmpeg([
      '-i', clip.path, '-map', `0:a:${index}`, '-vn', ...codec, '-movflags', '+faststart', '-y', out,
    ]));
  }

  /** A light copy of the picture for the editor, when the player cannot read the file. */
  proxy(clip) {
    return this.cached(`${clip.key}-proxy.mp4`, (out) => ffmpeg([
      '-i', clip.path, '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale=-2:'min(720,ih)'",
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-g', '30', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-movflags', '+faststart', '-y', out,
    ], { low: true }));
  }

  /** The sound of each track, read once: the editor draws waves and names tracks from it. */
  async analysis(clip) {
    const file = await this.cached(`${clip.key}-audio5.json`, async (out) => {
      await fs.writeFile(out, JSON.stringify(await analyse(clip.path, clip)));
    });
    return JSON.parse(await fs.readFile(file, 'utf8'));
  }

  /** Where a copy the player reads would be, once made. */
  playName(clip) {
    return `${clip.key}-play.mp4`;
  }

  /**
   * A copy of the video the player can read, made once and kept a few days. `force` makes the slow
   * kind, for a video the player refused although its codecs looked fine.
   */
  playable(clip, { force = false, signal, onProgress = () => {} } = {}) {
    const mode = force ? 'encode' : playMode(clip);
    const picture = mode === 'remux'
      ? ['-c:v', 'copy', ...(clip.codec === 'hevc' ? ['-tag:v', 'hvc1'] : [])]
      : ['-vf', "scale=-2:'min(1080,ih)'", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p'];
    return this.cached(this.playName(clip), (out) => ffmpeg([
      '-progress', 'pipe:1', '-nostats',
      '-i', clip.path, '-map', '0:v:0', '-map', '0:a:0?', ...picture,
      '-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4', '-y', out,
    ], {
      low: true,
      signal,
      onData: (data) => {
        const time = String(data).match(/out_time_us=(\d+)/);
        if (time && clip.duration > 0) onProgress(Math.min(1, Number(time[1]) / 1e6 / clip.duration));
      },
    }));
  }

  /** The copy for the player, if it was made already. */
  async readyCopy(clip) {
    const file = path.join(this.dir, this.playName(clip));
    return (await fs.stat(file).then((s) => s.size > 0, () => false)) ? file : null;
  }
}

module.exports = { Derived, playMode, filmFrames };
