import { call, remember, store } from './dom.js';
import { createActions } from './actions.js';
import { Library } from './library.js';
import { Viewer } from './viewer.js';
import { Editor } from './editor.js';
import { applyTheme } from './themes.js';
import { openWelcome } from './welcome.js';
import { installTooltips } from './tooltip.js';
import { createStatus } from './status.js';
import { openPalette } from './palette.js';
import { announceUpdate } from './update.js';

const listeners = new Set();

const app = {
  // `rawState` is what the main process sends; `state` leaves hidden things out unless they are shown.
  state: { clips: [], folders: [], tree: [], scanned: false },
  rawState: { clips: [], folders: [], tree: [], scanned: false },
  showHidden: Boolean(remember('showHidden', false)),

  setShowHidden(on) {
    this.showHidden = on;
    store('showHidden', on);
    receive(this.rawState);
  },

  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  clip(id) {
    return this.state.clips.find((clip) => clip.id === id);
  },

  /** A double-click shows the file alone; a video starts playing at once, from `start` if given. */
  openClip(id, order, start = 0, options = {}) {
    const clip = this.clip(id);
    if (!clip || clip.busy || !clip.key || (clip.broken && clip.kind !== 'image')) return;
    library.stopPreview();
    viewer.open(clip, order, start, options);
  },

  closeViewer() {
    if (!editor.clip) library.focusCard(viewer.lastId);
  },

  /** The editor takes the place of the library, for a video only. `order` is the list it is in. */
  editClip(id, order = [id]) {
    const clip = this.clip(id);
    if (!clip || clip.kind !== 'video' || clip.busy || clip.broken || !clip.key) return;
    if (viewer.on) viewer.close();
    library.stopPreview();
    library.root.hidden = true;
    editor.open(clip, order.filter((other) => this.clip(other)?.kind === 'video'), { play: false });
  },

  /** Back from the editor to the library, on the card of the file that was edited. */
  closeClip() {
    const id = editor.clip?.id;
    editor.close();
    this.status.set('hint', '');
    library.root.hidden = false;
    library.render();
    if (id) library.focusCard(id);
  },
};

app.actions = createActions(app);
app.status = createStatus(app, document.querySelector('#status'));
const library = new Library(document.querySelector('#library'), app);
const viewer = new Viewer(document.querySelector('#viewer'), app);
// For the command palette, which reaches both.
app.library = library;
app.viewer = viewer;
const editor = new Editor(document.querySelector('#editor'), app);
app.editor = editor;

/** Hidden files, and hidden folders with everything in them, are left out unless the user shows them. */
function visibleState(state) {
  if (app.showHidden) return state;
  const prune = (node) => (node.hidden ? null : { ...node, children: node.children.map(prune).filter(Boolean) });
  return {
    ...state,
    clips: state.clips.filter((clip) => !clip.hidden && !clip.inHidden),
    tree: state.tree.map(prune).filter(Boolean),
  };
}

function receive(state) {
  if (state.theme !== app.state.theme || state.accent !== app.state.accent) applyTheme(state.theme, state.accent);
  const lockedNow = app.rawState.privacy?.unlocked && !state.privacy?.unlocked;
  app.rawState = state;
  app.state = visibleState(state);
  // Locking again takes a locked file off the screen too.
  if (lockedNow && viewer.on && !state.clips.some((clip) => clip.id === viewer.clip.id)) viewer.close();
  for (const listener of [...listeners]) listener();
  announceUpdate(app);
}

installTooltips();
window.bridge.onChanged(receive);
// The small window over the other programs sends its file back into the app, where it was.
window.bridge.onFromPip(({ id, time }) => {
  if (viewer.on) viewer.close();
  app.openClip(id, library.viewableIds(), time);
});
const initial = await call('state');
if (initial.ok) receive(initial.value);
// Over the library, which fills in behind it while the files are read.
if (initial.ok && initial.value.welcome) openWelcome(app);

addEventListener('keydown', (event) => {
  if (viewer.on) {
    viewer.key(event);
    return;
  }
  // In the editor, F11 shows the video alone over the screen, or leaves it.
  if (editor.clip && event.key === 'F11' && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    event.preventDefault();
    if (!document.querySelector('dialog[open]')) editor.setVideoOnly(!editor.videoOnly);
    return;
  }
  if (document.querySelector('dialog[open], .menu')) return;
  if (event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    openPalette(app);
    return;
  }
  if (editor.clip) editor.key(event);
  else library.key(event);
});
// The montage is saved as it changes; the last change is written before the page goes.
addEventListener('beforeunload', () => editor.flush());

// A file dropped on the window must not replace the app.
for (const type of ['dragover', 'drop']) addEventListener(type, (event) => event.preventDefault());
