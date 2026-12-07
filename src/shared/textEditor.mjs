// The text editor of FileDeck (1.7.0), shared by the window and the phone page, as the file manager of
// a game server panel has one: a text or code file opens over the library, coloured by its language,
// with line numbers, a search (Ctrl+F) and Ctrl+S to save. It is a textarea over a coloured copy of its
// text: the browser does the typing, the selection and the keyboard of the phone, nothing else is
// needed. Each page gives it what differs: how to read and save the file (window bridge or HTTP), its
// dialogs, its icons and its words.
import { syntaxOf } from './fileTypes.mjs';

const COLOUR_LIMIT = 300e3; // Characters; past that the text stays plain, colouring it at each key would lag.
const STYLE = new URL('./textEditor.css', import.meta.url).href;

// The name of each language, shown under the text.
const SYNTAX_NAMES = {
  json: 'editorText.syntaxJson', yaml: 'editorText.syntaxYaml', ini: 'editorText.syntaxIni', xml: 'editorText.syntaxXml',
  markdown: 'editorText.syntaxMarkdown', log: 'editorText.syntaxLog', code: 'editorText.syntaxCode', plain: 'editorText.syntaxPlain',
};

const escape = (text) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const span = (kind, text) => `<span class="tk-${kind}">${escape(text)}</span>`;

const KEYWORDS = new Set(('if else for while do switch case break continue return function const let var class new this '
  + 'import export from default try catch finally throw async await yield of in typeof instanceof def elif lambda pass '
  + 'with as and or not is None True False null true false undefined public private protected static void int float '
  + 'double bool boolean string char long struct enum interface package extends implements fn mut pub use mod impl '
  + 'match local then end echo set goto call').split(' '));

