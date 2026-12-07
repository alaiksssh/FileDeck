// The viewer of the page, as that of the app: a picture or a video with the controls of the app (play,
// 5 s back and forward, the time, a seek bar with the marks placed in the editor and a picture of the
// film strip over it, the volume, the speed, full screen), taken up where it was left, and the next
// video counted down at the end. A text file shows its text; any other file its icon, to download it
// or open it on the PC. On a phone it fills the screen; on a wide screen it opens in a frame over the
// files (phone.css), and full screen on request.
import { t, h, icon, button, act, api, pushLayer, closeLast, shown, duration, desk, bytes, toast } from './kit.js';
import { resumeAt, stripIndex, nextVideo } from '../../shared/playback.mjs';
import { colorOf, labelOf } from '../../shared/moments.mjs';
import { fileType } from '../../shared/fileTypes.mjs';

const SWIPE = 60; // Pixels across before a swipe changes the file.
const CLOSE_SWIPE = 110; // Pixels down before a swipe closes the viewer.
const CONTROLS_DELAY = 2500; // Milliseconds without a move before the bars hide over a playing video.
const SKIP = 5; // Seconds, with the arrows and the buttons.
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const NEXT_DELAY = 5; // Seconds shown before the next video plays by itself.
const RESUME_EVERY = 10e3; // Milliseconds between two saves of the place reached in a video.
const TEXT_LIMIT = 400e3; // Bytes of a text file shown; past that, the start only.
// Sound files play in the video element, over the icon of the file: their type is served as such.
const SOUND = new Set(['m4a', 'mp3', 'ogg', 'opus', 'wav', 'flac', 'aac']);
// Files served as text (protocol.js TEXT_FILES), shown as such.
const TEXT = new Set(['txt', 'md', 'log', 'nfo', 'srt', 'ass', 'vtt', 'sub', 'csv', 'json', 'xml', 'yml', 'yaml', 'toml', 'ini', 'cfg']);

const mediaOf = (clip) => `media/${clip.id}?${clip.key}`;

