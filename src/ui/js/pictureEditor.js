// The picture editor of FileDeck (1.9.0): crop, turn, mirror, size, light and a pen, over the library.
// The changes are a list (pictureEdit.mjs) played on the original at each drawing, so undo is free and
// nothing is lost before saving. Saving writes over the file (the original goes to the Recycle Bin) or a
// "(modifié)" copy next to it, through pictures.js.
import { h, icon, button, slider, setSlider, call, remember, store, toast } from './dom.js';
import { openDialog, dialogHead, confirmAction } from './dialogs.js';
import * as format from './format.js';
import { t } from './i18n.js';
import {
  fresh, changed, turnedSize, cropOf, outputSize, drawMatrix, invert, apply, rotated, flipped, filterOf,
  clampRect, fitRatio, fitInside,
} from '/shared/pictureEdit.mjs';

const COLORS = ['#ef4444', '#facc15', '#22c55e', '#22d3ee', '#3b82f6', '#a855f7', '#000000', '#ffffff'];
const WIDTHS = [3, 6, 12, 24];
const RATIOS = [['free', null], ['original', 'original'], ['1:1', 1], ['4:3', 4 / 3], ['3:2', 3 / 2], ['16:9', 16 / 9]];
const WRITABLE = new Set(['jpg', 'jpeg', 'png', 'webp']);
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const QUALITY = 0.92;
const HISTORY = 100;

let open = false;

/** Opens the editor for a picture of the library; resolves once it is closed. */
export async function editPicture(clip) {
  if (open || clip?.kind !== 'image' || !clip.key) return;
  open = true;
  try {
    let bitmap;
    try {
      const response = await fetch(`/media/${clip.id}?${clip.key}`);
      if (!response.ok) throw new Error(t('picture.cannotRead'));
      bitmap = await createImageBitmap(await response.blob());
    } catch {
      toast(t('picture.cannotRead'), 'error');
      return;
    }
    await new PictureEditor(clip, bitmap).run();
    bitmap.close();
  } finally {
    open = false;
  }
}

class PictureEditor {
  constructor(clip, bitmap) {
    this.clip = clip;
    this.bitmap = bitmap;
    this.src = { w: bitmap.width, h: bitmap.height };
    this.ops = fresh();
    this.past = [];
    this.future = [];
    this.mode = 'view';
    this.pen = remember('filedeck.pen', { color: COLORS[0], width: 6 });
    this.ratio = null;
    this.build();
  }

  run() {
    return new Promise((resolve) => {
      this.done = resolve;
      document.body.append(this.layer);
      document.body.classList.add('picture-editing');
      this.resizer = new ResizeObserver(() => this.draw());
      this.resizer.observe(this.stage);
      addEventListener('keydown', this.keys, true);
      this.draw();
    });
  }