/** Regular expressions with named groups, tried along each line: the first group that matched names the colour. */
const RULES = {
  json: /(?<key>"(?:[^"\\]|\\.)*"(?=\s*:))|(?<str>"(?:[^"\\]|\\.)*")|(?<num>-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(?<bool>\b(?:true|false|null)\b)|(?<com>\/\/.*$)/g,
  yaml: /(?<com>(?:^|\s)#.*$)|(?<key>^\s*(?:- )?[^\s#:'"][^:#]*?(?=:(?:\s|$)))|(?<str>"(?:[^"\\]|\\.)*"|'[^']*')|(?<bool>\b(?:true|false|yes|no|on|off|null)\b)|(?<num>-?\b\d+(?:\.\d+)?\b)/gi,
  ini: /(?<com>^\s*[#;!].*$)|(?<sec>^\s*\[[^\]]*\])|(?<key>^\s*[^=:#;\s][^=:]*?(?=\s*[=:]))|(?<str>"(?:[^"\\]|\\.)*"|'[^']*')|(?<bool>\b(?:true|false|yes|no|on|off)\b)|(?<num>-?\b\d+(?:\.\d+)?\b)/gi,
  xml: /(?<com><!--.*?-->)|(?<tag><\/?[\w:.-]+|\/?>)|(?<attr>\b[\w:.-]+(?==))|(?<str>"[^"]*"|'[^']*')/g,
  markdown: /(?<sec>^#{1,6} .*$)|(?<kw>\*\*[^*]+\*\*|__[^_]+__)|(?<str>`[^`]+`)|(?<attr>\[[^\]]*\]\([^)]*\))|(?<key>^\s*(?:[-*+]|\d+\.) )/g,
  log: /(?<err>\b(?:ERROR|SEVERE|FATAL|FAIL(?:ED|URE)?|Exception)\b.*$)|(?<warn>\b(?:WARN(?:ING)?)\b)|(?<num>\[?\b\d{1,4}[-/:.]\d{1,2}[-/:.]\d{1,4}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?)?\]?|\[?\b\d{1,2}:\d{2}:\d{2}\]?)|(?<key>\b(?:INFO|DEBUG|TRACE)\b)|(?<str>"[^"]*")/g,
  code: /(?<com>\/\/.*$|\/\*.*?\*\/|(?:^|\s)#(?![\w-]*[({]).*$|^\s*--.*$|^\s*(?:rem|::)\s.*$)|(?<str>"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)|(?<num>\b\d+(?:\.\d+)?\b)|(?<word>\b[A-Za-z_]\w*\b)/g,
};

/** The HTML of one line, coloured for `syntax`. */
export function colourLine(line, syntax) {
  const rule = RULES[syntax];
  if (!rule) return escape(line);
  let out = '';
  let at = 0;
  rule.lastIndex = 0;
  for (let match = rule.exec(line); match; match = rule.exec(line)) {
    if (!match[0]) {
      rule.lastIndex += 1;
      continue;
    }
    const [kind] = Object.entries(match.groups).find(([, value]) => value !== undefined) || [];
    let colour = kind;
    if (kind === 'word') colour = KEYWORDS.has(match[0]) ? 'kw' : '';
    out += escape(line.slice(at, match.index));
    out += colour ? span(colour, match[0]) : escape(match[0]);
    at = match.index + match[0].length;
  }
  return out + escape(line.slice(at));
}

/** The HTML of a whole text: plain past COLOUR_LIMIT. */
export function colour(text, syntax) {
  if (text.length > COLOUR_LIMIT) return escape(text);
  return text.split('\n').map((line) => colourLine(line, syntax)).join('\n');
}

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return el;
}

function addStyle() {
  if (document.querySelector(`link[href="${STYLE}"]`)) return;
  document.head.append(h('link', { rel: 'stylesheet', href: STYLE }));
}

/**
 * Opens the editor over the page and resolves once it is closed.
 * `file`: { name, ext, dir } of the clip. `io.read()` gives { text, encoding, eol, mtime };
 * `io.save(text, { encoding, eol, mtime, force })` gives { mtime } or { conflict: true }.
 * `ask.discard()` and `ask.overwrite()` resolve to true or false (the page's own dialogs).
 * `icon(name)` gives an icon element, `t(key, params)` a text, `toast(text, kind)` says something.
 * `onReady({ close })` gets a way to close it from outside (the back button of a phone): `close()`
 * resolves to whether it closed, as a text not saved asks first.
 */
export async function openTextEditor({ file, io, ask, icon, t, toast, className = '', onDownload = null, onReady = () => {} }) {
  addStyle();
  const syntax = syntaxOf(file.ext);
  const fullName = file.ext ? `${file.name}.${file.ext}` : file.name;
  let loaded = null;
  let saved = '';
  let saving = false;

  const area = h('textarea', {
    class: 'te-input', spellcheck: 'false', wrap: 'off', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off',
    'aria-label': fullName, readonly: true,
  });
  const painted = h('pre', { class: 'te-paint', 'aria-hidden': 'true' });
  const gutter = h('pre', { class: 'te-gutter', 'aria-hidden': 'true' });
  const status = h('span', { class: 'te-status' });
  const dot = h('span', { class: 'te-dirty', title: t('editorText.unsaved'), hidden: true });
  const saveButton = h('button', { type: 'button', class: 'btn primary te-save', disabled: true, onClick: () => save() },
    icon('save'), h('span', {}, t('editorText.save')));
  const findInput = h('input', { class: 'field te-find-input', type: 'search', placeholder: t('editorText.find'), spellcheck: 'false' });
  const findCount = h('span', { class: 'te-find-count' });
  const findBar = h('div', { class: 'te-find', hidden: true },
    icon('search'), findInput, findCount,
    h('button', { type: 'button', class: 'btn ghost icon-only', title: t('editorText.previous'), onClick: () => find(-1) }, icon('caretUp')),
    h('button', { type: 'button', class: 'btn ghost icon-only', title: t('editorText.next'), onClick: () => find(1) }, icon('caretDown')),
    h('button', { type: 'button', class: 'btn ghost icon-only', title: t('common.close'), onClick: () => closeFind() }, icon('close')));
  const body = h('div', { class: 'te-body' }, gutter, h('div', { class: 'te-scroll' }, painted, area));
  const layer = h('div', { class: `te-layer ${className}`, role: 'dialog', 'aria-label': fullName },
    h('header', { class: 'te-head' },
      h('span', { class: 'te-file' }, icon('fileText'),
        h('span', { class: 'te-names' }, h('b', {}, fullName, dot), h('small', { title: file.dir }, file.dir || ''))),
      h('span', { class: 'te-tools' },
        h('button', { type: 'button', class: 'btn ghost icon-only', title: `${t('editorText.find')} (Ctrl+F)`, onClick: () => openFind() }, icon('search')),
        onDownload && h('button', { type: 'button', class: 'btn ghost icon-only', title: t('editorText.download'), onClick: onDownload }, icon('download')),
        saveButton,
        h('button', { type: 'button', class: 'btn ghost icon-only te-close', title: `${t('common.close')} (Esc)`, onClick: () => close() }, icon('close')))),
    findBar,
    body,
    h('footer', { class: 'te-foot' }, status));
  document.body.append(layer);
  document.body.classList.add('text-editing');

  const dirty = () => Boolean(loaded) && area.value !== saved;
  function paint() {
    painted.innerHTML = `${colour(area.value, syntax)}\n`;
    const lines = area.value.split('\n').length;
    if (gutter.dataset.lines !== String(lines)) {
      gutter.dataset.lines = String(lines);
      gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n');
    }
    const changed = dirty();
    dot.hidden = !changed;
    saveButton.disabled = !changed || saving;
    if (loaded) {
      status.textContent = [t('editorText.lines', { count: lines }), loaded.encoding === 'utf8' ? 'UTF-8' : loaded.encoding === 'utf8bom' ? 'UTF-8 BOM'
        : loaded.encoding === 'utf16le' ? 'UTF-16' : 'ANSI', loaded.eol === 'crlf' ? 'CRLF' : 'LF', t(SYNTAX_NAMES[syntax])].join(' · ');
    }
  }
  // The coloured copy and the numbers move with the text.
  const scroller = body.querySelector('.te-scroll');
  area.addEventListener('scroll', () => {
    painted.style.transform = `translate(${-area.scrollLeft}px, ${-area.scrollTop}px)`;
    gutter.style.transform = `translateY(${-area.scrollTop}px)`;
  });
  let frame = 0;
  area.addEventListener('input', () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(paint);
  });

  // Tab indents (with the file's own way: a tab or spaces), instead of leaving the text.
  area.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !area.readOnly) {
      event.preventDefault();
      const unit = /^\t/m.test(area.value) ? '\t' : '  ';
      document.execCommand('insertText', false, unit);
    }
  });

  let done;
  const closed = new Promise((resolve) => { done = resolve; });

  async function close() {
    if (!layer.isConnected) return true;
    if (dirty() && !(await ask.discard())) return false;
    removeEventListener('keydown', keys, true);
    removeEventListener('beforeunload', leaving);
    layer.remove();
    if (!document.querySelector('.te-layer')) document.body.classList.remove('text-editing');
    done();
    return true;
  }

  async function save(force = false) {
    if (!dirty() || saving) return;
    saving = true;
    paint();
    const text = area.value;
    try {
      const result = await io.save(text, { encoding: loaded.encoding, eol: loaded.eol, mtime: loaded.mtime, force });
      if (result?.conflict) {
        saving = false;
        if (await ask.overwrite()) await save(true);
        else paint();
        return;
      }
      loaded.mtime = result.mtime;
      saved = text;
      toast(t('editorText.saved', { name: fullName }));
    } catch (error) {
      toast(error.message || String(error), 'error');
    } finally {
      saving = false;
      paint();
    }
  }

  // The search: Enter goes to the next place, Shift+Enter to the one before.
  const places = () => {
    const wanted = findInput.value.toLowerCase();
    if (!wanted) return [];
    const text = area.value.toLowerCase();
    const found = [];
    for (let at = text.indexOf(wanted); at >= 0 && found.length < 10000; at = text.indexOf(wanted, at + wanted.length)) found.push(at);
    return found;
  };
  function find(step) {
    const found = places();
    findCount.textContent = findInput.value ? t('editorText.found', { count: found.length }) : '';
    if (!found.length) return;
    const from = step > 0 ? area.selectionEnd : area.selectionStart;
    let index = step > 0 ? found.findIndex((at) => at >= from) : found.findLastIndex((at) => at < from);
    if (index < 0) index = step > 0 ? 0 : found.length - 1;
    const at = found[index];
    findCount.textContent = `${index + 1} / ${found.length}`;
    area.focus({ preventScroll: true });
    area.setSelectionRange(at, at + findInput.value.length);
    // The line found in the middle of the editor.
    const line = area.value.slice(0, at).split('\n').length - 1;
    const height = parseFloat(getComputedStyle(area).lineHeight) || 20;
    area.scrollTop = Math.max(0, line * height - area.clientHeight / 2);
    findInput.focus({ preventScroll: true });
  }
  function openFind() {
    findBar.hidden = false;
    const chosen = area.value.slice(area.selectionStart, area.selectionEnd);
    if (chosen && !chosen.includes('\n')) findInput.value = chosen;
    findInput.focus();
    findInput.select();
  }
  function closeFind() {
    findBar.hidden = true;
    findCount.textContent = '';
    area.focus();
  }
  findInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      find(event.shiftKey ? -1 : 1);
    }
  });
  findInput.addEventListener('input', () => {
    findCount.textContent = findInput.value ? t('editorText.found', { count: places().length }) : '';
  });

  // Caught before the page's own keys, wherever the focus is.
  function keys(event) {
    if (!layer.isConnected || layer !== [...document.querySelectorAll('.te-layer')].at(-1)) return;
    if (document.querySelector('.dialog-layer, .modal, .sheet-layer, dialog[open]')) return;
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      save();
    } else if (ctrl && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      event.stopPropagation();
      openFind();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!findBar.hidden && findBar.contains(document.activeElement)) closeFind();
      else close();
    }
  }
  addEventListener('keydown', keys, true);
  // Every other key belongs to the text: the library must not take Delete, the arrows or letters.
  layer.addEventListener('keydown', (event) => event.stopPropagation());
  const leaving = (event) => {
    if (!dirty()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  addEventListener('beforeunload', leaving);

  onReady({ close });
  status.textContent = t('editorText.loading');
  try {
    loaded = await io.read();
    saved = loaded.text;
    area.value = loaded.text;
    area.readOnly = false;
    paint();
    area.setSelectionRange(0, 0);
    // A phone would open its keyboard over the text at once: there, a tap starts the typing.
    if (!matchMedia('(pointer: coarse)').matches) area.focus({ preventScroll: true });
  } catch (error) {
    status.textContent = error.message || String(error);
    toast(error.message || String(error), 'error');
  }
  scroller.scrollTop = 0;
  return closed;
}
