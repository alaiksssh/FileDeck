// Small Word and Excel files written from their XML, for the tests of office.js and the checks: a page
// with a title, bold text, a list, a table and a link; a workbook with two sheets, shared and inline
// texts, numbers, a date, a percent, a formula, a hidden sheet and a gap between rows.
const JSZip = require('jszip');

const TYPES = (parts) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>${parts}</Types>`;

async function wordFile({ script = false } = {}) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', TYPES('<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'));
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/></Relationships>');
  const run = (text, bold = false) => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const para = (inner, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;
  const cell = (text) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`;
  const body = [
    para(run('Compte rendu de réunion'), 'Heading1'),
    para(run('Présents : ') + run('Alice et Bob', true)),
    para(run(script ? '&lt;script&gt;window.hacked = true&lt;/script&gt;' : 'Rien à signaler.')),
    para(`<w:hyperlink r:id="rId9">${run('un lien')}</w:hyperlink>`),
    `<w:tbl><w:tr>${cell('Tâche')}${cell('Qui')}</w:tr><w:tr>${cell('Budget')}${cell('Alice')}</w:tr></w:tbl>`,
  ].join('');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function excelFile() {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', TYPES('<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'));
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Budget" sheetId="1" r:id="rId1"/><sheet name="Caché" sheetId="2" state="hidden" r:id="rId2"/><sheet name="Notes; diverses" sheetId="3" r:id="rId3"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet3.xml"/></Relationships>`);
  zip.file('xl/sharedStrings.xml', `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<si><t>Poste</t></si><si><t>Montant</t></si><si><r><t>Loyer </t></r><r><rPr><b/></rPr><t>mensuel</t></r></si><si><t>Courses; "bio"</t></si></sst>`);
  zip.file('xl/styles.xml', `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts>
<cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="10"/></cellXfs></styleSheet>`);
  const sheet = (rows) => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  zip.file('xl/worksheets/sheet1.xml', sheet(`
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>Date</t></is></c></row>
<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>750.5</v></c><c r="C2" s="1"><v>46023</v></c></row>
<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>320</v></c><c r="D3" s="2"><v>0.25</v></c></row>
<row r="5"><c r="A5" t="str"><f>"Total"</f><v>Total</v></c><c r="B5"><f>SUM(B2:B3)</f><v>1070.5</v></c><c r="C5" t="b"><v>1</v></c></row>`));
  zip.file('xl/worksheets/sheet2.xml', sheet('<row r="1"><c r="A1" t="inlineStr"><is><t>secret</t></is></c></row>'));
  zip.file('xl/worksheets/sheet3.xml', sheet('<row r="2"><c r="B2" t="inlineStr"><is><t>Penser au gâteau</t></is></c></row>'));
  return zip.generateAsync({ type: 'nodebuffer' });
}

module.exports = { wordFile, excelFile };
