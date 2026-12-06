// The main window opens again where it was closed, with its size and whether it was maximized.

/**
 * What to keep of a window: its size and place when not maximized, and whether it was. A window
 * closed while the video covers the screen is not maximized: what it was before counts.
 */
function windowState(win, { maximizedBefore = false } = {}) {
  const { x, y, width, height } = win.getNormalBounds();
  const maximized = win.isFullScreen() ? maximizedBefore : win.isMaximized();
  return { x, y, width, height, maximized };
}

/**
 * Where to open a window kept as `saved`, given the work areas of the screens, the primary first.
 * It lands whole on the screen it overlapped most, or on the primary when its screen is gone, and
 * never smaller than `min`. Null without a usable saved place: the default size is used.
 */
function placeWindow(saved, areas, min = { width: 0, height: 0 }) {
  if (!saved || ![saved.x, saved.y, saved.width, saved.height].every(Number.isFinite) || !areas.length) return null;
  const overlap = (area) => Math.max(0, Math.min(area.x + area.width, saved.x + saved.width) - Math.max(area.x, saved.x))
    * Math.max(0, Math.min(area.y + area.height, saved.y + saved.height) - Math.max(area.y, saved.y));
  const area = areas.reduce((best, candidate) => (overlap(candidate) > overlap(best) ? candidate : best), areas[0]);
  const width = Math.round(Math.min(Math.max(saved.width, min.width), area.width));
  const height = Math.round(Math.min(Math.max(saved.height, min.height), area.height));
  const x = Math.round(Math.min(Math.max(saved.x, area.x), area.x + area.width - width));
  const y = Math.round(Math.min(Math.max(saved.y, area.y), area.y + area.height - height));
  return { x, y, width, height };
}

// The small window over the other programs (picture in picture): its width is kept, its height
// follows the file, and it starts in the bottom right corner of the screen of the app.
const PIP_WIDTH = 480;
const PIP_MIN_WIDTH = 220;
const PIP_MARGIN = 16;

/**
 * Where to open the small window for a file of `ratio` (width / height). `saved` is { x, y, width }
 * from the last time, or nothing; `home` is the work area of the app's screen, used without one.
 */
function pipBounds(saved, areas, home, ratio) {
  const shape = Number.isFinite(ratio) && ratio > 0 ? Math.min(Math.max(ratio, 0.4), 3) : 16 / 9;
  // Tall files would make a tall window: the width shrinks so that it stays as high as a wide one.
  const wanted = Number.isFinite(saved?.width) ? saved.width : PIP_WIDTH;
  const width = Math.round(Math.max(PIP_MIN_WIDTH, shape < 1 ? wanted * shape : wanted));
  const height = Math.round(width / shape);
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const kept = placeWindow({ x: saved.x, y: saved.y, width, height }, areas);
    if (kept) return kept;
  }
  return {
    x: Math.round(home.x + home.width - width - PIP_MARGIN),
    y: Math.round(home.y + home.height - height - PIP_MARGIN),
    width,
    height,
  };
}

module.exports = { windowState, placeWindow, pipBounds, PIP_MIN_WIDTH };
