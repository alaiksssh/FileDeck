// Office documents in FileDeck (1.9.0), without Office: a Word file (.docx) is read by mammoth (BSD-2)
// into plain HTML, an Excel file (.xlsx, .xlsm) by the small reader below (jszip and xmldom, MIT). The
// page shows them; a Word file can be written as a PDF next to it (Chromium prints it, scripts off),
// and a sheet as a CSV file. Older formats (.doc, .xls) and OpenDocument files are not read: they open
// in their Windows program.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { freeName } = require('./library');
const { t } = require('./i18n');

const FILE_LIMIT = 60 * 1024 * 1024; // Bytes of the file; a larger one would take the memory of the app.
// Rows and columns of a sheet sent to the page, which draws each cell; the CSV file has them all.
const SHOWN_ROWS = 2000;
const SHOWN_COLUMNS = 80;
const { officeKind } = require('../shared/fileTypes.mjs');

async function readFile(file) {
  const stat = await fs.promises.stat(file);
  if (stat.size > FILE_LIMIT) throw new Error(t('office.tooLarge', { size: Math.round(FILE_LIMIT / 1048576) }));
  return fs.promises.readFile(file);
}

/** The HTML of a Word file; pictures are inside it as data. */
async function wordToHtml(buffer) {
  const mammoth = require('mammoth');
  try {
    const { value } = await mammoth.convertToHtml({ buffer });
    return value;
  } catch {
    throw new Error(t('office.unreadable'));
  }
}

// ---- Excel ----

const elements = (node, name) => Array.from(node.getElementsByTagNameNS('*', name));
const first = (node, name) => elements(node, name)[0] || null;
const textOf = (node) => (node ? node.textContent : '');

/** "AB12" → column 27 (0 based) and row 11 (0 based). */
function cellPlace(ref) {
  const match = /^([A-Z]+)(\d+)$/i.exec(String(ref || ''));
  if (!match) return null;
  let column = 0;
  for (const letter of match[1].toUpperCase()) column = column * 26 + (letter.charCodeAt(0) - 64);
  return { column: column - 1, row: Number(match[2]) - 1 };
}

/** The name of column `index` (0 based): A, B, …, Z, AA… */
function columnName(index) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

// Number formats of Excel that are dates or times, by their built-in number.
const DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

