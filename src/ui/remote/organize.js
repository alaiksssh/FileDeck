// Sorting files from the phone: favourites, a category, tags, another folder, locked, the
// Recycle Bin. The same sheets serve one file in the viewer and a selection in the grid. Every change
// goes through the PC (remote.js), which checks it as the window's would be.
import { t, h, icon, act, api, openSheet, row, askText, confirmAction, toast, baseName, samePath, button, shown } from './kit.js';
import { categoryLook, tagColor } from '../../shared/looks.mjs';
import { pinCells } from '../../shared/pinCells.mjs';

/** `app` gives the state (app.raw, app.clip) and reads it again after a change (app.refresh). */
export function createOrganizer(app) {
  const clipsOf = (ids) => ids.map((id) => app.clip(id)).filter(Boolean);
  const done = () => app.refresh();

  async function update(ids, patch) {
    const result = await act('update', { ids, patch });
    await done();
    return result;
  }

  async function favorite(ids) {
    const on = !clipsOf(ids).every((clip) => clip.favorite);
    const { ok } = await update(ids, { favorite: on });
    if (ok) toast(on ? t('lib.favorited') : t('phone.unfavorited'));
  }

  /** Every tag: those made ahead, and those files have. */
  const allTags = () => [...new Set([...(app.raw.tags || []), ...app.raw.clips.flatMap((clip) => clip.tags)])]
    .sort((a, b) => a.localeCompare(b));

  function category(ids) {
    const sheet = openSheet({ title: t('info.category') });
    const choose = async (name) => {
      sheet.close();
      const { ok } = await update(ids, { category: name });
      if (ok && name) toast(t('lib.filed', { count: ids.length, name }));
    };
    const current = clipsOf(ids).map((clip) => clip.category);
    const same = current.every((name) => name === current[0]) ? current[0] : null;
    sheet.body.append(
      ...app.raw.categories.map((name) => row({
        label: name,
        icon: categoryLook(app.raw, name).icon,
        class: `look-${categoryLook(app.raw, name).color}`,
        after: same === name ? icon('tick') : null,
        onClick: () => choose(name),
      })),
      row({ icon: 'close', label: t('phone.noCategory'), after: same === '' ? icon('tick') : null, onClick: () => choose('') }),
      row({
        icon: 'plus',
        label: t('lib.newCategory'),
        class: 'accent',
        onClick: async () => {
          sheet.close();
          const name = await askText({ title: t('lib.newCategory'), label: t('phone.name'), action: t('common.create') });
          if (!name) return;
          const made = await act('addCategory', { name });
          if (made.ok) {
            const { ok } = await update(ids, { category: made.value });
            if (ok) toast(t('lib.filed', { count: ids.length, name: made.value }));
          }
        },
      }),
    );
  }

  function tags(ids) {
    // The sheet stays open between taps, for several tags in a row, and follows the changes until closed.
    let off = null;
    const sheet = openSheet({ title: ids.length > 1 ? t('tags.of', { count: ids.length }) : t('lib.tags'), onClose: () => off?.() });
    const list = h('div', {});
    const render = () => {
      const clips = clipsOf(ids);
      list.replaceChildren(...allTags().map((tag) => {
        const having = clips.filter((clip) => clip.tags.includes(tag)).length;
        const all = having === clips.length && having > 0;
        return row({
          icon: 'tag',
          label: `#${tag}`,
          detail: having > 0 && !all ? t('tags.some') : null,
          class: `look-${tagColor(app.raw, tag) || 'none'} ${all ? 'on' : ''}`,
          'aria-pressed': String(all),
          after: h('span', { class: `check ${all ? 'on' : having ? 'some' : ''}` }, all ? icon('tick') : null),
          onClick: async () => {
            await update(ids, all ? { removeTag: tag } : { addTag: tag });
            render();
          },
        });
      }));
    };
    off = app.subscribe(render);
    sheet.body.append(list, row({
      icon: 'plus',
      label: t('lib.newTag'),
      class: 'accent',
      onClick: async () => {
        const name = await askText({ title: t('lib.newTag'), label: t('phone.name'), action: t('common.create') });
        if (!name) return;
        const { ok } = await update(ids, { addTags: name.split(',') });
        if (ok) render();
      },
    }));
    render();
  }

  /** A folder of the library, by browsing the tree from its roots. Resolves to its path, or null. */
  function pickFolder({ title, from = null }) {
    return new Promise((resolve) => {
      let result = null;
      const sheet = openSheet({ title, onClose: () => resolve(result), className: 'folder-sheet' });
      const findNode = (nodes, dir) => {
        for (const node of nodes) {
          if (samePath(node.path, dir)) return node;
          const inner = findNode(node.children, dir);
          if (inner) return inner;
        }
        return null;
      };
      const parentOf = (nodes, dir, parent = null) => {
        for (const node of nodes) {
          if (samePath(node.path, dir)) return parent;
          const found = parentOf(node.children, dir, node);
          if (found !== undefined) return found;
        }
        return undefined;
      };
      let at = from && findNode(app.raw.tree, from) ? from : null;
      const render = () => {
        const node = at && findNode(app.raw.tree, at);
        const children = node ? node.children : app.raw.tree;
        sheet.body.replaceChildren(...shown(
          node && row({
            icon: 'back',
            label: baseName(node.path),
            detail: t('phone.upFolder'),
            onClick: () => {
              const parent = parentOf(app.raw.tree, node.path);
              at = parent ? parent.path : null;
              render();
            },
          }),
          ...children.map((child) => row({
            icon: child.locked ? 'lock' : 'folder',
            label: child.name,
            after: child.children.length ? icon('next') : null,
            onClick: () => {
              at = child.path;
              render();
            },
          })),
          node && h('div', { class: 'sheet-actions' },
            button({
              icon: 'plus',
              label: t('folders.new'),
              onClick: async () => {
                const name = await askText({
                  title: t('folders.new'), text: t('folders.newText', { name: node.name || baseName(node.path) }),
                  label: t('phone.name'), action: t('common.create'),
                });
                if (!name) return;
                const made = await act('createFolder', { parent: node.path, name });
                await done();
                if (made.ok) at = made.value;
                render();
              },
            }),
            button({
              icon: 'check',
              label: t('phone.chooseHere'),
              class: 'primary',
              onClick: () => {
                result = node.path;
                sheet.close();
              },
            })),
        ));
      };
      render();
    });
  }

  /** Into another folder. `onDone` runs once they moved: their ids change with their place. */
  async function move(ids, { onDone } = {}) {
    const first = clipsOf(ids)[0];
    const dir = await pickFolder({ title: t('folders.moveTo'), from: first?.dir });
    if (!dir) return;
    const { ok, value } = await act('moveFiles', { ids, dir });
    await done();
    if (!ok) return;
    if (value.moved) {
      toast(t('folders.filesMoved', { count: value.moved, name: baseName(dir) }));
      onDone?.();
    }
    if (value.failed.length) toast(t('folders.notMoved', { count: value.failed.length, reason: value.failed[0].reason }), 'error');
  }

  async function trash(ids, onGone) {
    const yes = await confirmAction({
      title: t('phone.trashTitle', { count: ids.length }),
      text: t('phone.trashText'),
      action: t('lib.trash'),
      danger: true,
    });
    if (!yes) return;
    const { ok, value } = await act('trash', { ids });
    if (ok) {
      if (value.length) toast(t('phone.notTrashed', { count: value.length, name: value[0] }), 'error');
      else toast(t('phone.trashed', { count: ids.length }));
      onGone?.();
    }
    await done();
  }

  /** The name of the file on the disk. */
  async function rename(clip) {
    const name = await askText({ title: t('lib.renameFile'), label: t('phone.name'), value: clip.name, action: t('common.rename') });
    if (name && name !== clip.name) {
      await act('rename', { id: clip.id, name });
      await done();
    }
  }

  async function setLocked(ids, on) {
    const { ok } = await update(ids, { locked: on });
    if (ok && on) toast(t('phone.lockedToast', { count: ids.length }));
  }

  /** The file itself, saved on this device by the browser. */
  function download(clip) {
    // download=1: the PC sends it as a file to keep, even a text or a video the browser would show.
    const link = h('a', { href: `media/${clip.id}?${clip.key}&download=1`, download: `${clip.name}.${clip.ext}`, hidden: true });
    document.body.append(link);
    link.click();
    link.remove();
  }

  /** The file opened on the PC, in its Windows program, for the person in front of it. */
  async function openOnPc(clip) {
    const { ok } = await act('openOnPc', { id: clip.id });
    if (ok) toast(t('phone.openedOnPc'));
  }

  /** The other actions on files: name, download, open on the PC, lock, the Recycle Bin. */
  function more(ids, { onGone } = {}) {
    const clips = clipsOf(ids);
    if (!clips.length) return;
    const single = clips.length === 1 ? clips[0] : null;
    const locked = clips.every((clip) => clip.locked);
    const sheet = openSheet({ title: single ? single.title || single.name : t('lib.selected', { count: clips.length }) });
    const then = (fn) => () => {
      sheet.close();
      fn();
    };
    sheet.body.append(...shown(
      single && row({ icon: 'pencil', label: t('lib.renameFile'), onClick: then(() => rename(single)) }),
      single && h('a', {
        class: 'row',
        href: `media/${single.id}?${single.key}&download=1`,
        download: `${single.name}.${single.ext}`,
        onClick: () => sheet.close(),
      }, icon('download'), h('span', { class: 'row-label' }, t('phone.downloadHere'))),
      single && row({ icon: 'openWith', label: t('phone.openOnPc'), onClick: then(() => openOnPc(single)) }),
      app.raw.privacy?.pin && row({
        icon: locked ? 'lockOpen' : 'lock',
        label: locked ? t('privacy.unlockItem') : t('privacy.lockItem'),
        onClick: then(() => setLocked(ids, !locked)),
      }),
      row({ icon: 'trash', label: t('lib.trash'), class: 'danger', onClick: then(() => trash(ids, onGone)) }),
    ));
  }

  /** A folder: a folder in it, its name, locked. */
  function folderMenu(node, { isRoot, onRenamed }) {
    const sheet = openSheet({ title: node.name || baseName(node.path) });
    const then = (fn) => () => {
      sheet.close();
      fn();
    };
    const privacy = async (change) => {
      await act('setFolderPrivacy', { dir: node.path, change });
      await done();
    };
    sheet.body.append(...shown(
      row({
        icon: 'plus',
        label: t('folders.new'),
        onClick: then(async () => {
          const name = await askText({
            title: t('folders.new'), text: t('folders.newText', { name: node.name || baseName(node.path) }),
            label: t('phone.name'), action: t('common.create'),
          });
          if (!name) return;
          const { ok } = await act('createFolder', { parent: node.path, name });
          await done();
          if (ok) toast(t('folders.made', { name }));
        }),
      }),
      !isRoot && row({
        icon: 'pencil',
        label: t('folders.rename'),
        onClick: then(async () => {
          const name = await askText({ title: t('folders.rename'), label: t('phone.name'), value: node.name, action: t('common.rename') });
          if (!name || name === node.name) return;
          const { ok, value } = await act('renameFolder', { dir: node.path, name });
          await done();
          if (ok) onRenamed?.(value);
        }),
      }),
      !isRoot && app.raw.privacy?.pin && row({
        icon: node.locked ? 'lockOpen' : 'lock',
        label: node.locked ? t('privacy.unlockFolder') : t('privacy.lockFolder'),
        onClick: then(() => privacy({ locked: !node.locked })),
      }),
    ));
  }

  /** A category or a tag: its name, or away. */
  function labelMenu(kind, name, { onGone, onRenamed }) {
    const category = kind === 'category';
    const sheet = openSheet({ title: category ? name : `#${name}` });
    const then = (fn) => () => {
      sheet.close();
      fn();
    };
    sheet.body.append(
      row({
        icon: 'pencil',
        label: t('common.rename'),
        onClick: then(async () => {
          const to = await askText({ title: t('common.rename'), label: t('phone.name'), value: name, action: t('common.rename') });
          if (!to || to === name) return;
          const { ok, value } = await act(category ? 'renameCategory' : 'renameTag', { from: name, to });
          await done();
          if (ok) onRenamed?.(value);
        }),
      }),
      row({
        icon: 'trash',
        label: category ? t('lib.deleteCategory') : t('lib.deleteTag'),
        class: 'danger',
        onClick: then(async () => {
          const yes = await confirmAction({
            title: category ? t('lib.deleteCategory') : t('lib.deleteTag'),
            text: t('phone.deleteLabelText'),
            action: t('common.delete'),
            danger: true,
          });
          if (!yes) return;
          const { ok } = await act(category ? 'removeCategory' : 'removeTag', { name });
          await done();
          if (ok) onGone?.();
        }),
      }),
    );
  }

  async function newLabel(kind) {
    const category = kind === 'category';
    const name = await askText({ title: category ? t('lib.newCategory') : t('lib.newTag'), label: t('phone.name'), action: t('common.create') });
    if (!name) return;
    await act(category ? 'addCategory' : 'addTag', { name });
    await done();
  }

  // The PIN is typed as on a SIM card, a box per digit, and checked as soon as its last digit is
  // typed when the PC knows its length; a wrong one leaves the sheet open, emptied, for another try.
  function unlock() {
    return new Promise((resolve) => {
      let unlocked = false;
      const sheet = openSheet({ title: t('privacy.unlockTitle'), onClose: () => resolve(unlocked) });
      const length = app.raw.privacy?.pinLength || null;
      const note = h('p', { class: 'sheet-note', role: 'alert', hidden: true });
      const input = h('input', { class: 'pin-field', type: 'password', 'aria-label': t('privacy.pin') });
      let busy = false;
      const send = async () => {
        if (busy || !input.value) return;
        busy = true;
        const result = await api('unlock', { pin: input.value });
        busy = false;
        if (result.ok) {
          unlocked = true;
          sheet.close();
          await done();
          toast(t('phone.unlocked'));
          return;
        }
        note.textContent = result.error;
        note.hidden = false;
        input.value = '';
        boxes.repaint();
        input.focus();
      };
      const boxes = pinCells(input, { lengthOf: () => length, onFull: () => send() });
      sheet.body.append(h('form', {
        class: 'ask',
        onSubmit: (event) => {
          event.preventDefault();
          send();
        },
      },
      h('p', { class: 'sheet-text' }, t('phone.unlockText')),
      boxes,
      note,
      h('div', { class: 'sheet-actions' },
        button({ label: t('common.cancel'), onClick: () => sheet.close() }),
        h('button', { type: 'submit', class: 'btn primary' }, t('privacy.unlock')))));
      // At once, inside the tap that asked for it: an iPhone opens its keypad only then.
      input.focus();
    });
  }

  async function lock() {
    await act('lock');
    await done();
    toast(t('privacy.lockedAgain'));
  }

  return {
    favorite, category, tags, move, more, rename, setLocked, download, openOnPc, trash, folderMenu, labelMenu, newLabel, unlock, lock,
  };
}
