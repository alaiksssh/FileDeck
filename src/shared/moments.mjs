// Moments are points in the file of a video: { id, kind, time, name, color }. In MediaDeck they are
// only marks placed by hand in the editor. A montage shows those of the parts of the picture that it
// plays, as often as it plays them.
import { VIDEO } from './pieces.mjs';

export const NAME_LENGTH = 60;
export const KINDS = {
  mark: { name: 'kind.mark', icon: 'flag', color: 'warn' },
};

/** Colours a mark can take, from the theme. */
export const MARK_COLORS = ['gpu', 'ram', 'cpu', 'net', 'disk', 'charge', 'warn', 'violet'];

export function colorOf(moment) {
  if (moment.kind === 'mark') return MARK_COLORS.includes(moment.color) ? moment.color : 'warn';
  return KINDS[moment.kind]?.color || 'warn';
}

/** [{ id, moment, number, at }] in the order of the montage. `number` counts within a kind, in the file. */
export function placeMoments(moments, pieces) {
  const numbers = new Map();
  const numbered = [...moments].sort((a, b) => a.time - b.time).map((moment) => {
    numbers.set(moment.kind, (numbers.get(moment.kind) || 0) + 1);
    return { moment, number: numbers.get(moment.kind) };
  });
  const placed = [];
  for (const piece of pieces) {
    if (piece.lane !== VIDEO) continue;
    for (const { moment, number } of numbered) {
      if (moment.time < piece.from || moment.time >= piece.to) continue;
      placed.push({ id: moment.id, moment, number, at: piece.at + (moment.time - piece.from) / piece.speed });
    }
  }
  return placed.sort((a, b) => a.at - b.at);
}

/** Marks have no name until one is given. `t` gives the words of the interface: the name of a kind is a key. */
export function labelOf({ moment, number }, t = (key) => key) {
  if (moment.name || moment.kind === 'mark') return moment.name;
  return `${t((KINDS[moment.kind] || KINDS.mark).name)} ${number}`;
}

/** The moments of the file that saving this montage produces. */
export function carryMoments(moments, pieces) {
  return placeMoments(moments, pieces).map(({ moment, at }, i) => ({ ...moment, id: i + 1, time: at }));
}

/**
 * Where a time of the file is in the file that saving this montage produces: the first place the
 * montage plays it. Undefined when the montage leaves it out, or when there is no time.
 */
export function carryTime(time, pieces) {
  if (!Number.isFinite(time)) return undefined;
  return placeMoments([{ kind: 'mark', time }], pieces)[0]?.at;
}