  // The layer: a head with the file and the save, a bar of tools, the picture, and a foot with sizes.
  build() {
    const fullName = `${this.clip.name}.${this.clip.ext}`;
    this.dot = h('span', { class: 'te-dirty', hidden: true });
    this.undoButton = button({ icon: 'undo', title: `${t('picture.undo')} (Ctrl+Z)`, class: 'ghost', onClick: () => this.undo() });
    this.redoButton = button({ icon: 'redo', title: `${t('picture.redo')} (Ctrl+Y)`, class: 'ghost', onClick: () => this.redo() });
    this.saveButton = button({ icon: 'save', label: t('editorText.save'), class: 'primary', disabled: true, onClick: () => this.save() });
    const tool = (mode, symbol, label) => button({
      icon: symbol, label, class: 'ghost pe-tool', 'data-mode': mode, onClick: () => this.setMode(this.mode === mode ? 'view' : mode),
    });
    this.toolButtons = [tool('crop', 'crop', t('picture.crop')), tool('light', 'sun', t('picture.light')), tool('draw', 'paintBrush', t('picture.draw'))];
    this.options = h('div', { class: 'pe-options' });
    this.canvas = h('canvas', { class: 'pe-canvas' });
    this.cropBox = h('div', { class: 'pe-crop', hidden: true },
      ...['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((edge) => h('span', { class: `pe-handle ${edge}`, 'data-edge': edge })));
    this.frame = h('div', { class: 'pe-frame' }, this.canvas, this.cropBox);
    this.stage = h('div', { class: 'pe-stage' }, this.frame);
    this.sizeText = h('span', {});
    this.layer = h('div', { class: 'pe-layer', role: 'dialog', 'aria-label': fullName },
      h('header', { class: 'te-head' },
        h('span', { class: 'te-file' }, icon('image'),
          h('span', { class: 'te-names' }, h('b', {}, fullName, this.dot), h('small', {}, this.clip.dir || ''))),
        h('span', { class: 'te-tools' }, this.undoButton, this.redoButton, this.saveButton,
          button({ icon: 'close', title: `${t('common.close')} (Esc)`, class: 'ghost', onClick: () => this.close() }))),
      h('div', { class: 'pe-bar' },
        button({ icon: 'rotateLeft', title: t('picture.rotateLeft'), class: 'ghost', onClick: () => this.change(rotated(this.src, this.ops, -1)) }),
        button({ icon: 'rotateRight', title: t('picture.rotateRight'), class: 'ghost', onClick: () => this.change(rotated(this.src, this.ops, 1)) }),
        button({ icon: 'flipX', title: t('picture.flipX'), class: 'ghost', onClick: () => this.change(flipped(this.src, this.ops, 'x')) }),
        button({ icon: 'flipY', title: t('picture.flipY'), class: 'ghost', onClick: () => this.change(flipped(this.src, this.ops, 'y')) }),
        h('span', { class: 'tool-line' }),
        ...this.toolButtons,
        button({ icon: 'resize', label: t('picture.size'), class: 'ghost', onClick: () => this.askSize() }),
        h('span', { class: 'tool-line' }),
        this.options),
      this.stage,
      h('footer', { class: 'te-foot' }, this.sizeText));
    this.layer.addEventListener('keydown', (event) => event.stopPropagation());
    this.canvas.addEventListener('pointerdown', (event) => this.penDown(event));
    this.cropBox.addEventListener('pointerdown', (event) => this.cropDown(event));
    this.frame.addEventListener('pointerdown', (event) => {
      if (this.mode === 'crop' && event.target === this.canvas) this.cropDown(event, 'new');
    });
  }

  // ---- Changes and undo ----
  get dirty() {
    return changed(this.ops);
  }

  change(next, { record = true } = {}) {
    if (record) {
      this.past.push(structuredClone(this.ops));
      if (this.past.length > HISTORY) this.past.shift();
      this.future = [];
    }
    this.ops = next;
    this.draw();
  }

  undo() {
    if (!this.past.length) return;
    this.future.push(structuredClone(this.ops));
    this.ops = this.past.pop();
    if (this.mode === 'crop') this.setMode('view');
    this.refreshOptions();
    this.draw();
  }

  redo() {
    if (!this.future.length) return;
    this.past.push(structuredClone(this.ops));
    this.ops = this.future.pop();
    this.refreshOptions();
    this.draw();
  }

  // ---- Drawing on the screen ----
  /** The area the picture may take, in CSS pixels. */
  room() {
    const box = this.stage.getBoundingClientRect();
    return { w: Math.max(50, box.width - 48), h: Math.max(50, box.height - 48) };
  }

  draw() {
    if (!this.layer.isConnected) return;
    // While cropping the whole turned picture shows, with the part kept framed.
    const cropping = this.mode === 'crop';
    const shown = cropping ? turnedSize(this.src, this.ops) : cropOf(this.src, this.ops);
    const room = this.room();
    const fit = Math.min(room.w / shown.w, room.h / shown.h, 4);
    const css = { w: Math.max(1, Math.round(shown.w * fit)), h: Math.max(1, Math.round(shown.h * fit)) };
    const dpr = devicePixelRatio || 1;
    this.view = { fit, dpr, cropping, css };
    this.canvas.width = Math.max(1, Math.round(css.w * dpr));
    this.canvas.height = Math.max(1, Math.round(css.h * dpr));
    this.canvas.style.width = `${css.w}px`;
    this.canvas.style.height = `${css.h}px`;
    this.frame.style.width = `${css.w}px`;
    this.frame.style.height = `${css.h}px`;
    paint(this.canvas.getContext('2d'), this.bitmap, this.src, this.ops, fit * dpr, { cropped: !cropping });
    if (cropping) this.placeCrop();

    const out = outputSize(this.src, this.ops);
    const size = `${this.src.w} × ${this.src.h}`;
    this.sizeText.textContent = changed(this.ops) && (out.w !== this.src.w || out.h !== this.src.h)
      ? t('picture.sizeChange', { from: size, to: `${out.w} × ${out.h}` })
      : t('picture.sizeSame', { size });
    this.dot.hidden = !this.dirty;
    this.saveButton.disabled = !this.dirty;
    this.undoButton.disabled = !this.past.length;
    this.redoButton.disabled = !this.future.length;
  }

  /** From a pointer event to pixels of the original. */
  sourcePoint(event) {
    const box = this.canvas.getBoundingClientRect();
    const { fit, dpr, cropping } = this.view;
    const matrix = invert(drawMatrix(this.src, this.ops, fit * dpr, { cropped: !cropping }));
    return apply(matrix, [(event.clientX - box.left) * dpr, (event.clientY - box.top) * dpr]);
  }

  // ---- Tools ----
  setMode(mode) {
    if (this.mode === 'crop' && mode !== 'crop') this.cropBox.hidden = true;
    this.mode = mode;
    this.layer.dataset.mode = mode;
    for (const el of this.toolButtons) el.classList.toggle('active', el.dataset.mode === mode);
    if (mode === 'crop') {
      this.cropRect = { ...cropOf(this.src, this.ops) };
      this.cropBox.hidden = false;
    }
    this.refreshOptions();
    this.draw();
  }

  refreshOptions() {
    const options = {
      crop: () => this.cropOptions(),
      light: () => this.lightOptions(),
      draw: () => this.penOptions(),
    }[this.mode];
    this.options.replaceChildren(...(options ? options() : []));
  }

  lightOptions() {
    const row = (name, symbol, label) => {
      const value = h('span', { class: 'pe-value' }, String(this.ops.adjust[name]));
      let before = null;
      const input = slider({
        value: this.ops.adjust[name],
        min: -100,
        max: 100,
        step: 1,
        class: 'pe-slider',
        'aria-label': label,
        onInput: (next) => {
          // Shown while it moves; one step of undo once let go.
          before ??= structuredClone(this.ops);
          value.textContent = String(next);
          this.change({ ...this.ops, adjust: { ...this.ops.adjust, [name]: next } }, { record: false });
        },
      });
      input.addEventListener('change', () => {
        if (!before) return;
        this.past.push(before);
        this.future = [];
        before = null;
        this.draw();
      });
      input.addEventListener('dblclick', () => {
        setSlider(input, 0);
        value.textContent = '0';
        this.change({ ...this.ops, adjust: { ...this.ops.adjust, [name]: 0 } });
      });
      return h('label', { class: 'pe-light', title: label }, icon(symbol), input, value);
    };
    return [
      row('brightness', 'sun', t('picture.brightness')),
      row('contrast', 'gauge', t('picture.contrast')),
      row('saturation', 'sparkle', t('picture.saturation')),
      button({
        icon: 'reset', title: t('picture.resetLight'), class: 'ghost',
        onClick: () => {
          this.change({ ...this.ops, adjust: { brightness: 0, contrast: 0, saturation: 0 } });
          this.refreshOptions();
        },
      }),
    ];
  }

  penOptions() {
    const swatches = COLORS.map((color) => h('button', {
      type: 'button', class: `swatch ${color === this.pen.color ? 'active' : ''}`, style: { '--swatch': color }, title: color,
      onClick: () => {
        this.pen.color = color;
        store('filedeck.pen', this.pen);
        this.refreshOptions();
      },
    }));
    const widths = WIDTHS.map((width) => h('button', {
      type: 'button', class: `btn ghost square pe-width ${width === this.pen.width ? 'active' : ''}`, title: t('picture.width', { n: width }),
      onClick: () => {
        this.pen.width = width;
        store('filedeck.pen', this.pen);
        this.refreshOptions();
      },
    }, h('span', { class: 'pe-dot', style: { '--size': `${Math.min(18, width)}px` } })));
    return [h('span', { class: 'swatches' }, ...swatches), h('span', { class: 'tool-line' }), ...widths];
  }

  penDown(event) {
    if (this.mode !== 'draw' || event.button !== 0) return;
    event.preventDefault();
    this.canvas.setPointerCapture(event.pointerId);
    const { fit, dpr } = this.view;
    // The width chosen is that seen on the screen, kept in pixels of the original.
    const stroke = { color: this.pen.color, width: (this.pen.width * dpr) / (fit * dpr), points: [this.sourcePoint(event)] };
    const before = structuredClone(this.ops);
    this.ops = { ...this.ops, strokes: [...this.ops.strokes, stroke] };
    let frame = 0;
    const move = (next) => {
      for (const one of next.getCoalescedEvents?.() || [next]) stroke.points.push(this.sourcePoint(one));
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => this.draw());
    };
    const up = () => {
      this.canvas.removeEventListener('pointermove', move);
      this.canvas.removeEventListener('pointerup', up);
      this.canvas.removeEventListener('pointercancel', up);
      this.past.push(before);
      if (this.past.length > HISTORY) this.past.shift();
      this.future = [];
      this.draw();
    };
    this.canvas.addEventListener('pointermove', move);
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', up);
    this.draw();
  }

  // ---- Crop ----
  cropOptions() {
    const ratios = RATIOS.map(([name, value]) => h('button', {
      type: 'button', class: `btn ghost pe-ratio ${this.ratio === value ? 'active' : ''}`,
      onClick: () => {
        this.ratio = value;
        const bounds = turnedSize(this.src, this.ops);
        const wanted = value === 'original' ? bounds.w / bounds.h : value;
        if (wanted) this.cropRect = clampRect(fitRatio(this.cropRect, wanted), bounds, 1);
        this.refreshOptions();
        this.placeCrop();
      },
    }, name === 'free' ? t('picture.ratioFree') : name === 'original' ? t('picture.ratioOriginal') : name));
    return [
      ...ratios,
      h('span', { class: 'tool-line' }),
      button({ icon: 'check', label: t('picture.applyCrop'), class: 'primary', onClick: () => this.applyCrop() }),
      button({ label: t('common.cancel'), class: 'ghost', onClick: () => this.setMode('view') }),
    ];
  }

  ratioValue() {
    if (this.ratio === 'original') {
      const bounds = turnedSize(this.src, this.ops);
      return bounds.w / bounds.h;
    }
    return this.ratio;
  }

  placeCrop() {
    const { fit } = this.view;
    const rect = this.cropRect;
    Object.assign(this.cropBox.style, {
      left: `${rect.x * fit}px`, top: `${rect.y * fit}px`, width: `${rect.w * fit}px`, height: `${rect.h * fit}px`,
    });
    this.cropBox.dataset.size = `${Math.round(rect.w)} × ${Math.round(rect.h)}`;
  }

  /** Moving the frame, pulling an edge or a corner, or drawing a new frame from a click outside it. */
  cropDown(event, forced) {
    if (this.mode !== 'crop' || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const edge = forced || event.target.dataset.edge || 'move';
    const bounds = turnedSize(this.src, this.ops);
    const { fit } = this.view;
    const box = this.frame.getBoundingClientRect();
    const at = (e) => [(e.clientX - box.left) / fit, (e.clientY - box.top) / fit];
    const [x0, y0] = at(event);
    const start = { ...this.cropRect };
    const ratio = this.ratioValue();
    const target = event.currentTarget === this.frame ? this.frame : this.cropBox;
    target.setPointerCapture(event.pointerId);
    const move = (e) => {
      const [x, y] = at(e);
      const dx = x - x0;
      const dy = y - y0;
      let rect;
      if (edge === 'move') {
        rect = clampRect({ ...start, x: start.x + dx, y: start.y + dy }, bounds, 1);
      } else if (edge === 'new') {
        rect = { x: Math.min(x0, x), y: Math.min(y0, y), w: Math.abs(dx), h: Math.abs(dy) };
        if (ratio) rect.h = rect.w / ratio;
        if (ratio && y < y0) rect.y = y0 - rect.h;
        rect = clampRect(rect, bounds);
      } else {
        let left = start.x;
        let top = start.y;
        let right = start.x + start.w;
        let bottom = start.y + start.h;
        if (edge.includes('w')) left = Math.min(right - 8, Math.max(0, start.x + dx));
        if (edge.includes('e')) right = Math.max(left + 8, Math.min(bounds.w, right + dx));
        if (edge.includes('n')) top = Math.min(bottom - 8, Math.max(0, start.y + dy));
        if (edge.includes('s')) bottom = Math.max(top + 8, Math.min(bounds.h, bottom + dy));
        rect = { x: left, y: top, w: right - left, h: bottom - top };
        if (ratio) {
          // The side pulled leads; the other follows the ratio, from the opposite corner.
          if (edge === 'n' || edge === 's') rect.w = rect.h * ratio;
          else rect.h = rect.w / ratio;
          if (rect.x + rect.w > bounds.w || rect.y + rect.h > bounds.h) {
            const shrink = Math.min((bounds.w - rect.x) / rect.w, (bounds.h - rect.y) / rect.h);
            rect.w *= shrink;
            rect.h *= shrink;
          }
          if (edge.includes('w')) rect.x = right - rect.w;
          if (edge.includes('n')) rect.y = bottom - rect.h;
        }
        rect = clampRect(rect, bounds);
      }
      this.cropRect = rect;
      this.placeCrop();
    };
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  }

  applyCrop() {
    const bounds = turnedSize(this.src, this.ops);
    const rect = clampRect(this.cropRect, bounds, 1);
    const whole = rect.x === 0 && rect.y === 0 && rect.w === bounds.w && rect.h === bounds.h;
    const next = { ...this.ops, crop: whole ? null : rect };
    this.mode = 'view';
    this.cropBox.hidden = true;
    this.setMode('view');
    if (JSON.stringify(next.crop) !== JSON.stringify(this.ops.crop)) this.change(next);
  }

  // ---- Size ----
  askSize() {
    const crop = cropOf(this.src, this.ops);
    const now = outputSize(this.src, this.ops);
    const width = h('input', { class: 'field small', type: 'number', min: 1, max: Math.round(crop.w * 2), value: now.w });
    const height = h('input', { class: 'field small', type: 'number', min: 1, max: Math.round(crop.h * 2), value: now.h });
    width.addEventListener('input', () => { height.value = Math.max(1, Math.round((Number(width.value) * crop.h) / crop.w)); });
    height.addEventListener('input', () => { width.value = Math.max(1, Math.round((Number(height.value) * crop.w) / crop.h)); });
    const preset = (share) => button({
      label: `${share} %`, class: 'ghost',
      onClick: () => {
        width.value = Math.max(1, Math.round(crop.w * (share / 100)));
        height.value = Math.max(1, Math.round(crop.h * (share / 100)));
      },
    });
    const fitTo = (side) => button({
      label: t('picture.fitTo', { n: side }), class: 'ghost',
      onClick: () => {
        const fitted = fitInside(crop, side);
        width.value = fitted.w;
        height.value = fitted.h;
      },
    });
    const dialog = openDialog(
      dialogHead({ title: t('picture.sizeTitle'), symbol: 'resize' }),
      h('p', {}, t('picture.sizeText', { size: `${Math.round(crop.w)} × ${Math.round(crop.h)}` })),
      h('div', { class: 'pe-size-row' }, width, h('span', {}, '×'), height, h('span', { class: 'pe-unit' }, 'px')),
      h('div', { class: 'pe-presets' }, preset(25), preset(50), preset(75), preset(100), fitTo(1920), fitTo(1280)),
      h('div', { class: 'dialog-actions' },
        button({ label: t('common.cancel'), onClick: () => dialog.close() }),
        button({
          label: t('common.ok'), class: 'primary',
          onClick: () => {
            const scale = Math.min(2, Math.max(1 / crop.w, Number(width.value) / crop.w));
            dialog.close();
            if (Number.isFinite(scale) && Math.abs(scale - this.ops.scale) > 1e-6) this.change({ ...this.ops, scale });
          },
        })));
    width.focus();
    width.select();
  }

  // ---- Saving ----
  async save() {
    if (!this.dirty || this.saving) return;
    const ext = this.clip.ext.toLowerCase();
    const same = WRITABLE.has(ext);
    const mode = await this.askMode(same);
    if (!mode) return;
    this.saving = true;
    this.saveButton.disabled = true;
    try {
      const type = TYPES[same ? ext : 'png'];
      const bytes = await render(this.bitmap, this.src, this.ops, type);
      const { ok, value } = await call('savePicture', this.clip.id, bytes, { mode });
      if (!ok) return;
      toast(t(mode === 'over' ? 'picture.savedOver' : 'picture.savedCopy', { name: value.name }));
      this.ops = fresh();
      this.past = [];
      this.future = [];
      this.finish();
    } catch (error) {
      toast(error.message || String(error), 'error');
    } finally {
      this.saving = false;
      if (this.layer.isConnected) this.draw();
    }
  }

  /** 'over', 'copy' or null: the choice, kept for the next time. */
  askMode(same) {
    return new Promise((resolve) => {
      let result = null;
      const last = remember('filedeck.pictureSave', 'copy');
      const pick = (value, symbol, title, text, disabled = false) => h('label', { class: 'choice', style: { '--tint': 'var(--accent)' } },
        h('input', { type: 'radio', name: 'picture-save', value, checked: !disabled && (last === value || (!same && value === 'copy')), disabled }),
        icon(symbol),
        h('span', {}, h('b', {}, title), h('small', {}, text)));
      const copyName = `${this.clip.name} (${t('save.copySuffix')}).${same ? this.clip.ext : 'png'}`;
      const body = h('div', {},
        pick('over', 'save', t('picture.overTitle'),
          same ? t('picture.overText', { size: format.bytes(this.clip.size) }) : t('picture.cannotOverwrite', { ext: this.clip.ext.toUpperCase() }), !same),
        pick('copy', 'copy', t('picture.copyTitle'), t('picture.copyText', { name: copyName })));
      const dialog = openDialog(
        dialogHead({ title: t('picture.saveTitle'), symbol: 'save' }),
        body,
        h('div', { class: 'dialog-actions' },
          button({ label: t('common.cancel'), onClick: () => dialog.close() }),
          button({
            label: t('editorText.save'), class: 'primary', autofocus: true,
            onClick: () => {
              result = body.querySelector('input:checked')?.value || null;
              if (result) store('filedeck.pictureSave', result);
              dialog.close();
            },
          })));
      dialog.addEventListener('close', () => resolve(result));
    });
  }

  // ---- Closing and keys ----
  async close() {
    if (this.dirty && !(await confirmAction({
      title: t('picture.discardTitle'), text: t('picture.discardText', { name: `${this.clip.name}.${this.clip.ext}` }),
      action: t('editorText.discard'), symbol: 'image',
    }))) return;
    this.finish();
  }

  finish() {
    removeEventListener('keydown', this.keys, true);
    this.resizer.disconnect();
    this.layer.remove();
    document.body.classList.remove('picture-editing');
    this.done();
  }

  keys = (event) => {
    if (!this.layer.isConnected || document.querySelector('dialog[open]')) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const take = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (ctrl && key === 'z' && !event.shiftKey) { take(); this.undo(); }
    else if (ctrl && (key === 'y' || (key === 'z' && event.shiftKey))) { take(); this.redo(); }
    else if (ctrl && key === 's') { take(); this.save(); }
    else if (event.key === 'Enter' && this.mode === 'crop') { take(); this.applyCrop(); }
    else if (event.key === 'Escape') {
      take();
      if (this.mode !== 'view') this.setMode('view');
      else this.close();
    }
  };
}

/** Plays `ops` on the picture into a 2D context, `scale` pixels of the canvas per pixel of the result. */
function paint(ctx, bitmap, src, ops, scale, { cropped = true, background = null } = {}) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }
  ctx.setTransform(...drawMatrix(src, ops, scale, { cropped }));
  ctx.imageSmoothingQuality = 'high';
  ctx.filter = filterOf(ops.adjust);
  ctx.drawImage(bitmap, 0, 0);
  ctx.filter = 'none';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const stroke of ops.strokes) {
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    const [first, ...rest] = stroke.points;
    if (!rest.length) {
      ctx.beginPath();
      ctx.arc(first[0], first[1], stroke.width / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(...first);
    for (const point of rest) ctx.lineTo(...point);
    ctx.stroke();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** The bytes of the finished picture in `type`. A JPEG has no transparency: it gets a white ground. */
export async function render(bitmap, src, ops, type) {
  const out = outputSize(src, ops);
  const canvas = new OffscreenCanvas(out.w, out.h);
  const crop = cropOf(src, ops);
  paint(canvas.getContext('2d'), bitmap, src, ops, out.w / crop.w, { background: type === 'image/jpeg' ? '#ffffff' : null });
  const blob = await canvas.convertToBlob({ type, quality: QUALITY });
  if (blob.type !== type) throw new Error(t('picture.badData'));
  return new Uint8Array(await blob.arrayBuffer());
}
