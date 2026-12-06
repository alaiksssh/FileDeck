// One file over the whole screen of the phone: a picture, or a video in the phone's own player.
// A swipe on a picture, or the arrows, go through the files of the grid it was opened from. The bar
// at the bottom sorts the file without leaving it.
import { t, h, icon, button, act, api, pushLayer, shown } from './kit.js';

const SWIPE = 60; // Pixels across before a swipe changes the file.
const CLOSE_SWIPE = 110; // Pixels down before a swipe closes the viewer.

export class Viewer {
  constructor(app, organizer) {
    this.app = app;
    this.organizer = organizer;
    this.clip = null;
    this.order = [];
    this.direct = false;
    this.waiting = false;
    this.closeLayer = null;

    this.image = h('img', { class: 'viewer-image', alt: '', onError: () => this.showMessage(t('viewer.cannotShow')) });
    this.video = h('video', {
      class: 'viewer-video', controls: true, playsinline: true, preload: 'metadata', onError: () => this.failed(),
    });
    this.messageText = h('p', {});
    this.cancel = button({ label: t('common.cancel'), onClick: () => this.stopWaiting() });
    this.message = h('div', { class: 'viewer-message', hidden: true }, this.messageText, this.cancel);
    this.stage = h('div', { class: 'viewer-stage' }, this.image, this.video, this.message);
    this.title = h('h2', {});
    this.counter = h('small', {});
    this.previous = button({ icon: 'back', title: t('phone.previous'), class: 'ghost', onClick: () => this.step(-1) });
    this.next = button({ icon: 'next', title: t('phone.next'), class: 'ghost', onClick: () => this.step(1) });
    this.favorite = button({ icon: 'heart', title: t('lib.favorites'), class: 'ghost', onClick: () => this.organizer.favorite([this.clip.id]) });
    this.badges = h('div', { class: 'viewer-badges' });

    this.root = h('div', { class: 'viewer', hidden: true },
      h('header', { class: 'viewer-top' },
        button({ icon: 'close', title: t('common.close'), class: 'ghost', onClick: () => this.closeLayer?.() }),
        h('div', { class: 'viewer-titles' }, this.title, this.counter),
        this.previous, this.next),
      this.stage,
      h('footer', { class: 'viewer-bar' },
        this.badges,
        h('div', { class: 'viewer-actions' },
          this.favorite,
          button({ icon: 'category', title: t('info.category'), class: 'ghost', onClick: () => this.organizer.category([this.clip.id]) }),
          button({ icon: 'tag', title: t('lib.tags'), class: 'ghost', onClick: () => this.organizer.tags([this.clip.id]) }),
          button({ icon: 'folder', title: t('folders.moveTo'), class: 'ghost', onClick: () => this.organizer.move([this.clip.id]) }),
          button({ icon: 'more', title: t('phone.more'), class: 'ghost', onClick: () => this.organizer.more([this.clip.id], { onGone: () => this.gone() }) }))));
    document.body.append(this.root);

    // A swipe across a picture goes to the next or the previous file. Not on a video: its timeline
    // is dragged across too. A swipe down, on a picture or a video, closes the viewer; the file
    // follows the finger meanwhile, so the gesture can be seen and given up by going back up.
    let start = null;
    let downward = null; // Decided on the first moves: true down, false across, null not yet.
    const settle = () => {
      this.root.style.removeProperty('transform');
      this.root.style.removeProperty('opacity');
      this.root.classList.remove('dragging');
    };
    this.stage.addEventListener('touchstart', (event) => {
      start = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
      downward = null;
    }, { passive: true });
    this.stage.addEventListener('touchmove', (event) => {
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
    this.stage.addEventListener('touchcancel', () => {
      start = null;
      settle();
    });
    this.stage.addEventListener('touchend', (event) => {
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
      if (this.clip?.kind !== 'image') return;
      if (Math.abs(dx) > SWIPE && Math.abs(dy) < Math.abs(dx) / 2) this.step(dx < 0 ? 1 : -1);
    });
    // A tap on a picture shows or hides the bars, to see it whole.
    this.image.addEventListener('click', () => this.root.classList.toggle('bare'));
  }

  get on() {
    return Boolean(this.clip);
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
    if (this.waiting && this.clip) api('cancelPlayable', { id: this.clip.id });
    this.clip = clip;
    this.waiting = false;
    this.message.hidden = true;
    this.root.classList.remove('bare');
    if (clip.kind === 'video') {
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
    if (clip.isNew) api('update', { ids: [clip.id], patch: { seen: true } });
    this.paint();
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
      clip.hidden && h('span', { class: 'chip' }, icon('eyeSlash'), t('privacy.hiddenBadge')),
      clip.locked && h('span', { class: 'chip' }, icon('lock'), t('privacy.lockedBadge')),
    ));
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

  /** The file shown left (Recycle Bin, moved away, locked): the next one, or back to the grid. */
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
    this.direct = src.startsWith('/media/');
    this.video.src = src;
    this.video.play().catch(() => {}); // The phone may want a tap first.
  }

  /** A copy the phone can read, made on the PC once and then kept a few days. */
  async prepare(force) {
    const { clip } = this;
    this.stopVideo();
    this.waiting = true;
    this.showMessage(t('viewer.preparing', { n: 0 }), true);
    const { ok } = await act('playable', { id: clip.id, force });
    if (this.clip !== clip || !this.waiting) return;
    this.waiting = false;
    if (!ok) {
      this.showMessage(t('viewer.cannotPlay'));
      return;
    }
    this.message.hidden = true;
    this.load(`/play/${clip.id}?${clip.key}${force ? '-full' : ''}`);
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

  /** The phone refused the file: a copy it can read is made once; then it gives up. */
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

  /** Closed by the back button, the cross, or because nothing is left to show. */
  hide() {
    if (this.waiting && this.clip) api('cancelPlayable', { id: this.clip.id });
    this.waiting = false;
    this.stopVideo();
    this.image.removeAttribute('src');
    const last = this.clip?.id;
    this.clip = null;
    this.closeLayer = null;
    this.root.hidden = true;
    document.body.classList.remove('viewing');
    this.app.closedViewer(last);
  }
}