/** Whether a number format written by hand shows a date or a time (letters outside quotes and brackets). */
function isDateFormat(code) {
  const bare = String(code).replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  return /[dmyhs]/i.test(bare) && !/^[#0.,%\s]*$/.test(bare);
}

/** Reads the workbook: { sheets: [{ name, rows: [[text]], rowCount, columnCount }] }, all rows or `limit`. */
async function readWorkbook(buffer, { language = 'fr', limit = { rows: SHOWN_ROWS, columns: SHOWN_COLUMNS } } = {}) {
  const JSZip = require('jszip');
  const { DOMParser } = require('@xmldom/xmldom');
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error(t('office.unreadable'));
  }
  const parse = async (name) => {
    const file = zip.file(name);
    if (!file) return null;
    return new DOMParser({ onError: () => {} }).parseFromString(await file.async('string'), 'text/xml');
  };
  const workbook = await parse('xl/workbook.xml');
  if (!workbook) throw new Error(t('office.unreadable'));
  const date1904 = ['1', 'true'].includes(first(workbook, 'workbookPr')?.getAttribute('date1904'));

  // Where each sheet is.
  const rels = await parse('xl/_rels/workbook.xml.rels');
  const targets = new Map(rels ? elements(rels, 'Relationship').map((rel) => [rel.getAttribute('Id'), rel.getAttribute('Target')]) : []);
  // Words written once and shared by the cells.
  const sharedDoc = await parse('xl/sharedStrings.xml');
  const shared = sharedDoc ? elements(sharedDoc, 'si').map((si) => elements(si, 't')
    .filter((node) => node.parentNode?.localName !== 'rPh').map(textOf).join('')) : [];
  // Which cell styles are dates or percents.
  const stylesDoc = await parse('xl/styles.xml');
  const custom = new Map(stylesDoc ? elements(stylesDoc, 'numFmt').map((f) => [Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode')]) : []);
  const cellXfs = stylesDoc ? first(stylesDoc, 'cellXfs') : null;
  const looks = cellXfs ? elements(cellXfs, 'xf').filter((xf) => xf.parentNode === cellXfs).map((xf) => {
    const id = Number(xf.getAttribute('numFmtId') || 0);
    const code = custom.get(id) || '';
    if (DATE_FORMATS.has(id) || (code && isDateFormat(code))) return /[hs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) || [18, 19, 20, 21, 22, 45, 46, 47].includes(id) ? 'datetime' : 'date';
    if ([9, 10].includes(id) || code.includes('%')) return 'percent';
    return '';
  }) : [];

  const numbers = new Intl.NumberFormat(language, { maximumFractionDigits: 10, useGrouping: false });
  const percents = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 4 });
  const dates = new Intl.DateTimeFormat(language, { dateStyle: 'short', timeZone: 'UTC' });
  const times = new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });
  const show = (raw, look) => {
    const value = Number(raw);
    if (!Number.isFinite(value)) return raw;
    if (look === 'date' || look === 'datetime') {
      const when = new Date(Math.round((value - 25569 + (date1904 ? 1462 : 0)) * 86400000));
      if (!Number.isNaN(when.getTime())) return (look === 'datetime' && value % 1 ? times : dates).format(when);
    }
    if (look === 'percent') return percents.format(value);
    return numbers.format(value);
  };

  const sheets = [];
  for (const sheet of elements(workbook, 'sheet')) {
    const id = sheet.getAttribute('r:id') || sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    let target = targets.get(id);
    if (!target) continue;
    target = target.startsWith('/') ? target.slice(1) : path.posix.join('xl', target);
    const doc = await parse(target);
    if (!doc) continue;
    const rows = [];
    let rowCount = 0;
    let columnCount = 0;
    for (const row of elements(doc, 'row')) {
      for (const cell of elements(row, 'c')) {
        const place = cellPlace(cell.getAttribute('r'));
        if (!place) continue;
        const type = cell.getAttribute('t') || 'n';
        let text;
        if (type === 's') text = shared[Number(textOf(first(cell, 'v')))] ?? '';
        else if (type === 'inlineStr') text = elements(cell, 't').map(textOf).join('');
        else if (type === 'b') text = textOf(first(cell, 'v')) === '1' ? t('office.true') : t('office.false');
        else if (type === 'str' || type === 'e') text = textOf(first(cell, 'v'));
        else {
          const raw = textOf(first(cell, 'v'));
          text = raw === '' ? '' : show(raw, looks[Number(cell.getAttribute('s') || 0)] || '');
        }
        if (text === '') continue;
        rowCount = Math.max(rowCount, place.row + 1);
        columnCount = Math.max(columnCount, place.column + 1);
        if (place.row >= limit.rows || place.column >= limit.columns) continue;
        (rows[place.row] ||= [])[place.column] = { text, number: type === 'n' };
      }
    }
    // Rows without a cell are empty lines, kept so that the numbers match those of Excel.
    const shownRows = Math.min(rowCount, limit.rows);
    const shownColumns = Math.min(columnCount, limit.columns);
    const grid = Array.from({ length: shownRows }, (_, r) => Array.from({ length: shownColumns }, (__, c) => rows[r]?.[c] || null));
    sheets.push({ name: sheet.getAttribute('name') || `${sheets.length + 1}`, hidden: sheet.getAttribute('state') === 'hidden', rows: grid, rowCount, columnCount });
  }
  if (!sheets.length) throw new Error(t('office.unreadable'));
  return { sheets };
}

