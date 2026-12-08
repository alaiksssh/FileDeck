// The changes of the picture editor (1.9.0) as data, without a canvas, so they can be tested.
//
// A change list `ops` never touches the picture: it is played on the original each time it is drawn.
//   rotate: 0, 90, 180 or 270 (degrees, clockwise); flipX, flipY: mirrored as seen on the screen.
//   crop: null or { x, y, w, h } in the turned picture; scale: the size of the result (1 = as cropped).
//   adjust: { brightness, contrast, saturation } from -100 to 100.
//   strokes: [{ color, width, points: [[x, y], ...] }] in pixels of the original, so turning or cropping
//   afterwards keeps them on what they were drawn over.
// Undo keeps copies of these small objects, never pictures.

export const NO_CHANGE = Object.freeze({
  rotate: 0, flipX: false, flipY: false, crop: null, scale: 1,
  adjust: Object.freeze({ brightness: 0, contrast: 0, saturation: 0 }), strokes: Object.freeze([]),
});

export const fresh = () => structuredClone({ ...NO_CHANGE, adjust: { ...NO_CHANGE.adjust }, strokes: [] });

/** Whether `ops` change anything at all. */
export function changed(ops) {
  const { brightness, contrast, saturation } = ops.adjust;
  return ops.rotate !== 0 || ops.flipX || ops.flipY || Boolean(ops.crop) || ops.scale !== 1
    || brightness !== 0 || contrast !== 0 || saturation !== 0 || ops.strokes.length > 0;
}

/** The size of the picture once turned: { w, h }. */
export function turnedSize(src, ops) {
  return ops.rotate % 180 ? { w: src.h, h: src.w } : { w: src.w, h: src.h };
}

/** The part kept, in the turned picture. */
export function cropOf(src, ops) {
  const { w, h } = turnedSize(src, ops);
  return ops.crop || { x: 0, y: 0, w, h };
}

/** The size of the file written: { w, h } in whole pixels, at least 1. */
export function outputSize(src, ops) {
  const crop = cropOf(src, ops);
  return { w: Math.max(1, Math.round(crop.w * ops.scale)), h: Math.max(1, Math.round(crop.h * ops.scale)) };
}

// Affine matrices as canvas takes them: [a, b, c, d, e, f], x' = a x + c y + e, y' = b x + d y + f.
export const multiply = ([a1, b1, c1, d1, e1, f1], [a2, b2, c2, d2, e2, f2]) => [
  a1 * a2 + c1 * b2, b1 * a2 + d1 * b2, a1 * c2 + c1 * d2, b1 * c2 + d1 * d2, a1 * e2 + c1 * f2 + e1, b1 * e2 + d1 * f2 + f1,
];

export function invert([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export const apply = ([a, b, c, d, e, f], [x, y]) => [a * x + c * y + e, b * x + d * y + f];

const COS = { 0: 1, 90: 0, 180: -1, 270: 0 };
const SIN = { 0: 0, 90: 1, 180: 0, 270: -1 };

/** From pixels of the original to pixels of the turned and mirrored picture. */
export function turnMatrix(src, ops) {
  const { w, h } = turnedSize(src, ops);
  const cos = COS[ops.rotate];
  const sin = SIN[ops.rotate];
  let m = [1, 0, 0, 1, w / 2, h / 2];
  m = multiply(m, [ops.flipX ? -1 : 1, 0, 0, ops.flipY ? -1 : 1, 0, 0]);
  m = multiply(m, [cos, sin, -sin, cos, 0, 0]);
  return multiply(m, [1, 0, 0, 1, -src.w / 2, -src.h / 2]);
}

/** From pixels of the original to pixels of the result drawn at `scale` (with `crop`, or without). */
export function drawMatrix(src, ops, scale, { cropped = true } = {}) {
  const crop = cropped ? cropOf(src, ops) : { x: 0, y: 0 };
  return multiply([scale, 0, 0, scale, -crop.x * scale, -crop.y * scale], turnMatrix(src, ops));
}

const mod360 = (value) => ((value % 360) + 360) % 360;

/** Turned a quarter, `dir` 1 clockwise or -1 the other way, as seen on the screen. */
export function rotated(src, ops, dir) {
  const { w, h } = turnedSize(src, ops);
  // Under a single mirror, turning the screen one way turns the original the other way.
  const way = (ops.flipX !== ops.flipY ? -1 : 1) * dir;
  let crop = null;
  if (ops.crop) {
    const { x, y, w: cw, h: ch } = ops.crop;
    crop = dir > 0 ? { x: h - y - ch, y: x, w: ch, h: cw } : { x: y, y: w - x - cw, w: ch, h: cw };
  }
  return { ...ops, rotate: mod360(ops.rotate + 90 * way), crop };
}

/** Mirrored left to right (`axis` 'x') or top to bottom ('y'), as seen on the screen. */
export function flipped(src, ops, axis) {
  const { w, h } = turnedSize(src, ops);
  let crop = ops.crop && { ...ops.crop };
  if (crop && axis === 'x') crop.x = w - crop.x - crop.w;
  if (crop && axis === 'y') crop.y = h - crop.y - crop.h;
  return axis === 'x' ? { ...ops, flipX: !ops.flipX, crop } : { ...ops, flipY: !ops.flipY, crop };
}

/** The CSS filter of the light settings, or 'none'. */
export function filterOf({ brightness, contrast, saturation }) {
  if (!brightness && !contrast && !saturation) return 'none';
  const part = (name, value) => `${name}(${Math.max(0, 1 + value / 100).toFixed(2)})`;
  return [part('brightness', brightness), part('contrast', contrast), part('saturate', saturation)].join(' ');
}

/** A crop rectangle made whole, inside `bounds` ({ w, h }) and at least `min` pixels wide and high. */
export function clampRect({ x, y, w, h }, bounds, min = 8) {
  const width = Math.min(bounds.w, Math.max(min, Math.round(w)));
  const height = Math.min(bounds.h, Math.max(min, Math.round(h)));
  return {
    x: Math.min(bounds.w - width, Math.max(0, Math.round(x))),
    y: Math.min(bounds.h - height, Math.max(0, Math.round(y))),
    w: width,
    h: height,
  };
}

/** The largest rectangle of `ratio` (width / height) centred in `rect`. */
export function fitRatio(rect, ratio) {
  if (!ratio) return rect;
  let { w, h } = rect;
  if (w / h > ratio) w = h * ratio;
  else h = w / ratio;
  return { x: rect.x + (rect.w - w) / 2, y: rect.y + (rect.h - h) / 2, w, h };
}

/** Size of a picture `w` x `h` made to fit `max` pixels on its longest side, never larger. */
export function fitInside({ w, h }, max) {
  const ratio = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * ratio)), h: Math.max(1, Math.round(h * ratio)), ratio };
}