export class Viewer {
  constructor(app, organizer) {
    this.app = app;
    this.organizer = organizer;
    this.clip = null;
    this.order = [];
    this.direct = false;
    this.waiting = false;
    this.closeLayer = null;
    this.mode = 'image';

    this.image = h('img', { class: 'viewer-media viewer-image', alt: '', onError: () => this.clip?.kind === 'image' && this.showMessage(t('viewer.cannotShow')) });
    this.video = h('video', { class: 'viewer-media viewer-video', playsinline: true, preload: 'metadata', onError: () => this.failed() });
    this.text = h('pre', { class: 'viewer-text', hidden: true });
    this.fileIcon = h('div', { class: 'file-big' });
    this.fileName = h('h3', {});
    this.fileInfo = h('p', {});
    this.download = h('a', { class: 'btn primary', download: '' }, icon('download'), h('span', {}, t('phone.downloadHere')));
    this.file = h('div', { class: 'viewer-file', hidden: true },
      this.fileIcon, this.fileName, this.fileInfo,
      h('div', { class: 'file-actions' },
        this.download,
        button({ icon: 'openWith', label: t('phone.openOnPc'), class: 'ghost', onClick: () => this.organizer.openOnPc(this.clip) })));
    this.messageText = h('p', {});
    this.cancel = button({ label: t('common.cancel'), onClick: () => this.stopWaiting() });
    this.message = h('div', { class: 'viewer-message', hidden: true }, this.messageText, this.cancel);

    this.upNextTitle = h('b', {});
    this.upNextCount = h('small', {});
    this.upNext = h('div', { class: 'viewer-upnext', hidden: true },
      h('small', {}, t('viewer.upNext')), this.upNextTitle, this.upNextCount,
      h('div', {},
        button({ label: t('viewer.playNow'), class: 'primary small', onClick: () => this.playNext() }),
        button({ label: t('common.cancel'), class: 'ghost small', onClick: () => this.cancelNext() })));

    this.title = h('h2', {});
    this.counter = h('small', {});
    this.badges = h('div', { class: 'viewer-badges' });
    this.favorite = button({ icon: 'heart', title: t('lib.favorite'), class: 'ghost', onClick: () => this.organizer.favorite([this.clip.id]) });
    this.top = h('header', { class: 'viewer-top' },
      h('div', { class: 'viewer-name' }, this.title, this.counter, this.badges),
      h('div', { class: 'viewer-actions' },
        this.favorite,
        button({ icon: 'category', title: t('info.category'), class: 'ghost', onClick: () => this.organizer.category([this.clip.id]) }),
        button({ icon: 'tag', title: t('lib.tags'), class: 'ghost', onClick: () => this.organizer.tags([this.clip.id]) }),
        button({ icon: 'folder', title: t('folders.moveTo'), class: 'ghost', onClick: () => this.organizer.move([this.clip.id]) }),
        button({ icon: 'more', title: t('phone.more'), class: 'ghost', onClick: () => this.organizer.more([this.clip.id], { onGone: () => this.gone() }) }),
        button({ icon: 'close', title: t('viewer.close'), class: 'ghost', onClick: () => this.closeLayer?.() })));
    this.previous = h('button', { type: 'button', class: 'viewer-side previous', title: t('viewer.previous'), 'aria-label': t('viewer.previous'), onClick: () => this.step(-1) }, icon('back'));
    this.next = h('button', { type: 'button', class: 'viewer-side next', title: t('viewer.next'), 'aria-label': t('viewer.next'), onClick: () => this.step(1) }, icon('next'));

    // The controls of the app.
    this.play = h('button', { type: 'button', class: 'play', title: t('viewer.play'), 'aria-label': t('viewer.play'), onClick: () => this.toggle() }, icon('play'));
    const skip = (seconds, name, label) => h('button', { type: 'button', class: 'btn ghost skip', title: label, 'aria-label': label, onClick: () => this.skip(seconds) },
      icon(name), h('span', {}, `${seconds > 0 ? '+' : '−'}${Math.abs(seconds)}`));
    this.time = h('span', { class: 'video-time' });
    this.fill = h('span', { class: 'seek-fill' });
    this.knob = h('span', { class: 'seek-knob' });
    this.marksBar = h('span', {});
    this.previewImage = h('img', { alt: '' });
    this.previewTime = h('span', {});
    this.preview = h('div', { class: 'seek-preview', hidden: true }, this.previewImage, this.previewTime);
    this.seek = h('div', { class: 'seek', role: 'slider', 'aria-label': t('viewer.seek'), tabindex: -1 }, this.fill, this.marksBar, this.knob, this.preview);
    this.mute = button({ icon: 'volume', title: t('viewer.mute'), class: 'ghost', onClick: () => this.setMuted(!this.video.muted) });
    this.volume = h('input', {
      class: 'volume', type: 'range', min: '0', max: '1', step: '0.05', 'aria-label': t('viewer.volume'),
      onInput: (event) => {
        this.video.volume = Number(event.target.value);
        this.setMuted(this.video.volume === 0);
        store('volume', this.video.volume);
      },
    });
    this.speed = button({ label: '1×', title: t('viewer.speed'), class: 'ghost speed', onClick: () => this.nextSpeed() });
    this.fullButton = button({ icon: 'cornersOut', title: t('viewer.fullScreen'), class: 'ghost', onClick: () => this.toggleFull() });
    this.controls = h('div', { class: 'viewer-controls' },
      this.seek,
      h('div', { class: 'video-transport' },
        skip(-SKIP, 'rewind', t('viewer.back', { n: SKIP })),
        this.play,
        skip(SKIP, 'forward', t('viewer.forward', { n: SKIP }))),
      this.time,
      h('div', { class: 'viewer-modes' },
        h('div', { class: 'viewer-sound' }, this.mute, this.volume),
        this.speed,
        this.fullButton));

    this.stage = h('div', { class: 'viewer-stage' },
      this.image, this.video, this.text, this.file, this.message, this.upNext, this.top, this.previous, this.next, this.controls);
    this.root = h('div', {
      class: 'viewer',
      hidden: true,
      role: 'dialog',
      'aria-modal': 'true',
      // On a wide screen, a click beside the frame closes the viewer, as in the app.
      onClick: (event) => event.target === this.root && this.closeLayer?.(),
    }, this.stage);
    document.body.append(this.root);

    const saved = Number(remember('volume', 1));
    this.video.volume = Number.isFinite(saved) ? Math.min(1, Math.max(0, saved)) : 1;
    this.volume.value = String(this.video.volume);
    this.wireVideo();
    this.wireSeek();
    this.wireTouch();
    // The bars show while the pointer moves, and hide after a while over a playing video.
    this.stage.addEventListener('pointermove', (event) => event.pointerType === 'mouse' && this.wake());
    this.stage.addEventListener('pointerleave', () => desk && !this.video.paused && this.sleep());
    document.addEventListener('fullscreenchange', () => this.paintFull());
    document.addEventListener('webkitfullscreenchange', () => this.paintFull());
  }