/** A sheet as CSV text, as Excel writes it in French: ";" between cells, quotes where needed. */
function sheetToCsv(sheet, separator = ';') {
  const quote = (text) => (/["\r\n]/.test(text) || text.includes(separator) ? `"${text.replace(/"/g, '""')}"` : text);
  return sheet.rows.map((row) => row.map((cell) => (cell ? quote(cell.text) : '')).join(separator).replace(new RegExp(`${separator === ';' ? ';' : ','}+$`), '')).join('\r\n');
}

// ---- What the window asks ----

class Office {
  constructor({ library, language }) {
    Object.assign(this, { library, language });
  }

  check(clip) {
    const kind = officeKind(clip?.ext);
    if (!clip || clip.kind !== 'file' || !kind) throw new Error(t('office.notOffice'));
    return kind;
  }

  /** { kind: 'doc', html } or { kind: 'sheet', sheets }. */
  async read(clip) {
    const kind = this.check(clip);
    const buffer = await readFile(clip.path);
    if (kind === 'doc') return { kind, html: await wordToHtml(buffer) };
    return { kind, ...(await readWorkbook(buffer, { language: this.language() })), shownRows: SHOWN_ROWS, shownColumns: SHOWN_COLUMNS };
  }

  /** Writes a PDF of a Word file, or a CSV of a sheet, next to it. Returns { path, name }. */
  async export(clip, { format, sheet = 0 } = {}) {
    const kind = this.check(clip);
    const dir = path.dirname(clip.path);
    if (kind === 'doc' && format === 'pdf') {
      const bytes = await printToPdf(await wordToHtml(await readFile(clip.path)), clip.name);
      return this.write(freeName(dir, clip.name, '.pdf'), bytes, (back) => back.subarray(0, 5).toString('latin1') === '%PDF-');
    }
    if (kind === 'sheet' && format === 'csv') {
      const { sheets } = await readWorkbook(await readFile(clip.path), { language: this.language(), limit: { rows: Infinity, columns: Infinity } });
      const chosen = sheets[Number(sheet)] || sheets[0];
      const name = sheets.length > 1 ? `${clip.name} - ${chosen.name.replace(/[<>:"/\\|?*]/g, '_')}` : clip.name;
      // A mark at the start tells Excel the text is UTF-8, so accents stay right.
      const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(sheetToCsv(chosen), 'utf8')]);
      return this.write(freeName(dir, name, '.csv'), bytes, () => true);
    }
    throw new Error(t('office.notOffice'));
  }

  /** Written without replacing anything, then read back whole: this PC can flip bits in memory. */
  async write(file, bytes, valid) {
    await fs.promises.writeFile(file, bytes, { flag: 'wx' });
    const back = await fs.promises.readFile(file);
    if (!back.equals(bytes) || !valid(back)) {
      await fs.promises.rm(file, { force: true });
      throw new Error(t('job.copyFailed'));
    }
    this.library.schedule(200);
    return { path: file, name: path.basename(file) };
  }
}

/** The PDF of an HTML body, printed by a hidden window that runs no script and loads nothing. */
async function printToPdf(body, title) {
  const { BrowserWindow } = require('electron');
  const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escape(title)}</title><style>
body { margin: 0; color: #1a1a1a; font: 11pt/1.5 Calibri, "Segoe UI", Arial, sans-serif; overflow-wrap: anywhere; }
h1, h2, h3, h4 { color: #1f3864; line-height: 1.25; margin: 1em 0 .4em; break-after: avoid; }
h1 { font-size: 20pt; } h2 { font-size: 16pt; } h3 { font-size: 13pt; }
p { margin: 0 0 .6em; } img { max-width: 100%; } table { border-collapse: collapse; margin: .5em 0 1em; }
td, th { border: 1px solid #b7b7b7; padding: 3px 7px; vertical-align: top; } tr { break-inside: avoid; }
a { color: #1d4ed8; }
</style></head><body>${body}</body></html>`;
  const temp = path.join(os.tmpdir(), `filedeck-print-${process.pid}-${Date.now()}.html`);
  await fs.promises.writeFile(temp, html, 'utf8');
  const win = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, images: true, offscreen: false } });
  // Nothing the document holds may leave the window.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  try {
    await win.loadFile(temp);
    return await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'default' } });
  } finally {
    win.destroy();
    fs.promises.rm(temp, { force: true }).catch(() => {});
  }
}

module.exports = { Office, officeKind, readWorkbook, sheetToCsv, cellPlace, columnName, isDateFormat };
