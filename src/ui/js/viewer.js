// A video or a picture alone over the whole screen, opened with a double-click in the library. Its
// controls show while the pointer moves and hide while a video plays. Arrows at the sides go to the
// file before or after, in the order of the library; the details open at the right.
// It has two sizes: a frame in the middle of the window with the library dimmed around it, where every
// file opens, and the whole screen, kept until the viewer closes. A third way to watch is the small window over every other (picture in
// picture), which the main process opens with pip.html.
import { h, icon, button, slider, setSlider, call, remember, store } from './dom.js';
import * as format from './format.js';
import { clamp } from '/shared/geometry.mjs';
import { infoPanel } from './clipViews.js';
import { closeMenu } from './menu.js';
import { actionOf } from './keys.js';
import { t, decimal } from './i18n.js';
import { colorOf, labelOf } from '/shared/moments.mjs';
import { resumeAt, stripIndex, nextVideo } from '/shared/playback.mjs';

// The controls hide once the pointer rests that long, while a video plays.
const CONTROLS_DELAY = 2500;
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
const SKIP = 5; // Seconds, with the arrows and the buttons.
const LONG_SKIP = 10; // Seconds, with J and L.
const MARK_SHOWN = 2500; // Milliseconds the name of a mark stays up once the video passes it.
// Farther than that between two readings of the time, the video jumped there: it did not pass the marks between.
const MARK_PASS = 1.5;
const NEXT_DELAY = 5; // Seconds shown before the next video plays by itself.

// The stage under them plays, pauses and leaves on clicks: controls keep their clicks to themselves.
const own = { onClick: (event) => event.stopPropagation(), onDblclick: (event) => event.stopPropagation() };