  get on() {
    return Boolean(this.clip);
  }

  wireVideo() {
    const { video } = this;
    video.addEventListener('loadedmetadata', () => {
      const at = this.startAt;
      this.startAt = null;
      if (at > 0 && at < video.duration) video.currentTime = at;
      this.paintTime();
      this.paintMarks();
    });
    video.addEventListener('timeupdate', () => {
      this.paintTime();
      if (Date.now() - (this.savedAt || 0) > RESUME_EVERY) this.saveResume();
    });
    video.addEventListener('play', () => {
      this.paintPlay();
      this.wake();
    });
    video.addEventListener('pause', () => {
      this.paintPlay();
      this.wake(true);
      this.saveResume();
    });
    video.addEventListener('ended', () => {
      this.saveResume();
      this.offerNext();
    });
    video.addEventListener('volumechange', () => this.paintSound());
    video.addEventListener('ratechange', () => {
      this.speed.querySelector('span').textContent = `${video.playbackRate}×`;
    });
    // A click on the picture plays or pauses, as in the app; on a phone a tap shows or hides the bars.
    video.addEventListener('click', () => {
      if (desk) this.toggle();
      else if (this.stage.classList.contains('awake')) this.sleep();
      else this.wake();
    });
    video.addEventListener('dblclick', () => desk && this.toggleFull());
  }

  /** The seek bar: a click or a drag goes there; over it, the picture of that time. */
  wireSeek() {
    const timeAt = (event) => {
      const box = this.seek.getBoundingClientRect();
      return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * this.length();
    };
    let dragging = false;
    this.seek.addEventListener('pointerdown', (event) => {
      if (!this.length()) return;
      dragging = true;
      this.seek.setPointerCapture(event.pointerId);
      this.video.currentTime = timeAt(event);
      this.paintTime();
    });
    this.seek.addEventListener('pointermove', (event) => {
      if (!this.length()) return;
      const time = timeAt(event);
      if (dragging) {
        this.video.currentTime = time;
        this.paintTime();
      }
      this.showPreview(time, event);
    });
    const stop = () => {
      dragging = false;
    };
    this.seek.addEventListener('pointerup', stop);
    this.seek.addEventListener('pointercancel', stop);
    this.seek.addEventListener('pointerleave', () => {
      if (!dragging) this.preview.hidden = true;
    });
    this.seek.addEventListener('lostpointercapture', () => {
      dragging = false;
      this.preview.hidden = true;
    });
  }

  // A swipe across a picture goes to the next or the previous file. A swipe down closes the viewer; the
  // file follows the finger meanwhile, so the gesture can be seen and given up by going back up.
  wireTouch() {
    let start = null;
    let downward = null; // Decided on the first moves: true down, false across, null not yet.
    const settle = () => {
      this.root.style.removeProperty('transform');
      this.root.style.removeProperty('opacity');
      this.root.classList.remove('dragging');
    };
    const target = this.stage;
    target.addEventListener('touchstart', (event) => {
      const inside = event.target.closest('.viewer-controls, .viewer-top, .viewer-text, .viewer-upnext');
      start = event.touches.length === 1 && !inside ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
      downward = null;
    }, { passive: true });
    target.addEventListener('touchmove', (event) => {
      if (!start) return;
      if (event.touches.length !== 1) {
        // A second finger means a pinch: no swipe at all.
        start = null;
        settle();
        return;
      }
      const dx = event.touches[0].clientX - start.x;
      const dy = event.touches[0].clientY - start.y;
      if (downward === null && Math.hypot(dx, dy) > 12) downward = dy > 0 && dy > Math.abs(dx) * 1.5;
      if (!downward) return;
      const pulled = Math.max(0, dy);
      this.root.classList.add('dragging');
      this.root.style.transform = `translateY(${pulled}px)`;
      this.root.style.opacity = String(Math.max(0.35, 1 - pulled / 500));
    }, { passive: true });
    target.addEventListener('touchcancel', () => {
      start = null;
      settle();
    });
    target.addEventListener('touchend', (event) => {
      if (!start) return;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      const wasDownward = downward;
      start = null;
      downward = null;
      settle();
      if (wasDownward) {
        if (dy > CLOSE_SWIPE) this.closeLayer?.();
        return;
      }
      if (this.mode === 'video') return; // Its seek bar is dragged across.
      if (Math.abs(dx) > SWIPE && Math.abs(dy) < Math.abs(dx) / 2) this.step(dx < 0 ? 1 : -1);
    });
    // A tap on a picture shows or hides the bars, to see it whole.
    this.image.addEventListener('click', () => {
      if (this.stage.classList.contains('awake')) this.sleep();
      else this.wake(true);
    });
  }

