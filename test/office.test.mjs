import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readWorkbook, sheetToCsv, cellPlace, columnName, isDateFormat, officeKind } = require('../src/main/office.js');
const { wordFile, excelFile } = require('./officeFiles.cjs');

test('cells are placed by their names', () => {
  assert.deepEqual(cellPlace('A1'), { column: 0, row: 0 });
  assert.deepEqual(cellPlace('AB12'), { column: 27, row: 11 });
  assert.equal(columnName(0), 'A');
  assert.equal(columnName(27), 'AB');
  assert.equal(columnName(701), 'ZZ');
  assert.equal(cellPlace('nope'), null);
});

test('number formats that are dates', () => {
  assert.equal(isDateFormat('dd/mm/yyyy'), true);
  assert.equal(isDateFormat('[h]:mm'), true);
  assert.equal(isDateFormat('#,##0.00'), false);
  assert.equal(isDateFormat('"Day" 0'), false);
  assert.equal(officeKind('XLSX'), 'sheet');
  assert.equal(officeKind('doc'), null);
});

test('an Excel workbook is read with its sheets, texts, numbers, dates and gaps', async () => {
  const { sheets } = await readWorkbook(await excelFile(), { language: 'fr' });
  assert.deepEqual(sheets.map((sheet) => [sheet.name, sheet.hidden]), [['Budget', false], ['Caché', true], ['Notes; diverses', false]]);
  const [budget] = sheets;
  // French puts a narrow no-break space before %: compared as a space.
  const texts = budget.rows.map((row) => row.map((cell) => (cell?.text ?? '').replace(/[\u00a0\u202f]/g, ' ')));
  assert.deepEqual(texts[0], ['Poste', 'Montant', 'Date', '']);
  assert.deepEqual(texts[1], ['Loyer mensuel', '750,5', '01/01/2026', '']);
  assert.deepEqual(texts[2], ['Courses; "bio"', '320', '', '25 %']);
  assert.deepEqual(texts[3], ['', '', '', ''], 'the empty row 4 is kept');
  assert.deepEqual(texts[4].slice(0, 2), ['Total', '1070,5']);
  assert.ok(['VRAI', 'TRUE'].includes(texts[4][2]), 'a yes or no cell, in the language of the run');
  assert.equal(budget.rowCount, 5);
  assert.equal(budget.columnCount, 4);
  assert.equal(budget.rows[1][1].number, true);
  assert.deepEqual(sheets[2].rows[1], [null, { text: 'Penser au gâteau', number: false }]);
});

test('a workbook too large for the page is cut, its counts kept', async () => {
  const { sheets } = await readWorkbook(await excelFile(), { language: 'en', limit: { rows: 2, columns: 2 } });
  assert.equal(sheets[0].rows.length, 2);
  assert.equal(sheets[0].rows[0].length, 2);
  assert.equal(sheets[0].rowCount, 5);
  assert.equal(sheets[0].rows[1][1].text, '750.5');
});

test('a sheet as CSV quotes what must be', async () => {
  const { sheets } = await readWorkbook(await excelFile(), { language: 'fr', limit: { rows: Infinity, columns: Infinity } });
  const csv = sheetToCsv(sheets[0]).replace(/[\u00a0\u202f]/g, ' ').split('\r\n');
  assert.equal(csv[0], 'Poste;Montant;Date');
  assert.equal(csv[2], '"Courses; ""bio""";320;;25 %');
  assert.equal(csv[3], '');
});

test('what is not a workbook is refused', async () => {
  await assert.rejects(readWorkbook(Buffer.from('not a zip')));
  await assert.rejects(readWorkbook(await wordFile()));
});

test('a Word file becomes plain HTML', async () => {
  const mammoth = require('mammoth');
  const { value } = await mammoth.convertToHtml({ buffer: await wordFile({ script: true }) });
  assert.match(value, /<h1>Compte rendu de réunion<\/h1>/);
  assert.match(value, /<strong>Alice et Bob<\/strong>/);
  assert.match(value, /&lt;script&gt;/);
  assert.match(value, /<table>/);
});
