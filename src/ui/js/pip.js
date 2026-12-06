// The small window over every other program (picture in picture). The viewer hands it a file and
// the time it was at; it plays on here while the user does something else. A double-click, or the
// button at the top, gives the file back to the app at the time reached.
import { h, icon, button, call, remember, store } from './dom.js';
import { applyTheme } from './themes.js';
import { installTooltips } from './tooltip.js';
import * as format from './format.js';
import { clamp } from '/shared/geometry.mjs';
import { t } from './i18n.js';

// The controls hide once the pointer rests that long, while a video plays.
const CONTROLS_DELAY = 2000;
const SKIP = 5;

const params = new URLSearchParams(location.search);
applyTheme(params.get('theme'), params.get('accent'));
installTooltips();

const id = params.get('id');
const isVideo = params.get('kind') !== 'image';
const src = params.get('src') || '';
const title = params.get('title') || 'MediaDeck';
document.title = title;

const root = document.querySelector('#pip');
const video = h('video', { class: 'pip-media', preload: 'auto' });
const image = h('img', { class: 'pip-media', alt: '', draggable: 'false' });
const play = button({ icon: 'play', title: t('viewer.play'), class: 'ghost', onClick: () => toggle() });
const fill = h('div', { class: 'seek-fill' });
const seekBar = h('div', { class: 'seek', onPointerdown: (event) => dragSeek(event) }, fill);
const time = h('span', { class: 'pip-time' });
const sound = button({ icon: 'volume', class: 'ghost', onClick: () => toggleSound() });

// Controls keep their clicks: a click on the picture plays or pauses, two give the file back.
const own = { onClick: (event) => event.stopPropagation(), onDblclick: (event) => event.stopPropagation() };
const top = h('header', { class: 'pip-top drag-region', ...own },
  h('b', { class: 'pip-title' }, title),
  button({ icon: 'windowed', title: t('pip.back'), class: 'ghost', onClick: () => back() }),
  button({ icon: 'close', title: t('pip.close'), class: 'ghost', onClick: () => close() }));
const controls = h('div', { class: 'pip-controls', ...own }, play, seekBar, time, sound);
const stage = h('div', {
  class: `pip-stage ${isVideo ? 'is-video' : 'is-image'}`,
  onClick: () => toggle(),
  onDblclick: () => back(),
  onPointermove: () => wake(),
  onPointerleave: () => sleep(),
}, isVideo ? video : image, top, isVideo && controls);
root.replaceChildren(stage);

// Only the app's own addresses of a file, as the main process checked.
if (/^\/(media|play)\//.test(src)) {
  if (isVideo) {
    video.addEventListener('play', paintPlaying);
    video.addEventListener('pause', paintPlaying);
    video.addEventListener('ended', paintPlaying);
    video.addEventListener('timeupdate', paintTime);
    video.addEventListener('durationchange', paintTime);
    video.src = src;
    // A time set before the file is read is lost: it waits for the length to be known.
    const start = Number(params.get('time')) || 0;
    if (start) video.addEventListener('loadedmetadata', () => { video.currentTime = start; }, { once: true });
    paintSound();
    if (!params.get('paused')) video.play().catch(() => {});
  } else {
    image.src = src;
  }
}
wake();

function toggle() {
  if (!isVideo) return;
  if (video.paused || video.ended) video.play().catch(() => {});
  else video.pause();
}

function seek(at) {
  const length = video.duration || 0;
  if (!length) return;
  video.currentTime = clamp(at, 0, length);
  paintTime();
}

function dragSeek(event) {
  if (event.button !== 0) return;
  const go = (at) => {
    const { left, width } = seekBar.getBoundingClientRect();
    seek(clamp((at.clientX - left) / width, 0, 1) * (video.duration || 0));
  };
  seekBar.setPointerCapture(event.pointerId);
  go(event);
  const end = () => {
    seekBar.removeEventListener('pointermove', go);
    seekBar.removeEventListener('lostpointercapture', end);
  };
  seekBar.addEventListener('pointermove', go);
  seekBar.addEventListener('lostpointercapture', end);
}

function paintPlaying() {
  const playing = !video.paused && !video.ended;
  play.replaceChildren(icon(playing ? 'pause' : 'play'));
  play.dataset.tip = playing ? t('viewer.pause') : t('viewer.play');
  wake();
}

function paintTime() {
  const length = Number.isFinite(video.duration) ? video.duration : 0;
  time.textContent = `${format.duration(video.currentTime || 0)} / ${format.duration(length)}`;
  fill.style.width = `${length ? clamp(video.currentTime / length, 0, 1) * 100 : 0}%`;
}

/** The same volume and mute as the viewer of the app, which shares this page's storage. */
function paintSound() {
  const muted = Boolean(remember('muted', false));
  const volume = remember('volume', 1);
  video.volume = volume;
  video.muted = muted;
  const silent = muted || volume === 0;
  sound.replaceChildren(icon(silent ? 'muted' : 'volume'));
  sound.dataset.tip = `${silent ? t('viewer.unmute') : t('viewer.mute')} (M)`;
}

function toggleSound() {
  const silent = remember('muted', false) || remember('volume', 1) === 0;
  if (silent && remember('volume', 1) === 0) store('volume', 1);
  store('muted', !silent);
  paintSound();
}

/** The file goes back into the app, at the time reached, and this window closes. */
function back() {
  call('pipBack', { id, time: isVideo ? video.currentTime || 0 : 0 });
}

function close() {
  call('pipClose');
}

function wake() {
  stage.classList.add('awake');
  clearTimeout(wake.timer);
  wake.timer = setTimeout(() => {
    const held = [top, controls].some((el) => el.matches(':hover'));
    if (isVideo && !video.paused && !held) stage.classList.remove('awake');
  }, CONTROLS_DELAY);
}

/** The pointer left the window: the picture alone, unless the video is paused. */
function sleep() {
  if (!isVideo || !video.paused) stage.classList.remove('awake');
}

addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  const actions = {
    escape: close,
    enter: back,
    ' ': toggle,
    k: toggle,
    m: () => isVideo && toggleSound(),
    arrowleft: () => isVideo && seek(video.currentTime - SKIP),
    arrowright: () => isVideo && seek(video.currentTime + SKIP),
  };
  if (event.ctrlKey || event.altKey || !Object.hasOwn(actions, key)) return;
  event.preventDefault();
  wake();
  actions[key]();
});