  open(id, order) {
    this.order = order;
    if (!this.closeLayer) {
      this.root.hidden = false;
      document.body.classList.add('viewing');
      this.closeLayer = pushLayer(() => this.hide());
    }
    this.show(id);
  }

  show(id) {
    const clip = this.app.clip(id);
    if (!clip) return;
    this.saveResume();
    if (this.waiting && this.clip) api('cancelPlayable', { id: this.clip.id });
    this.cancelNext();
    this.clip = clip;
    this.waiting = false;
    this.message.hidden = true;
    this.preview.hidden = true;
    this.shownMarks = null;
    this.stopVideo();
    this.image.removeAttribute('src');
    this.text.textContent = '';
    const sound = clip.kind === 'file' && SOUND.has(clip.ext.toLowerCase());
    const textual = clip.kind === 'file' && TEXT.has(clip.ext.toLowerCase());
    this.mode = clip.kind === 'video' ? 'video' : clip.kind === 'image' ? 'image' : sound ? 'audio' : textual ? 'text' : 'file';
    const playing = this.mode === 'video' || this.mode === 'audio';
    this.image.hidden = this.mode !== 'image';
    this.video.hidden = this.mode !== 'video';
    this.text.hidden = this.mode !== 'text';
    this.file.hidden = this.mode !== 'file' && this.mode !== 'audio';
    this.stage.className = `viewer-stage is-${this.mode === 'image' ? 'still' : this.mode} ${playing ? '' : 'is-still'}`;
    if (this.mode === 'video') {
      // Taken up where it was left, as in the app.
      this.startAt = resumeAt(clip.resume, clip.duration);
      if (this.startAt) toast(t('viewer.resumed', { time: duration(this.startAt) }));
      if (clip.play && clip.play !== 'direct') this.prepare(false);
      else this.load(mediaOf(clip));
    } else if (this.mode === 'audio') {
      this.startAt = null;
      this.load(mediaOf(clip));
    } else if (this.mode === 'image') {
      this.image.src = mediaOf(clip);
    } else if (this.mode === 'text') {
      this.readText(clip);
    }
    this.paintFile();
    // Opened, it is no longer new.
    if (clip.isNew) api('update', { ids: [clip.id], patch: { seen: true } });
    this.paint();
    this.wake(true);
  }

  /** A text file, read and shown as it is: its start only when it is long. */
  async readText(clip) {
    try {
      const response = await fetch(mediaOf(clip), { headers: { Range: `bytes=0-${TEXT_LIMIT - 1}` } });
      if (!response.ok) throw new Error(String(response.status));
      const text = await response.text();
      if (this.clip?.id !== clip.id) return;
      this.text.textContent = clip.size > TEXT_LIMIT ? `${text}\n…` : text;
    } catch {
      if (this.clip?.id === clip.id) this.showMessage(t('viewer.cannotShow'));
    }
  }

  paintFile() {
    const { clip } = this;
    const type = fileType(clip.ext);
    this.fileIcon.replaceChildren(icon(type.icon));
    this.fileName.textContent = `${clip.name}.${clip.ext}`;
    this.fileInfo.textContent = `${t(`fileType.${type.type}`)}, ${bytes(clip.size)}`;
    this.download.href = mediaOf(clip);
    this.download.setAttribute('download', `${clip.name}.${clip.ext}`);
  }

