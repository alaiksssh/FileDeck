// The viewer of Office documents (1.9.0): a Word file as a page, an Excel file as its sheets, over the
// library. office.js reads them on the PC side. The HTML of a Word file is rebuilt here from a short list
// of tags and attributes: nothing in a document can run, load or link anywhere.
import { h, icon, button, call, toast } from './dom.js';
import { t } from './i18n.js';

const TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'DEL', 'SUP', 'SUB', 'BR',
  'UL', 'OL', 'LI', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'A', 'IMG', 'SPAN', 'BLOCKQUOTE', 'PRE', 'CODE', 'HR']);
const PICTURE = /^data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i;

/** A copy of the nodes of `from` with only the tags and attributes FileDeck allows. */
function rebuild(from, into) {
  for (const node of from.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      into.append(node.textContent);
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    // An unknown tag gives its text, not itself.
    if (!TAGS.has(node.tagName)) {
      if (!['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED'].includes(node.tagName)) rebuild(node, into);
      continue;
    }
    const el = document.createElement(node.tagName);
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') || '';
      if (!PICTURE.test(src)) continue;
      el.src = src;
      el.alt = node.getAttribute('alt') || '';
    } else if (node.tagName === 'A') {
      // A link shows where it goes; it is not followed.
      const href = node.getAttribute('href');
      if (href) el.title = href;
    } else if (node.tagName === 'TD' || node.tagName === 'TH') {
      for (const name of ['colspan', 'rowspan']) {
        const value = Number(node.getAttribute(name));
        if (Number.isInteger(value) && value > 1 && value < 1000) el.setAttribute(name, String(value));
      }
    }
    rebuild(node, el);
    into.append(el);
  }
  return into;
}

/** The page of a Word file, safe to show. */
export function safeDocument(html) {
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  return rebuild(parsed.body, h('article', { class: 'od-page' }));
}

const columnName = (index) => {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};

/** A sheet as a table with the letters of its columns and the numbers of its rows. */
function sheetTable(sheet) {
  const columns = sheet.rows.reduce((most, row) => Math.max(most, row.length), 0);
  const head = h('tr', {}, h('th', { class: 'row-head' }), ...Array.from({ length: columns }, (_, i) => h('th', {}, columnName(i))));
  const body = sheet.rows.map((row, r) => h('tr', {},
    h('td', { class: 'row-head' }, String(r + 1)),
    ...Array.from({ length: columns }, (_, c) => {
      const cell = row[c];
      return h('td', { class: cell?.number ? 'number' : null, title: cell && cell.text.length > 40 ? cell.text : null }, cell?.text ?? '');
    })));
  return h('table', { class: 'od-sheet' }, h('thead', {}, head), h('tbody', {}, ...body));
}

let open = false;

/** Shows a Word or Excel file of the library; resolves once closed. `app` gives openOutside. */
export async function viewOffice(clip, app) {
  if (open) return;
  open = true;
  const fullName = `${clip.name}.${clip.ext}`;
  const word = clip.ext.toLowerCase() === 'docx';
  let sheet = 0;
  let data = null;
  const body = h('div', { class: 'od-body' }, h('div', { class: 'od-error' }, t('editorText.loading')));
  const tabs = h('div', { class: 'od-tabs', hidden: true });
  const foot = h('span', {});
  const exportButton = button({
    icon: word ? 'filePdf' : 'table', label: word ? t('office.toPdf') : t('office.toCsv'), class: 'primary', disabled: true,
    onClick: () => exportIt(),
  });
  let close;
  const closed = new Promise((resolve) => { close = resolve; });
  const layer = h('div', { class: 'od-layer', role: 'dialog', 'aria-label': fullName },
    h('header', { class: 'te-head' },
      h('span', { class: 'te-file' }, icon(word ? 'fileDoc' : 'fileXls'),
        h('span', { class: 'te-names' }, h('b', {}, fullName), h('small', {}, clip.dir || ''))),
      h('span', { class: 'te-tools' },
        button({ icon: 'openWith', title: t('lib.openWith'), class: 'ghost', onClick: () => app.actions.openOutside(clip) }),
        exportButton,
        button({ icon: 'close', title: `${t('common.close')} (Esc)`, class: 'ghost', onClick: () => finish() }))),
    tabs,
    body,
    h('footer', { class: 'te-foot' }, foot));

  function showSheet(index) {
    sheet = index;
    const chosen = data.sheets[index];
    for (const [i, tab] of [...tabs.children].entries()) tab.classList.toggle('active', i === index);
    const cut = chosen.rowCount > chosen.rows.length || chosen.columnCount > (chosen.rows[0]?.length ?? 0);
    body.replaceChildren(chosen.rows.length ? sheetTable(chosen) : h('div', { class: 'od-error' }, t('office.emptySheet')));
    if (cut) body.append(h('p', { class: 'od-note' }, t('office.cut', { rows: data.shownRows, columns: data.shownColumns })));
    body.scrollTo(0, 0);
    foot.textContent = t('office.sheetSize', { rows: chosen.rowCount, columns: chosen.columnCount });
  }

  async function exportIt() {
    exportButton.disabled = true;
    const { ok, value } = await call('exportOffice', clip.id, { format: word ? 'pdf' : 'csv', sheet });
    exportButton.disabled = false;
    if (ok) toast(t('office.exported', { name: value.name }));
  }

  function finish() {
    removeEventListener('keydown', keys, true);
    layer.remove();
    open = false;
    close();
  }
  function keys(event) {
    if (!layer.isConnected || document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish();
    }
  }
  addEventListener('keydown', keys, true);
  layer.addEventListener('keydown', (event) => event.stopPropagation());
  document.body.append(layer);

  const { ok, value, error } = await window.bridge.readOffice(clip.id).then((result) => ({ ok: !result.error, ...result }));
  if (!layer.isConnected) return closed;
  if (!ok) {
    body.replaceChildren(h('div', { class: 'od-error' }, error));
    return closed;
  }
  data = value;
  exportButton.disabled = false;
  if (value.kind === 'doc') {
    body.replaceChildren(safeDocument(value.html));
    foot.textContent = t('office.wordNote');
  } else {
    const shown = value.sheets.map((one, i) => ({ one, i })).filter(({ one }) => !one.hidden);
    tabs.replaceChildren(...value.sheets.map((one, i) => h('button', {
      type: 'button', class: 'od-tab', hidden: one.hidden, onClick: () => showSheet(i),
    }, one.name)));
    tabs.hidden = shown.length < 2;
    showSheet(shown[0]?.i ?? 0);
  }
  return closed;
}
