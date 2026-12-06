// The muted preview of the video under the pointer, in its card.
import { h } from './dom.js';

const START = 0.3; // Past the usual quiet start.

export class Preview {
  constructor(clip) {
    this.clip = clip;
    this.el = h('video', { src: `/media/${clip.id}?${clip.key}` });
    this.el.muted = true;
    this.el.loop = true;
    this.el.addEventListener('error', () => this.el.remove());
    this.el.currentTime = clip.duration * START;
    this.el.play().catch(() => {}); // Interrupted when the pointer leaves.
  }

  /** Into the thumbnail of a card, which may be a new one: moving the video pauses it. */
  moveTo(thumb) {
    thumb.querySelector('.badge').before(this.el);
    this.el.play().catch(() => {});
  }

  dispose() {
    this.el.removeAttribute('src');
    this.el.load();
    this.el.remove();
  }
}