  paint() {
    const { clip } = this;
    if (!clip) return;
    const at = this.order.indexOf(clip.id);
    this.title.textContent = clip.title || clip.name;
    this.counter.textContent = at >= 0 ? `${at + 1} / ${this.order.length}` : '';
    this.previous.disabled = at <= 0;
    this.next.disabled = at < 0 || at >= this.order.length - 1;
    this.favorite.replaceChildren(icon(clip.favorite ? 'heartOn' : 'heart'));
    this.favorite.classList.toggle('liked', clip.favorite);
    this.badges.replaceChildren(...shown(
      clip.category && h('span', { class: 'chip' }, icon('category'), clip.category),
      ...clip.tags.map((tag) => h('span', { class: 'chip' }, `#${tag}`)),
      clip.locked && h('span', { class: 'chip' }, icon('lock'), t('privacy.lockedBadge')),
    ));
    this.paintMarks();
  }

  /** The state changed on the PC or here: the file shown may have new details, a new id, or be gone. */
  update() {
    if (!this.clip) return;
    this.order = this.order.filter((id) => this.app.clip(id));
    const fresh = this.app.clip(this.clip.id);
    if (!fresh) {
      this.gone();
      return;
    }
    this.clip = fresh;
    this.paint();
  }

  /** The file shown left (Recycle Bin, moved away, locked): the next one, or back to the files. */
  gone() {
    const at = this.order.indexOf(this.clip?.id);
    const order = this.order.filter((id) => id !== this.clip?.id && this.app.clip(id));
    this.order = order;
    if (!order.length) {
      this.closeLayer?.();
      return;
    }
    this.show(order[Math.min(Math.max(0, at), order.length - 1)]);
  }

  step(delta) {
    const at = this.order.indexOf(this.clip?.id);
    const id = this.order[at + delta];
    if (id) this.show(id);
  }

  load(src) {
    this.direct = src.startsWith('media/');
    this.video.src = src;
    this.video.play().catch(() => this.paintPlay()); // The phone may want a tap first.
  }

  /** A copy the browser can read, made on the PC once and then kept a few days. */
  async prepare(force) {
    const { clip } = this;
    this.stopVideo();
    this.waiting = true;
    // The state is read again meanwhile (a change on the PC), which gives the clip a new object: what
    // tells this copy is still wanted is this ticket, and the same clip still on screen.
    this.ticket = (this.ticket || 0) + 1;
    const ticket = this.ticket;
    this.showMessage(t('viewer.preparing', { n: 0 }), true);
    const { ok } = await act('playable', { id: clip.id, force });
    if (ticket !== this.ticket || this.clip?.id !== clip.id || !this.waiting) return;
    this.waiting = false;
    if (!ok) {
      this.showMessage(t('viewer.cannotPlay'));
      return;
    }
    this.message.hidden = true;
    this.load(`play/${clip.id}?${clip.key}${force ? '-full' : ''}`);
  }

  /** The share of the copy made so far, sent by the PC. */
  progress({ id, share }) {
    if (this.waiting && this.clip?.id === id) this.messageText.textContent = t('viewer.preparing', { n: Math.round(share * 100) });
  }

  stopWaiting() {
    if (!this.waiting) return;
    this.waiting = false;
    api('cancelPlayable', { id: this.clip.id });
    this.showMessage(t('phone.canceled'));
  }

