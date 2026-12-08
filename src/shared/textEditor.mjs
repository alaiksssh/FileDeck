// The text editor of FileDeck (1.7.0), shared by the window and the phone page, as the file manager of
// a game server panel has one: a text or code file opens over the library, coloured by its language,
// with line numbers, a search (Ctrl+F) and Ctrl+S to save. It is a textarea over a coloured copy of its
// text: the browser does the typing, the selection and the keyboard of the phone, nothing else is
// needed. Each page gives it what differs: how to read and save the file (window bridge or HTTP), its
// dialogs, its icons and its words.
import { syntaxOf } from './fileTypes.mjs';
import { markdownToHtml } from './markdown.mjs';

const COLOUR_LIMIT = 300e3; // Characters; past that the text stays plain, colouring it at each key would lag.
const STYLE = new URL('./textEditor.css', import.meta.url).href;

// The name of each language, shown under the text.
const SYNTAX_NAMES = {
  json: 'editorText.syntaxJson', yaml: 'editorText.syntaxYaml', ini: 'editorText.syntaxIni', xml: 'editorText.syntaxXml',
  markdown: 'editorText.syntaxMarkdown', log: 'editorText.syntaxLog', code: 'editorText.syntaxCode', plain: 'editorText.syntaxPlain',
  css: 'editorText.syntaxCss', sql: 'editorText.syntaxSql', shell: 'editorText.syntaxShell', csv: 'editorText.syntaxCsv',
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
  // 1.9.0: style sheets, SQL, and the scripts of Windows and Linux.
  css: /(?<com>\/\*.*?\*\/|^\s*\/\/.*$)|(?<str>"[^"]*"|'[^']*')|(?<sec>@[\w-]+)|(?<key>^\s*[\w-]+(?=\s*:(?!:)[^{]*$))|(?<num>#[0-9a-fA-F]{3,8}\b|-?\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|fr|ch)?\b)|(?<tag>[.#][A-Za-z_][\w-]*|::?[\w-]+|\$[\w-]+)/g,
  sql: /(?<com>--.*$|\/\*.*?\*\/|^\s*#.*$)|(?<str>'(?:[^']|'')*'|"[^"]*"|`[^`]*`)|(?<num>\b\d+(?:\.\d+)?\b)|(?<kw>\b(?:select|from|where|insert|into|values|update|set|delete|create|table|view|drop|alter|add|column|index|join|left|right|inner|outer|cross|on|and|or|not|null|is|in|as|order|by|group|having|limit|offset|distinct|primary|key|foreign|references|default|unique|union|all|case|when|then|else|end|begin|commit|rollback|transaction|exists|like|between|asc|desc|if|replace|with|returning|int|integer|bigint|varchar|char|text|date|datetime|timestamp|boolean|bool|real|float|double|decimal|serial|auto_increment|true|false)\b)/gi,
  shell: /(?<com>^\s*(?:rem\b|::).*$|(?:^|\s)#.*$)|(?<str>"(?:[^"\\`]|[\\`].)*"|'[^']*')|(?<attr>\$\{?[\w:]+\}?|%~?[\w]+%?|![\w]+!)|(?<num>\b\d+\b)|(?<word>\b[A-Za-z_][\w-]*\b)/gi,
};

// Words of the scripts, compared in small letters: batch files are often written in capitals.
const SHELL_WORDS = new Set(('if then fi else elif for do done while until case esac function return exit echo set setlocal '
  + 'endlocal goto call shift in not exist defined errorlevel param foreach switch try catch finally begin process end '
  + 'export local readonly source alias cd pushd popd start pause').split(' '));
// The colours of the columns of a table, one after the other.
const COLUMN_COLOURS = ['key', 'str', 'num', 'bool', 'sec', 'tag'];

/** The HTML of a line of a CSV table: each column its colour, quoted separators kept in their cell. */
function colourColumns(line) {
  const separator = line.includes('\t') ? '\t' : (line.split(';').length > line.split(',').length ? ';' : ',');
  let out = '';
  let column = 0;
  let cell = '';
  let quoted = false;
  const close = (end) => {
    out += span(COLUMN_COLOURS[column % COLUMN_COLOURS.length], cell) + (end ? escape(end) : '');
    cell = '';
    column += 1;
  };
  for (const char of line) {
    if (char === '"') quoted = !quoted;
    if (char === separator && !quoted) close(char);
    else cell += char;
  }
  if (cell) close('');
  return out;
}

/** The HTML of one line, coloured for `syntax`. */
export function colourLine(line, syntax) {
  if (syntax === 'csv') return colourColumns(line);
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
    if (kind === 'word') colour = (syntax === 'shell' ? SHELL_WORDS.has(match[0].toLowerCase()) : KEYWORDS.has(match[0])) ? 'kw' : '';
    out += escape(line.slice(at, match.index));
    out += colour ? span(colour, match[0]) : escape(match[0]);
    at = match.index + match[0].length;
  }
  return out + escape(line.slice(at));
}

/** One step of indent in this text: a tab if its lines start with tabs, else its smallest indent of spaces. */
export function indentUnit(text, syntax = 'plain') {
  if (/^\t/m.test(text)) return '\t';
  let smallest = 0;
  for (const [, spaces] of text.matchAll(/^( +)\S/gm)) {
    if (spaces.length >= 2 && (!smallest || spaces.length < smallest)) smallest = spaces.length;
    if (smallest === 2) break;
  }
  if (smallest) return ' '.repeat(Math.min(8, smallest));
  return ['code', 'css', 'sql', 'shell'].includes(syntax) ? '    ' : '  ';
}

/** The lines of `block` one step less indented. */
export function outdent(block, unit) {
  const width = unit === '\t' ? 4 : unit.length;
  return block.replace(/^(\t| {1,8})/gm, (lead) => (lead === '\t' ? '' : lead.slice(Math.min(lead.length, width))));
}

/**
 * What Enter writes after the new line, from the line before the caret: { text } (its indent, one step
 * more after an opening bracket, the next item of a Markdown list), { clear: true } on an empty list item,
 * or null to let the browser do it (no indent to keep).
 */
export function continuation(before, syntax, unit) {
  const indent = before.match(/^[ \t]*/)[0];
  if (syntax === 'markdown') {
    const item = before.match(/^(\s*)([-*+]|(\d+)([.)]))\s+(\[[ xX]\]\s+)?(.*)$/);
    if (item) {
      if (!item[6].trim()) return { clear: true };
      const bullet = item[3] ? `${Number(item[3]) + 1}${item[4]}` : item[2];
      return { text: `${item[1]}${bullet} ${item[5] ? '[ ] ' : ''}` };
    }
  }
  const opens = /[{[(]\s*$/.test(before) || (['yaml', 'code'].includes(syntax) && /:\s*$/.test(before) && !/^\s*(?:#|\/\/)/.test(before));
  if (opens && syntax !== 'plain' && syntax !== 'markdown' && syntax !== 'log') return { text: indent + unit };
  return indent ? { text: indent } : null;
}

/** Where `wanted` is in `text`: the starts of each place, up to `limit`. */
export function findAll(text, wanted, matchCase = false, limit = 10000) {
  if (!wanted) return [];
  const haystack = matchCase ? text : text.toLowerCase();
  const needle = matchCase ? wanted : wanted.toLowerCase();
  const found = [];
  for (let at = haystack.indexOf(needle); at >= 0 && found.length < limit; at = haystack.indexOf(needle, at + needle.length)) found.push(at);
  return found;
}

/** `text` with every place of `wanted` replaced: { text, count }. */
export function replaceEvery(text, wanted, replacement, matchCase = false) {
  const places = findAll(text, wanted, matchCase, Infinity);
  let out = '';
  let at = 0;
  for (const place of places) {
    out += text.slice(at, place) + replacement;
    at = place + wanted.length;
  }
  return { text: out + text.slice(at), count: places.length };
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
  // 1.9.0: the case of letters may count, and what is found may be replaced (Ctrl+H).
  let matchCase = false;
  const caseButton = h('button', {
    type: 'button', class: 'btn ghost icon-only te-case', title: t('editorText.matchCase'), 'aria-pressed': 'false',
    onClick: () => {
      matchCase = !matchCase;
      caseButton.setAttribute('aria-pressed', String(matchCase));
      caseButton.classList.toggle('active', matchCase);
      countPlaces();
    },
  }, 'Aa');
  const replaceInput = h('input', { class: 'field te-replace-input', type: 'text', placeholder: t('editorText.replaceWith'), spellcheck: 'false' });
  const replaceRow = h('div', { class: 'te-replace', hidden: true },
    icon('replace'), replaceInput,
    h('button', { type: 'button', class: 'btn ghost te-replace-one', onClick: () => replaceOne() }, t('editorText.replace')),
    h('button', { type: 'button', class: 'btn ghost te-replace-all', onClick: () => replaceAll() }, t('editorText.replaceAll')));
  const findBar = h('div', { class: 'te-find-box', hidden: true },
    h('div', { class: 'te-find' },
      icon('search'), findInput, findCount, caseButton,
      h('button', { type: 'button', class: 'btn ghost icon-only', title: t('editorText.previous'), onClick: () => find(-1) }, icon('caretUp')),
      h('button', { type: 'button', class: 'btn ghost icon-only', title: t('editorText.next'), onClick: () => find(1) }, icon('caretDown')),
      h('button', { type: 'button', class: 'btn ghost icon-only', title: `${t('editorText.replace')} (Ctrl+H)`, onClick: () => openFind(replaceRow.hidden) }, icon('replace')),
      h('button', { type: 'button', class: 'btn ghost icon-only', title: t('common.close'), onClick: () => closeFind() }, icon('close'))),
    replaceRow);
  // A Markdown file can be read as it will look, beside its text (or instead of it on a phone).
  const preview = syntax === 'markdown' ? h('div', { class: 'te-preview', hidden: true }) : null;
  const previewButton = preview && h('button', {
    type: 'button', class: 'btn ghost icon-only te-preview-button', title: `${t('editorText.preview')} (Ctrl+Shift+V)`, onClick: () => togglePreview(),
  }, icon('eye'));
  const body = h('div', { class: 'te-body' }, gutter, h('div', { class: 'te-scroll' }, painted, area), preview);
  const layer = h('div', { class: `te-layer ${className}`, role: 'dialog', 'aria-label': fullName },
    h('header', { class: 'te-head' },
      h('span', { class: 'te-file' }, icon('fileText'),
        h('span', { class: 'te-names' }, h('b', {}, fullName, dot), h('small', { title: file.dir }, file.dir || ''))),
      h('span', { class: 'te-tools' },
        previewButton,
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
    if (preview && !preview.hidden) preview.innerHTML = markdownToHtml(area.value);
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

  // Tab indents (with the file's own way: a tab or spaces), instead of leaving the text; on several lines
  // it indents them all, and Shift+Tab takes one step back. Enter keeps the indent of the line (one more
  // after an opening bracket), and in Markdown goes on with the list. execCommand keeps Ctrl+Z working.
  area.addEventListener('keydown', (event) => {
    if (area.readOnly || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    if (event.key === 'Tab') {
      event.preventDefault();
      const unit = indentUnit(area.value, syntax);
      const { selectionStart: start, selectionEnd: end, value } = area;
      if (!event.shiftKey && !value.slice(start, end).includes('\n')) {
        document.execCommand('insertText', false, unit);
        return;
      }
      const from = value.lastIndexOf('\n', start - 1) + 1;
      // A selection ending at the start of a line leaves that line alone.
      const to = end > start && value[end - 1] === '\n' ? end - 1 : end;
      const block = value.slice(from, to);
      const changedBlock = event.shiftKey ? outdent(block, unit) : block.replace(/^/gm, unit);
      if (changedBlock === block) return;
      area.setSelectionRange(from, to);
      document.execCommand('insertText', false, changedBlock);
      area.setSelectionRange(from, from + changedBlock.length);
    } else if (event.key === 'Enter' && !event.shiftKey) {
      const { selectionStart: start, selectionEnd: end, value } = area;
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const before = value.slice(lineStart, start);
      const next = continuation(before, syntax, indentUnit(value, syntax));
      if (next === null) return;
      event.preventDefault();
      if (next.clear) {
        // Enter on an empty list item ends the list.
        area.setSelectionRange(lineStart, end);
        document.execCommand('delete');
        return;
      }
      document.execCommand('insertText', false, `\n${next.text}`);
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
  const places = () => findAll(area.value, findInput.value, matchCase);
  const countPlaces = () => {
    findCount.textContent = findInput.value ? t('editorText.found', { count: places().length }) : '';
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
  function openFind(withReplace = false) {
    findBar.hidden = false;
    replaceRow.hidden = !withReplace || area.readOnly;
    const chosen = area.value.slice(area.selectionStart, area.selectionEnd);
    if (chosen && !chosen.includes('\n')) findInput.value = chosen;
    findInput.focus();
    findInput.select();
    countPlaces();
  }
  function closeFind() {
    findBar.hidden = true;
    replaceRow.hidden = true;
    findCount.textContent = '';
    area.focus();
  }
  // The place selected is replaced, then the next one is selected.
  function replaceOne() {
    const wanted = findInput.value;
    if (!wanted || area.readOnly) return;
    const chosen = area.value.slice(area.selectionStart, area.selectionEnd);
    const same = matchCase ? chosen === wanted : chosen.toLowerCase() === wanted.toLowerCase();
    if (same) {
      area.focus({ preventScroll: true });
      document.execCommand('insertText', false, replaceInput.value);
      paint();
    }
    find(1);
    replaceInput.focus({ preventScroll: true });
  }
  function replaceAll() {
    const wanted = findInput.value;
    if (!wanted || area.readOnly) return;
    const found = findAll(area.value, wanted, matchCase, Infinity);
    if (!found.length) {
      findCount.textContent = t('editorText.found', { count: 0 });
      return;
    }
    // One step from the first place to the end of the last: Ctrl+Z gives it back at once. Only that span
    // is written, as Chromium's redo of a whole text replaced loses its first line.
    const from = found[0];
    const to = found.at(-1) + wanted.length;
    const { text, count } = replaceEvery(area.value.slice(from, to), wanted, replaceInput.value, matchCase);
    const top = area.scrollTop;
    area.focus({ preventScroll: true });
    area.setSelectionRange(from, to);
    document.execCommand('insertText', false, text);
    area.setSelectionRange(from, from);
    area.scrollTop = top;
    paint();
    toast(t('editorText.replaced', { count }));
    countPlaces();
  }
  function togglePreview(show = preview.hidden) {
    preview.hidden = !show;
    layer.classList.toggle('previewing', show);
    previewButton.classList.toggle('active', show);
    paint();
  }
  // Clicks on links of the preview go nowhere: they only show their address.
  preview?.addEventListener('click', (event) => {
    if (event.target.closest('a')) event.preventDefault();
  });
  findInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      find(event.shiftKey ? -1 : 1);
    }
  });
  findInput.addEventListener('input', countPlaces);
  replaceInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) replaceAll();
      else replaceOne();
    }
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
    } else if (ctrl && event.key.toLowerCase() === 'h') {
      event.preventDefault();
      event.stopPropagation();
      openFind(true);
    } else if (ctrl && event.shiftKey && event.key.toLowerCase() === 'v' && preview) {
      event.preventDefault();
      event.stopPropagation();
      togglePreview();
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
