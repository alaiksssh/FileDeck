// The text editor of FileDeck (since 1.7.0), as in the file manager of a game server panel: a text or
// code file of the library opens in the app, is changed and saved in place. The file keeps its
// encoding and its line ends, so a configuration file read by another program stays as it expects it.
// Files sent from a phone are written here too.
const fs = require('node:fs');
const path = require('node:path');
const { validName } = require('./naming');
const { freeName } = require('./library');
const { t } = require('./i18n');

const TEXT_LIMIT = 5 * 1024 * 1024; // Bytes; a larger file is a log or a dump, not something to edit by hand.
const { editable } = require('../shared/fileTypes.mjs');

/** How the bytes of a file are text: its encoding and whether it starts with a byte order mark. */
function decode(buffer) {
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { text: buffer.subarray(3).toString('utf8'), encoding: 'utf8bom' };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return { text: buffer.subarray(2).toString('utf16le'), encoding: 'utf16le' };
  // A zero byte is never in a text written in UTF-8 or in a Windows code page: it is a binary file.
  if (buffer.subarray(0, 8192).includes(0)) throw new Error(t('text.binary'));
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer), encoding: 'utf8' };
  } catch {
    // An old file of Windows, in its code page: latin1 gives every byte back as it was.
    return { text: buffer.toString('latin1'), encoding: 'latin1' };
  }
}

/** The bytes of `text` in `encoding`. A character latin1 cannot hold makes the file UTF-8. */
function encode(text, encoding) {
  if (encoding === 'utf8bom') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
  if (encoding === 'utf16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  // eslint-disable-next-line no-control-regex
  if (encoding === 'latin1' && !/[^\u0000-ÿ]/.test(text)) return Buffer.from(text, 'latin1');
  return Buffer.from(text, 'utf8');
}

/** Line ends of Windows when the file has more of them than of the others. */
function lineEnds(text) {
  const windows = (text.match(/\r\n/g) || []).length;
  return windows && windows >= (text.match(/(?<!\r)\n/g) || []).length ? 'crlf' : 'lf';
}

class TextFiles {
  constructor({ library, folders }) {
    Object.assign(this, { library, folders });
  }

  async editableClip(clip) {
    if (!clip || clip.kind !== 'file' || !editable(clip.ext)) throw new Error(t('text.notText'));
    return clip;
  }

  /** { text, encoding, eol, mtime, size } of a text file; the page edits `text` with "\n" line ends. */
  async read(clip) {
    await this.editableClip(clip);
    const stat = await fs.promises.stat(clip.path);
    if (stat.size > TEXT_LIMIT) throw new Error(t('text.tooLarge', { size: Math.round(TEXT_LIMIT / 1048576) }));
    const { text, encoding } = decode(await fs.promises.readFile(clip.path));
    return { text: text.replace(/\r\n/g, '\n'), encoding, eol: lineEnds(text), mtime: stat.mtimeMs, size: stat.size };
  }

  /**
   * Writes `text` over the file. `mtime` is the time of the file when it was read: if another program
   * changed it since, nothing is written and { conflict: true } comes back, unless `force`.
   * The text is written next to the file under a hidden name, then put in its place, so a full disk or
   * a crash never leaves half a file. Returns { mtime, size }.
   */
  async save(clip, text, { encoding = 'utf8', eol = 'lf', mtime = null, force = false } = {}) {
    await this.editableClip(clip);
    if (typeof text !== 'string') throw new Error(t('text.notText'));
    const before = await fs.promises.stat(clip.path);
    if (!force && Number.isFinite(mtime) && Math.abs(before.mtimeMs - mtime) > 1) return { conflict: true };
    const body = encode(eol === 'crlf' ? text.replace(/\r?\n/g, '\r\n') : text, encoding);
    if (body.length > TEXT_LIMIT) throw new Error(t('text.tooLarge', { size: Math.round(TEXT_LIMIT / 1048576) }));
    const part = path.join(path.dirname(clip.path), `.${path.basename(clip.path)}.part`);
    try {
      await fs.promises.writeFile(part, body, { flag: 'w' });
      try {
        await fs.promises.rename(part, clip.path);
      } catch {
        // Another program holds the file open (a server reading its settings): written in place then.
        await fs.promises.rm(part, { force: true });
        await fs.promises.writeFile(clip.path, body);
      }
    } catch (error) {
      await fs.promises.rm(part, { force: true }).catch(() => {});
      throw new Error(t('text.cannotSave', { error: error.code || error.message }));
    }
    const stat = await this.library.rewritten(clip.id);
    return { mtime: stat.mtimeMs, size: stat.size };
  }

  /** A new empty file in a folder of the library. Returns its id once the library holds it. */
  async create(dir, name) {
    this.folders.check(dir);
    const clean = String(name ?? '').trim();
    if (!validName(clean)) throw new Error(t('files.badName'));
    const file = path.join(dir, clean);
    await fs.promises.writeFile(file, '', { flag: 'wx' }).catch((error) => {
      throw new Error(error.code === 'EEXIST' ? t('text.taken') : t('text.cannotSave', { error: error.code || error.message }));
    });
    await this.library.scan();
    return this.library.idOf(file);
  }

  /**
   * A file sent from a phone or a browser, as a stream, into a folder of the library. Written under a
   * hidden name, then given a free name: a file already there is never replaced.
   */
  async receive(stream, dir, name) {
    this.folders.check(dir);
    const clean = path.basename(String(name ?? '').trim());
    if (!validName(clean)) throw new Error(t('files.badName'));
    const part = path.join(dir, `.${clean}.${Date.now()}.part`);
    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(part, { flags: 'wx' });
        stream.on('error', reject);
        // The phone left before the end: what came is thrown away.
        stream.on('close', () => { if (!stream.readableEnded) reject(new Error(t('text.cut'))); });
        out.on('error', reject);
        out.on('finish', resolve);
        stream.pipe(out);
      });
      const parsed = path.parse(clean);
      const file = freeName(dir, parsed.name, parsed.ext);
      await fs.promises.rename(part, file);
      this.library.schedule(300);
      return path.basename(file);
    } catch (error) {
      await fs.promises.rm(part, { force: true }).catch(() => {});
      throw error;
    }
  }
}

module.exports = { TextFiles, decode, encode, lineEnds, TEXT_LIMIT };