  /** The browser refused the file: a copy it can read is made once; then it gives up. */
  failed() {
    if (!this.clip || !this.video.getAttribute('src')) return;
    if (this.mode === 'video' && this.direct) this.prepare(true);
    else if (this.mode === 'video') this.showMessage(t('viewer.cannotPlay'));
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

  // ---- The controls ----

  length() {
    return Number.isFinite(this.video.duration) && this.video.duration > 0 ? this.video.duration : this.clip?.duration || 0;
  }

  toggle() {
    if (this.mode !== 'video' && this.mode !== 'audio') return;
    if (this.video.paused) this.video.play().catch(() => {});
    else this.video.pause();
  }

  skip(seconds) {
    if (!this.length()) return;
    this.video.currentTime = Math.min(this.length(), Math.max(0, this.video.currentTime + seconds));
    this.paintTime();
    this.wake();
  }

  setMuted(on) {
    this.video.muted = on;
    if (!on && this.video.volume === 0) this.video.volume = 0.5;
    this.paintSound();
  }

  nextSpeed() {
    const at = SPEEDS.indexOf(this.video.playbackRate);
    this.video.playbackRate = SPEEDS[(at + 1) % SPEEDS.length];
  }

  /** One speed slower or faster, with the keys of the app. */
  changeSpeed(delta) {
    const at = Math.max(0, SPEEDS.indexOf(this.video.playbackRate));
    this.video.playbackRate = SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, at + delta))];
  }

  /** Full screen: the whole frame on a PC; on an iPhone only its own player can. */
  toggleFull() {
    const full = document.fullscreenElement || document.webkitFullscreenElement;
    if (full) {
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
      return;
    }
    const ask = this.root.requestFullscreen || this.root.webkitRequestFullscreen;
    if (ask) ask.call(this.root).catch?.(() => {});
    else this.video.webkitEnterFullscreen?.();
  }

  paintFull() {
    const full = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    this.root.classList.toggle('full', full);
    this.fullButton.replaceChildren(icon(full ? 'cornersIn' : 'cornersOut'));
  }

  paintPlay() {
    const paused = this.video.paused;
    this.play.replaceChildren(icon(paused ? 'play' : 'pause'));
    this.play.title = paused ? t('viewer.play') : t('viewer.pause');
    this.play.setAttribute('aria-label', this.play.title);
  }

  paintSound() {
    const silent = this.video.muted || this.video.volume === 0;
    this.mute.replaceChildren(icon(silent ? 'muted' : 'volume'));
    this.mute.title = silent ? t('viewer.unmute') : t('viewer.mute');
    this.volume.value = String(this.video.muted ? 0 : this.video.volume);
  }

  paintTime() {
    const length = this.length();
    const time = Math.min(length, this.video.currentTime || 0);
    const share = length ? `${(time / length) * 100}%` : '0%';
    this.fill.style.width = share;
    this.knob.style.left = share;
    this.time.textContent = `${duration(time)} / ${duration(length)}`;
    this.seek.setAttribute('aria-valuenow', String(Math.round(time)));
  }

  /** The marks placed in the editor, on the seek bar, numbered as the editor numbers them. */
  paintMarks() {
    const length = this.length();
    const marks = this.mode === 'video' && length ? [...(this.clip.moments || [])].sort((a, b) => a.time - b.time) : [];
    const key = JSON.stringify([length, marks.map((moment) => [moment.time, moment.color, moment.name])]);
    if (key === this.shownMarks) return;
    this.shownMarks = key;
    this.marksBar.replaceChildren(...marks.filter((moment) => moment.time <= length).map((moment, i) => h('span', {
      class: 'seek-mark',
      style: { left: `${(moment.time / length) * 100}%`, '--tint': `var(--${colorOf(moment)})` },
      title: `${labelOf({ moment, number: i + 1 }, t) || t('viewer.mark', { n: i + 1 })} · ${duration(moment.time)}`,
    })));
  }

  /** The picture of the film strip at `time`, over the bar; the PC makes it once, then keeps it. */
  showPreview(time, event) {
    const { clip } = this;
    if (this.mode !== 'video' || event.pointerType !== 'mouse') return;
    const box = this.seek.getBoundingClientRect();
    const src = `strip/${clip.id}/${stripIndex(time, this.length())}?${clip.key}`;
    if (this.previewImage.getAttribute('src') !== src) this.previewImage.src = src;
    this.previewTime.textContent = duration(time);
    this.preview.style.left = `${Math.min(box.width - 80, Math.max(80, event.clientX - box.left))}px`;
    this.preview.hidden = false;
  }

  /** Where the video was left, kept on the PC for the next time (in the app as here). */
  saveResume() {
    const { clip } = this;
    if (!clip || this.mode !== 'video' || !this.video.getAttribute('src') || !(this.video.duration > 0)) return;
    this.savedAt = Date.now();
    const resume = this.video.ended ? null : resumeAt(this.video.currentTime, this.video.duration);
    if (Math.abs((resume || 0) - (clip.resume || 0)) < 1) return;
    clip.resume = resume || 0;
    api('update', { ids: [clip.id], patch: { resume } });
  }

  // ---- The next video, at the end ----

  offerNext() {
    const at = this.order.indexOf(this.clip?.id);
    const id = nextVideo(this.order, at, (other) => {
      const clip = this.app.clip(other);
      return clip?.kind === 'video' && Boolean(clip.key) && !clip.busy;
    });
    if (!id) return;
    let left = NEXT_DELAY;
    this.nextId = id;
    this.upNextTitle.textContent = this.app.clip(id).title || this.app.clip(id).name;
    this.upNextCount.textContent = t('viewer.upNextIn', { n: left });
    this.upNext.hidden = false;
    this.nextTimer = setInterval(() => {
      left -= 1;
      if (left > 0) this.upNextCount.textContent = t('viewer.upNextIn', { n: left });
      else this.playNext();
    }, 1000);
  }

  playNext() {
    const id = this.nextId;
    this.cancelNext();
    if (id && this.app.clip(id)) this.show(id);
  }

  cancelNext() {
    clearInterval(this.nextTimer);
    this.nextTimer = null;
    this.nextId = null;
    this.upNext.hidden = true;
  }

  // ---- The bars ----

  wake(stay = false) {
    this.stage.classList.add('awake');
    clearTimeout(this.sleepTimer);
    if (stay || this.video.paused || this.mode !== 'video') return;
    this.sleepTimer = setTimeout(() => this.sleep(), CONTROLS_DELAY);
  }

  sleep() {
    clearTimeout(this.sleepTimer);
    if (this.mode === 'video' && this.video.paused) return;
    this.stage.classList.remove('awake');
  }

  /** The keys of the app's viewer, with a keyboard. */
  key(event) {
    if (event.target.closest?.('input, textarea, select') && event.target !== this.volume) return;
    // A sheet or a menu over the viewer: Escape closes it, and the other keys are its own.
    if (document.querySelector('.sheet-layer, .menu-layer')) {
      if (event.key === 'Escape') closeLast();
      return;
    }
    const playing = this.mode === 'video' || this.mode === 'audio';
    const keys = {
      Escape: () => {
        if (document.fullscreenElement) this.toggleFull();
        else this.closeLayer?.();
      },
      ' ': () => this.toggle(),
      k: () => this.toggle(),
      // F marks a favourite, as in the app (the tooltip of the heart says so).
      f: () => this.organizer.favorite([this.clip.id]),
      F11: () => this.toggleFull(),
      m: () => playing && this.setMuted(!this.video.muted),
      '<': () => playing && this.changeSpeed(-1),
      '>': () => playing && this.changeSpeed(1),
      ArrowLeft: () => (playing && !event.shiftKey ? this.skip(-SKIP) : this.step(-1)),
      ArrowRight: () => (playing && !event.shiftKey ? this.skip(SKIP) : this.step(1)),
      PageUp: () => this.step(-1),
      PageDown: () => this.step(1),
      Home: () => playing && this.skip(-this.length()),
      End: () => playing && this.skip(this.length()),
    };
    const run = keys[event.key] || keys[event.key.toLowerCase()];
    if (!run) return;
    event.preventDefault();
    run();
  }

  /** Closed by the back button, Escape, the cross, or because nothing is left to show. */
  hide() {
    this.saveResume();
    if (this.waiting && this.clip) api('cancelPlayable', { id: this.clip.id });
    this.waiting = false;
    this.cancelNext();
    clearTimeout(this.sleepTimer);
    this.stopVideo();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.image.removeAttribute('src');
    const last = this.clip?.id;
    this.clip = null;
    this.closeLayer = null;
    this.root.hidden = true;
    document.body.classList.remove('viewing');
    this.app.closedViewer(last);
  }
}

// The volume chosen is kept on this device, under the first name of the app as its other choices.
function remember(name, fallback) {
  try {
    return localStorage.getItem(`mediashelf.${name}`) ?? fallback;
  } catch {
    return fallback;
  }
}

function store(name, value) {
  try {
    localStorage.setItem(`mediashelf.${name}`, String(value));
  } catch {
    // Private browsing: the choice lasts this visit only.
  }
}
