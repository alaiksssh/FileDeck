// What takes room in the library, and what compressing videos to H.265 would give back.

/** Codecs that H.265 would barely shrink: they are already as efficient. */
export const MODERN = new Set(['hevc', 'av1', 'vp9']);

/** Measured on game recordings with the settings of the compressor: from 42 to 52 % of the size. */
export const RATIO = 0.5;

export const AGES = [
  { id: 'all', days: 0 },
  { id: 'week', days: 7 },
  { id: 'month', days: 30 },
  { id: 'quarter', days: 91 },
];

export function compressible(clip) {
  return clip.kind === 'video' && !clip.busy && !clip.broken && Boolean(clip.codec) && !MODERN.has(clip.codec) && clip.size > 0;
}

export const estimateAfter = (clip) => Math.round(clip.size * RATIO);

export const olderThan = (clip, days, now = Date.now()) => !days || clip.date <= now - days * 864e5;

/**
 * Sizes by root of the library and by its first folders, largest first: the folder of a file is
 * the folder it is in right under its root, or the root itself. Past `max` rows, the smallest share
 * the last one.
 */
export function byFolder(clips, max = 6) {
  const totals = new Map();
  for (const clip of clips) {
    const rest = clip.root && clip.path.slice(clip.root.length).split(/[\\/]/).filter(Boolean);
    const dir = rest && rest.length > 1 ? `${clip.root.replace(/[\\/]$/, '')}\\${rest[0]}` : clip.root || clip.dir;
    const total = totals.get(dir) || { dir, size: 0, count: 0 };
    total.size += clip.size;
    total.count += 1;
    totals.set(dir, total);
  }
  const sorted = [...totals.values()].sort((a, b) => b.size - a.size);
  if (sorted.length <= max) return sorted;
  const rest = sorted.slice(max - 1);
  return [...sorted.slice(0, max - 1), {
    dir: null,
    folders: rest.length,
    size: rest.reduce((sum, item) => sum + item.size, 0),
    count: rest.reduce((sum, item) => sum + item.count, 0),
  }];
}