export class Viewer {
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this.clip = null;
    this.order = [];
    this.detailsOpen = Boolean(remember('viewerDetails', false));
    this.mode = 'window';
    this.autoNext = Boolean(remember('viewerAutoNext', true));
    this.shuffled = false;
    this.shownDetails = '';
    this.build();
    window.bridge.onPlayProgress((id, share) => {
      if (this.clip?.id === id && this.waiting) this.showMessage(t('viewer.preparing', { n: Math.round(share * 100) }), true);
    });
    app.subscribe(() => this.refresh());
  }

  build() {
    this.video = h('video', { class: 'viewer-media', preload: 'auto' });
    this.image = h('img', { class: 'viewer-media', alt: '', draggable: 'false' });
    this.video.addEventListener('play', () => {
      this.cancelNext();
      this.showPlaying();
    });
    this.video.addEventListener('pause', () => this.showPlaying());
    this.video.addEventListener('timeupdate', () => this.showTime());
    this.video.addEventListener('durationchange', () => this.showTime());
    this.video.addEventListener('error', () => this.failed());
    this.video.addEventListener('ended', () => this.ended());
    this.image.addEventListener('error', () => this.showMessage(t('viewer.cannotShow')));

    this.messageText = h('span');
    this.cancel = button({ label: t('common.cancel'), class: 'ghost', ...own, onClick: () => this.close() });
    this.message = h('div', { class: 'viewer-message', hidden: true }, this.messageText, this.cancel);

    this.title = h('b', { class: 'viewer-title' });
    this.position = h('span', { class: 'viewer-position' });
    this.heart = button({ icon: 'heart', title: t('lib.favorite'), class: 'ghost', ...own, onClick: () => this.favorite() });
    this.top = h('header', { class: 'viewer-top', ...own },
      h('div', { class: 'viewer-name' }, this.title, this.position),
      this.heart,
      this.editButton = button({ icon: 'scissors', label: t('viewer.editLabel'), title: t('viewer.edit'), class: 'ghost viewer-edit', ...own, onClick: () => this.edit() }),
      button({ icon: 'info', title: t('viewer.details'), class: 'ghost', ...own, onClick: () => this.setDetails(!this.detailsOpen) }),
      button({ icon: 'close', title: t('viewer.close'), class: 'ghost', ...own, onClick: () => this.close() }));

    this.previous = h('button', { class: 'viewer-side previous', title: t('viewer.previous'), ...own, onClick: () => this.step(-1) }, icon('back'));
    this.next = h('button', { class: 'viewer-side next', title: t('viewer.next'), ...own, onClick: () => this.step(1) }, icon('next'));

    const skip = (seconds) => h('button', {
      class: 'btn ghost skip',
      title: seconds < 0 ? t('viewer.back', { n: -seconds }) : t('viewer.forward', { n: seconds }),
      onClick: () => this.skip(seconds),
    }, icon(seconds < 0 ? 'rewind' : 'forward'), h('small', {}, seconds < 0 ? `−${-seconds} s` : `+${seconds} s`));
    this.play = button({ icon: 'play', title: t('viewer.play'), class: 'play', onClick: () => this.toggle() });
    this.time = h('span', { class: 'video-time' });
    this.fill = h('div', { class: 'seek-fill' });
    this.markBar = h('div', { class: 'seek-marks' });
    this.previewImage = h('img', { alt: '', draggable: 'false', onError: (event) => event.target.removeAttribute('src') });
    this.previewTime = h('span');
    this.preview = h('div', { class: 'seek-preview', hidden: true }, this.previewImage, this.previewTime);
    this.seekBar = h('div', {
      class: 'seek',
      onPointerdown: (event) => this.dragSeek(event),
      onPointermove: (event) => this.hoverSeek(event),
      onPointerleave: () => { this.preview.hidden = true; },
    }, this.fill, this.markBar, this.preview);
    this.markText = h('span');
    this.flashIcon = h('span', { class: 'flash-icon' });
    this.markFlash = h('div', { class: 'viewer-mark-flash', hidden: true }, this.flashIcon, this.markText);
    this.upNextTitle = h('b');
    this.upNextCount = h('small');
    this.upNext = h('div', { class: 'viewer-upnext', hidden: true, ...own },
      h('span', { class: 'upnext-label' }, t('viewer.upNext')),
      this.upNextTitle,
      this.upNextCount,
      h('div', { class: 'upnext-actions' },
        button({ icon: 'play', label: t('viewer.playNow'), class: 'primary', onClick: () => this.playNext() }),
        button({ label: t('common.cancel'), class: 'ghost', onClick: () => this.cancelNext() })));
    this.speed = h('button', { class: 'btn ghost speed', title: t('viewer.speed'), onClick: () => this.nextSpeed() });
    this.sound = button({ icon: 'volume', class: 'ghost sound', onClick: () => this.toggleSound() });
    this.volume = slider({
      class: 'volume',
      min: 0, max: 1, step: 0.05,
      value: remember('volume', 1),
      title: t('viewer.volume'),
      onInput: (value) => {
        store('volume', value);
        store('muted', false);
        this.paintSound();
      },
    });
    this.transport = h('div', { class: 'video-transport' },
      button({ icon: 'toStart', title: t('viewer.toStart'), class: 'ghost', onClick: () => this.seek(0) }),
      skip(-SKIP),
      this.play,
      skip(SKIP),
      button({ icon: 'toEnd', title: t('viewer.toEnd'), class: 'ghost', onClick: () => this.seek(this.video.duration || 0) }));
    this.controls = h('div', { class: 'viewer-controls', ...own },
      this.transport, this.time, this.seekBar,
      h('div', { class: 'viewer-sound' }, this.sound, this.volume),
      this.speed,
      h('div', { class: 'viewer-modes' },
        this.autoButton = button({ icon: 'queue', class: 'ghost auto-next', onClick: () => this.setAutoNext(!this.autoNext) }),
        button({ icon: 'flag', title: t('viewer.markHere'), class: 'ghost', onClick: () => this.markHere() }),
        this.modeButton = button({ icon: 'windowed', class: 'ghost', onClick: () => this.toggleFullScreen() }),
        // No "back to the library" button: Escape and the cross at the top already leave (the user's choice).
        this.pipButton = button({ icon: 'pip', title: t('viewer.pip'), class: 'ghost', onClick: () => this.toPip() })));

    this.details = h('aside', { class: 'viewer-details info-panel', ...own });
    this.stage = h('div', {
      class: 'viewer-stage',
      onClick: () => this.toggle(),
      // Two clicks also toggle playing twice, which leaves it as it was, as in video players.
      onDblclick: () => this.toggleFullScreen(),
      onPointermove: () => this.wake(),
      onWheel: (event) => {
        if (this.clip?.kind !== 'video') this.step(event.deltaY > 0 ? 1 : -1);
      },
    }, this.video, this.image, this.message, this.markFlash, this.upNext, this.top, this.previous, this.next, this.controls, this.details);
    this.root.replaceChildren(this.stage);
    this.paintAutoNext();
    // In the frame, a click on the dimmed library around it leaves.
    this.root.addEventListener('click', (event) => {
      if (event.target === this.root) this.close();
    });
  }

  /** The frame inside the window, or the whole screen; the button offers the other one. */
  applyMode() {
    const full = this.mode === 'full';
    this.root.classList.toggle('windowed', !full);
    window.bridge.fullScreen(full);
    this.modeButton.replaceChildren(icon(full ? 'windowed' : 'cornersOut'));
    const tip = full ? t('viewer.smaller') : t('viewer.fullScreen');
    this.modeButton.dataset.tip = tip;
    this.modeButton.setAttribute('aria-label', tip);
  }

  /**
   * Opens `clip` over the library, in the frame. `order` is the list it is in: a random queue when
   * `shuffled`. `start` is a time to play from, when the file comes back from the small window.
   */
  open(clip, order = [clip.id], start = 0, { shuffled = false } = {}) {
    this.order = order.includes(clip.id) ? order : [clip.id, ...order];
    this.shuffled = shuffled;
    this.mode = 'window';
    this.root.hidden = false;
    document.body.classList.add('viewing');
    closeMenu();
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    this.applyMode();
    this.show(clip, start);
  }

  get on() {
    return Boolean(this.clip);
  }

  show(clip, start = 0) {
    this.cancelNext();
    this.clip = clip;
    // A video stopped halfway takes up again there, unless a time was given.
    const resumed = !start && clip.kind === 'video' && clip.resume > 0 ? clip.resume : 0;
    this.start = start || resumed;
    this.waiting = false;
    this.shownDetails = '';
    this.shownMarks = '';
    this.lastTime = 0;
    this.markFlash.hidden = true;
    this.message.hidden = true;
    const video = clip.kind === 'video';
    this.stage.classList.toggle('is-video', video);
    this.stage.classList.toggle('is-image', !video);
    this.paintSound();
    this.speedTo(1);
    if (video) {
      this.image.removeAttribute('src');
      this.image.hidden = true;
      this.video.hidden = false;
      if (clip.play && clip.play !== 'direct') this.prepare(false);
      else this.load(`/media/${clip.id}?${clip.key}`);
    } else {
      this.stopVideo();
      this.video.hidden = true;
      this.image.hidden = false;
      this.image.src = `/media/${clip.id}?${clip.key}`;
    }
    // Opened, it is no longer new.
    if (clip.isNew) call('update', [clip.id], { seen: true });
    this.paint();
    this.wake();
    if (resumed) this.flash({ symbol: 'history', label: t('viewer.resumed', { time: format.duration(resumed) }) });
  }

  /**
   * Keeps where the video is, for the next opening: the viewer takes it up there. Near its start
   * or its end, it starts from the beginning next time.
   */
  keepPosition() {
    const { clip } = this;
    if (clip?.kind !== 'video' || this.waiting || !this.video.getAttribute('src') || !(this.video.duration > 0)) return;
    const resume = this.video.ended ? null : resumeAt(this.video.currentTime, this.video.duration);
    if (Math.abs((resume || 0) - (clip.resume || 0)) < 1) return;
    window.bridge.update([clip.id], { resume });
  }

  load(src) {
    this.direct = src.startsWith('/media/');
    this.video.src = src;
    // A time set before the file is read is lost: it waits for the length to be known.
    const start = this.start;
    this.start = 0;
    if (start) this.video.addEventListener('loadedmetadata', () => { this.video.currentTime = start; }, { once: true });
    this.video.play().catch(() => {}); // Paused again at once when another file is shown.
  }

  /** A copy the player can read, made once and then kept a few days. */
  async prepare(force) {
    const { clip } = this;
    this.stopVideo();
    this.waiting = true;
    this.showMessage(t('viewer.preparing', { n: 0 }), true);
    const { ok } = await call('playable', clip.id, force);
    if (this.clip !== clip) return;
    this.waiting = false;
    if (!ok) {
      this.showMessage(t('viewer.cannotPlay'));
      return;
    }
    this.message.hidden = true;
    this.load(`/play/${clip.id}?${clip.key}${force ? '-full' : ''}`);
  }

  /** The player refused the file: once with the file itself, a copy is made; then it gives up. */
  failed() {
    if (!this.clip || this.clip.kind !== 'video' || !this.video.getAttribute('src')) return;
    if (this.direct) this.prepare(true);
    else this.showMessage(t('viewer.cannotPlay'));
  }

  showMessage(text, cancellable = false) {
    this.messageText.textContent = text;
    this.cancel.hidden = !cancellable;
    this.message.hidden = false;
  }

  stopVideo() {
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
  }

  close() {
    if (!this.clip) return;
    this.keepPosition();
    this.cancelNext();
    if (this.waiting) call('cancelPlayable', this.clip.id);
    this.stopVideo();
    this.image.removeAttribute('src');
    this.lastId = this.clip.id;
    this.clip = null;
    this.markFlash.hidden = true;
    clearTimeout(this.markTimer);
    this.root.hidden = true;
    document.body.classList.remove('viewing');
    clearTimeout(this.sleepTimer);
    this.root.classList.remove('windowed');
    window.bridge.fullScreen(false);
    this.app.closeViewer();
  }

  toggleFullScreen() {
    this.mode = this.mode === 'full' ? 'window' : 'full';
    this.applyMode();
    this.wake();
  }

  /**
   * The file goes on in the small window over the other programs, where it was; the viewer closes.
   * A video still being made ready has nothing to hand over yet.
   */
  toPip() {
    const { clip } = this;
    if (!clip || this.waiting) return;
    const video = clip.kind === 'video';
    const src = video ? this.video.getAttribute('src') : `/media/${clip.id}?${clip.key}`;
    if (!src) return;
    call('openPip', {
      id: clip.id,
      kind: clip.kind,
      src,
      title: format.title(clip),
      time: video ? this.video.currentTime || 0 : 0,
      paused: video && this.video.paused,
      width: video ? this.video.videoWidth : this.image.naturalWidth,
      height: video ? this.video.videoHeight : this.image.naturalHeight,
    });
    this.close();
  }

  /** The clip may have changed in the library: a new name, a favourite, a move. */
  refresh() {
    if (!this.clip) return;
    const fresh = this.app.clip(this.clip.id);
    if (!fresh) return;
    this.clip = fresh;
    this.paint();
  }

  paint() {
    const { clip } = this;
    this.title.textContent = format.title(clip);
    const at = this.order.indexOf(clip.id);
    const count = this.order.length > 1 ? `${at + 1} / ${this.order.length}` : '';
    // A random queue says so next to its place in it.
    this.position.replaceChildren(...[this.shuffled && icon('shuffle'), count].filter(Boolean));
    this.position.classList.toggle('shuffled', this.shuffled);
    this.position.dataset.tip = this.shuffled ? t('viewer.shuffled') : '';
    this.previous.hidden = at <= 0;
    this.next.hidden = at < 0 || at >= this.order.length - 1;
    this.heart.replaceChildren(icon(clip.favorite ? 'heartOn' : 'heart'));
    this.heart.classList.toggle('loved', clip.favorite);
    this.editButton.hidden = clip.busy || (clip.kind === 'video' ? clip.broken : clip.kind !== 'image' || !clip.key);
    const picture = clip.kind === 'image';
    this.editButton.replaceChildren(icon(picture ? 'magicWand' : 'scissors'), picture ? t('picture.editLabel') : t('viewer.editLabel'));
    this.editButton.dataset.tip = picture ? t('picture.edit') : t('viewer.edit');
    this.paintMarks();
    this.stage.classList.toggle('details-open', this.detailsOpen);
    if (this.detailsOpen) {
      const shown = JSON.stringify(clip);
      if (shown !== this.shownDetails) {
        this.shownDetails = shown;
        this.details.replaceChildren(...infoPanel(this.app, [clip]).filter(Boolean));
      }
    }
  }

  setDetails(open) {
    this.detailsOpen = open;
    store('viewerDetails', open);
    this.shownDetails = '';
    this.paint();
    this.wake();
  }

  favorite() {
    if (this.clip) this.app.actions.favorite([this.clip]);
  }

  /** The video goes into the editor, which takes the place of the library; the viewer closes. */
  edit() {
    // A picture opens in the picture editor, over the library, once the viewer is closed.
    if (this.clip?.kind === 'image' && this.clip.key) {
      const clip = this.clip;
      this.close();
      this.app.editPicture(clip);
      return;
    }
    if (this.clip?.kind !== 'video') return;
    this.app.editClip(this.clip.id, this.order);
  }

  step(direction) {
    this.goTo(this.order[this.order.indexOf(this.clip.id) + direction]);
  }

  goTo(id) {
    const next = id && this.app.clip(id);
    if (!next) return;
    this.keepPosition();
    if (this.waiting) call('cancelPlayable', this.clip.id);
    this.show(next);
  }

  /** The next video of the list, or of the random queue, that the viewer can play. */
  nextId() {
    return nextVideo(this.order, this.order.indexOf(this.clip?.id), (id) => {
      const clip = this.app.clip(id);
      return Boolean(clip && clip.kind === 'video' && clip.key && !clip.busy && !clip.broken);
    });
  }

  /** At the end of a video, the next one plays after a few seconds, unless that was turned off. */
  ended() {
    this.keepPosition();
    this.wake();
    const id = this.autoNext && this.nextId();
    if (!id) return;
    let left = NEXT_DELAY;
    this.upNextTitle.textContent = format.title(this.app.clip(id));
    this.upNextCount.textContent = t('viewer.upNextIn', { n: left });
    this.upNext.hidden = false;
    this.nextTimer = setInterval(() => {
      left -= 1;
      if (left > 0) this.upNextCount.textContent = t('viewer.upNextIn', { n: left });
      else this.playNext();
    }, 1000);
  }

  playNext() {
    const id = this.nextId();
    this.cancelNext();
    if (id) this.goTo(id);
  }

  cancelNext() {
    clearInterval(this.nextTimer);
    this.nextTimer = 0;
    this.upNext.hidden = true;
  }

  setAutoNext(on) {
    this.autoNext = on;
    store('viewerAutoNext', on);
    if (!on) this.cancelNext();
    this.paintAutoNext();
    this.wake();
  }

  paintAutoNext() {
    const tip = this.autoNext ? t('viewer.autoNextOn') : t('viewer.autoNextOff');
    this.autoButton.classList.toggle('on', this.autoNext);
    this.autoButton.dataset.tip = tip;
    this.autoButton.setAttribute('aria-label', tip);
    this.autoButton.setAttribute('aria-pressed', String(this.autoNext));
  }

  /** Over the bar, a picture of the video at the time under the pointer, from the editor's film strip. */
  hoverSeek(event) {
    const { clip } = this;
    const length = this.length();
    if (clip?.kind !== 'video' || !length || event.target.closest('.seek-mark')) {
      this.preview.hidden = true;
      return;
    }
    const { left, width } = this.seekBar.getBoundingClientRect();
    const x = clamp(event.clientX - left, 0, width);
    const time = (x / width) * length;
    const src = `/strip/${clip.id}/${stripIndex(time, length)}?${clip.key}`;
    if (this.previewImage.getAttribute('src') !== src) this.previewImage.src = src;
    this.previewTime.textContent = format.duration(time);
    // The picture stays inside the bar at both ends.
    const half = (this.preview.offsetWidth || 160) / 2;
    this.preview.style.left = `${clamp(x, half, Math.max(half, width - half))}px`;
    this.preview.hidden = false;
  }

  toggle() {
    if (this.clip?.kind !== 'video' || this.waiting || !this.video.getAttribute('src')) return;
    if (this.video.paused || this.video.ended) this.video.play().catch(() => {});
    else this.video.pause();
  }

  seek(time) {
    const length = this.video.duration || 0;
    if (!length) return;
    this.video.currentTime = clamp(time, 0, length);
    this.showTime();
  }

  skip(seconds) {
    this.seek(this.video.currentTime + seconds);
    this.wake();
  }

  showTime() {
    const time = this.video.currentTime || 0;
    const length = Number.isFinite(this.video.duration) ? this.video.duration : this.clip?.duration || 0;
    this.time.textContent = `${format.duration(time)} / ${format.duration(length)}`;
    this.fill.style.width = `${length ? clamp(time / length, 0, 1) * 100 : 0}%`;
    this.paintMarks();
    this.passMarks(time);
  }

  /** The length of the video, as the player knows it or else as the library does. */
  length() {
    return Number.isFinite(this.video.duration) && this.video.duration > 0 ? this.video.duration : this.clip?.duration || 0;
  }

  /** The marks placed in the editor, in time order, numbered as the editor numbers them. */
  marks() {
    if (this.clip?.kind !== 'video') return [];
    return [...(this.clip.moments || [])]
      .sort((a, b) => a.time - b.time)
      .map((moment, i) => ({ moment, time: moment.time, label: labelOf({ moment, number: i + 1 }, t) || t('viewer.mark', { n: i + 1 }) }));
  }

  /** The marks on the bar under the video; a click on one goes there. */
  paintMarks() {
    const length = this.length();
    const marks = length ? this.marks().filter(({ time }) => time <= length) : [];
    const shown = JSON.stringify([length, marks.map(({ moment, label }) => [moment.time, label, moment.color])]);
    if (shown === this.shownMarks) return;
    this.shownMarks = shown;
    this.markBar.replaceChildren(...marks.map(({ moment, time, label }) => h('span', {
      class: 'seek-mark',
      'data-time': String(time),
      style: { left: `${(time / length) * 100}%`, '--tint': `var(--${colorOf(moment)})` },
      title: `${label} · ${format.duration(time)}\n${t('viewer.markKeys')}`,
    })));
  }

  /** While the video plays over a mark, its name shows for a moment over the picture. */
  passMarks(time) {
    const last = this.lastTime ?? 0;
    this.lastTime = time;
    if (this.video.paused || time <= last || time - last > MARK_PASS) return;
    const passed = this.marks().filter((mark) => mark.time > last && mark.time <= time).pop();
    if (passed) this.flashMark(passed);
  }

  flashMark({ moment, label }) {
    this.flash({ symbol: 'flag', label, tint: `var(--${colorOf(moment)})` });
  }

  /** A short word over the picture, at the top left: a mark passed, or the time a video took up again at. */
  flash({ symbol, label, tint = 'var(--accent)' }) {
    this.flashIcon.replaceChildren(icon(symbol));
    this.markText.textContent = label;
    this.markFlash.style.setProperty('--tint', tint);
    this.markFlash.hidden = false;
    clearTimeout(this.markTimer);
    this.markTimer = setTimeout(() => { this.markFlash.hidden = true; }, MARK_SHOWN);
  }

  /** A mark where the video is, as B does in the editor; it shows on the bar at once. */
  async markHere() {
    const { clip } = this;
    if (clip?.kind !== 'video' || this.waiting || !this.video.getAttribute('src')) return;
    const time = this.video.currentTime || 0;
    // Its number among the marks once it is placed; its colour comes with the next state.
    const number = this.marks().filter((mark) => mark.time < time).length + 1;
    const { ok } = await call('moments', clip.id, { add: { time } });
    if (!ok || this.clip?.id !== clip.id) return;
    this.flashMark({ moment: { kind: 'mark' }, label: t('viewer.markAdded', { n: number }) });
  }

  /** Goes to the mark before or after the time reached. Just after a mark, back goes to the one before it. */
  jumpMark(direction) {
    const time = this.video.currentTime || 0;
    const marks = this.marks();
    const mark = direction > 0
      ? marks.find((m) => m.time > time + 0.05)
      : marks.filter((m) => m.time < time - 0.75).pop();
    if (!mark) return;
    this.seek(mark.time);
    this.lastTime = mark.time;
    this.flashMark(mark);
  }

  showPlaying() {
    const playing = !this.video.paused && !this.video.ended;
    this.play.replaceChildren(icon(playing ? 'pause' : 'play'));
    this.play.dataset.tip = playing ? t('viewer.pause') : t('viewer.play');
    this.wake();
  }

  dragSeek(event) {
    if (event.button !== 0) return;
    const mark = event.target.closest('.seek-mark');
    if (mark) {
      this.seek(Number(mark.dataset.time));
      this.lastTime = this.video.currentTime;
      return;
    }
    const bar = event.currentTarget;
    const go = (at) => {
      const { left, width } = bar.getBoundingClientRect();
      this.seek(clamp((at.clientX - left) / width, 0, 1) * (this.video.duration || 0));
    };
    bar.setPointerCapture(event.pointerId);
    go(event);
    const end = () => {
      bar.removeEventListener('pointermove', go);
      bar.removeEventListener('lostpointercapture', end);
    };
    bar.addEventListener('pointermove', go);
    bar.addEventListener('lostpointercapture', end);
  }

  speedTo(rate) {
    this.video.playbackRate = rate;
    this.speed.textContent = `${decimal(rate, Number.isInteger(rate * 2) ? (Number.isInteger(rate) ? 0 : 1) : 2)}×`;
  }

  nextSpeed(direction = 1) {
    const at = SPEEDS.indexOf(this.video.playbackRate);
    const next = SPEEDS[clamp((at < 0 ? SPEEDS.indexOf(1) : at) + direction, 0, SPEEDS.length - 1)];
    // Past the fastest, a click goes back to the slowest.
    this.speedTo(direction > 0 && at === SPEEDS.length - 1 ? SPEEDS[0] : next);
  }

  /** The volume and the mute stay from one file to the next, and from one start to the next. */
  paintSound() {
    const volume = remember('volume', 1);
    const muted = Boolean(remember('muted', false));
    this.video.volume = volume;
    this.video.muted = muted;
    setSlider(this.volume, muted ? 0 : volume);
    const silent = muted || volume === 0;
    const tip = `${silent ? t('viewer.unmute') : t('viewer.mute')} (M)`;
    this.sound.replaceChildren(icon(silent ? 'muted' : 'volume'));
    this.sound.dataset.tip = tip;
    this.sound.setAttribute('aria-label', tip);
  }

  toggleSound() {
    const silent = remember('muted', false) || remember('volume', 1) === 0;
    if (silent && remember('volume', 1) === 0) store('volume', 1);
    store('muted', !silent);
    this.paintSound();
  }

  changeVolume(change) {
    store('volume', Math.round(clamp(remember('volume', 1) + change, 0, 1) * 100) / 100);
    store('muted', false);
    this.paintSound();
  }

  /** Shows the controls, and hides them later if a video plays and the pointer is not on them. */
  wake() {
    if (!this.clip) return;
    this.stage.classList.add('awake');
    clearTimeout(this.sleepTimer);
    this.sleepTimer = setTimeout(() => {
      const held = [this.controls, this.top, this.details, this.previous, this.next].some((el) => el.matches(':hover'));
      const playing = this.clip?.kind === 'video' && !this.video.paused && !this.video.ended;
      if (playing && !held) this.stage.classList.remove('awake');
      else if (this.clip?.kind === 'video') this.wake();
      else if (!held) this.stage.classList.remove('awake');
    }, CONTROLS_DELAY);
  }

  key(event) {
    const key = event.key.toLowerCase();
    const video = this.clip.kind === 'video';
    this.wake();
    const actions = {
      escape: () => this.close(),
      f11: () => this.toggleFullScreen(),
      p: () => this.toPip(),
      ' ': () => this.toggle(),
      k: () => this.toggle(),
      arrowleft: () => (video && !event.shiftKey ? this.skip(-SKIP) : this.step(-1)),
      arrowright: () => (video && !event.shiftKey ? this.skip(SKIP) : this.step(1)),
      j: () => video && this.skip(-LONG_SKIP),
      l: () => video && this.skip(LONG_SKIP),
      pageup: () => this.step(-1),
      pagedown: () => this.step(1),
      home: () => (video ? this.seek(0) : this.step(-this.order.indexOf(this.clip.id))),
      end: () => (video ? this.seek(this.video.duration || 0) : this.step(this.order.length - 1 - this.order.indexOf(this.clip.id))),
      arrowup: () => video && this.changeVolume(0.05),
      arrowdown: () => video && this.changeVolume(-0.05),
      m: () => video && this.toggleSound(),
      '<': () => video && this.nextSpeed(-1),
      '>': () => video && this.nextSpeed(1),
    };
    if (event.ctrlKey && !event.altKey && video && (key === 'arrowleft' || key === 'arrowright')) {
      event.preventDefault();
      this.jumpMark(key === 'arrowright' ? 1 : -1);
      return;
    }
    if (event.ctrlKey && key === 'i') {
      event.preventDefault();
      this.setDetails(!this.detailsOpen);
      return;
    }
    if (actionOf(event, 'viewer') === 'favorite') {
      event.preventDefault();
      this.favorite();
      return;
    }
    if (actionOf(event, 'viewer') === 'mark') {
      event.preventDefault();
      this.markHere();
      return;
    }
    if (actionOf(event, 'viewer') === 'edit') {
      event.preventDefault();
      this.edit();
      return;
    }
    if (event.ctrlKey || event.altKey || !Object.hasOwn(actions, key)) return;
    event.preventDefault();
    actions[key]();
  }
}
