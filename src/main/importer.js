// Videos and pictures dropped on the window from the Explorer. A dropped file is copied into a folder
// of the library: the original stays where it was. A file that is already in the library is not
// copied again; it only takes the category, tags or favourite it was dropped on.
const fs = require('node:fs');
const path = require('node:path');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { EXTENSIONS, walk, freeName, fingerprint, inside } = require('./library');
const { t } = require('./i18n');

const key = (dir) => path.resolve(dir).toLowerCase();
const samePath = (a, b) => key(a) === key(b);

/** The folder named most often, or null. Ties go to the first one met. */
function mostCommon(dirs) {
  const counts = new Map();
  for (const dir of dirs) {
    const known = [...counts.keys()].find((other) => samePath(other, dir)) || dir;
    counts.set(known, (counts.get(known) || 0) + 1);
  }
  let best = null;
  for (const [dir, count] of counts) if (!best || count > counts.get(best)) best = dir;
  return best;
}

/** The root of the library that holds most files, else the first one that is there. */
function mainRoot(clips, { folders, exists = fs.existsSync }) {
  const online = folders.filter((dir) => exists(dir));
  const found = mostCommon(clips.map((clip) => clip.root).filter((root) => root && online.some((dir) => samePath(dir, root))));
  return found || online[0] || null;
}

/** The media files among the dropped paths, in the order given. A folder gives the files it holds. */
async function mediaIn(paths) {
  const files = [];
  for (const file of paths) {
    let stat;
    try {
      stat = await fs.promises.stat(file);
    } catch {
      continue; // Gone since the drop.
    }
    if (stat.isDirectory()) files.push(...(await walk(file)).files);
    else if (stat.isFile() && EXTENSIONS.has(path.extname(file).toLowerCase())) files.push(file);
  }
  return files.filter((file, i) => files.findIndex((other) => samePath(other, file)) === i);
}

/** Only the details a drop may give a file. */
function cleanPatch(patch = {}) {
  const clean = {};
  if (typeof patch.category === 'string') clean.category = patch.category;
  if (Array.isArray(patch.addTags)) clean.addTags = patch.addTags.filter((tag) => typeof tag === 'string');
  if (patch.favorite === true) clean.favorite = true;
  return clean;
}

/**
 * Copies the dropped files into `dir` (a folder of the library, else its main root) and gives them the
 * details of `patch`. The copy is written under a hidden name, then renamed once whole, so that a scan
 * never takes a half-written file. It keeps the time of the original.
 * Returns { copied, known, failed: [{ file, reason }] }.
 */
async function importFiles(paths, { library, settings, dir = null, patch = {}, signal, onProgress = () => {} }) {
  const files = await mediaIn(paths);
  if (!files.length) throw new Error(t('import.noMedia'));
  const { folders } = settings.data;
  const clips = library.list();
  const target = dir && library.knows(dir) ? dir : mainRoot(clips, { folders });
  if (!target) throw new Error(t('import.noFolder'));
  const details = cleanPatch(patch);
  const keys = [];
  const copies = [];
  const failed = [];
  let known = 0;
  for (const file of files) {
    try {
      const { size } = await fs.promises.stat(file);
      const content = await fingerprint(file, size);
      const inLibrary = folders.some((root) => inside(file, root)) || clips.some((clip) => clip.key === content);
      if (inLibrary) {
        known += 1;
        keys.push(content);
      } else {
        copies.push({ file, size, content });
      }
    } catch (error) {
      failed.push({ file, reason: error.message });
    }
  }

  const total = copies.reduce((sum, { size }) => sum + size, 0) || 1;
  let done = 0;
  let copied = 0;
  for (const { file, content } of copies) {
    if (signal?.aborted) break;
    const part = path.join(target, `.${path.basename(file)}.part`);
    try {
      await fs.promises.mkdir(target, { recursive: true });
      const count = new Transform({
        transform(chunk, _, next) {
          done += chunk.length;
          onProgress(done / total);
          next(null, chunk);
        },
      });
      await pipeline(fs.createReadStream(file), count, fs.createWriteStream(part, { flags: 'wx' }), { signal });
      const source = await fs.promises.stat(file);
      if ((await fs.promises.stat(part)).size !== source.size) throw new Error(t('import.short'));
      await fs.promises.utimes(part, source.atime, source.mtime);
      const parsed = path.parse(file);
      await fs.promises.rename(part, freeName(target, parsed.name, parsed.ext));
      copied += 1;
      keys.push(content);
    } catch (error) {
      await fs.promises.rm(part, { force: true }).catch(() => {});
      if (signal?.aborted) break;
      failed.push({ file, reason: error.message });
    }
  }

  if (keys.length && Object.keys(details).length) library.updateKeys(keys, details);
  if (copied) await library.scan();
  return { copied, known, failed, dir: target };
}

module.exports = { mainRoot, mediaIn, cleanPatch, importFiles, mostCommon };
