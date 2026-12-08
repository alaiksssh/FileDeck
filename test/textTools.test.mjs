import test from 'node:test';
import assert from 'node:assert/strict';
import { indentUnit, outdent, continuation, findAll, replaceEvery, colourLine } from '../src/shared/textEditor.mjs';
import { markdownToHtml } from '../src/shared/markdown.mjs';
import { syntaxOf, editable } from '../src/shared/fileTypes.mjs';

test('the indent of a file is its own: tabs, or its smallest step of spaces', () => {
  assert.equal(indentUnit('a\n\tb'), '\t');
  assert.equal(indentUnit('a:\n    b:\n      c'), '    ');
  assert.equal(indentUnit('a:\n  b'), '  ');
  assert.equal(indentUnit('', 'code'), '    ');
  assert.equal(indentUnit('', 'yaml'), '  ');
  assert.equal(outdent('    a\n  b\nc\n\td', '    '), 'a\nb\nc\nd');
});

test('Enter keeps the indent, opens a step after a bracket, and goes on with a Markdown list', () => {
  assert.deepEqual(continuation('    let a = 1;', 'code', '  '), { text: '    ' });
  assert.deepEqual(continuation('function f() {', 'code', '  '), { text: '  ' });
  assert.deepEqual(continuation('spawn:', 'yaml', '  '), { text: '  ' });
  assert.equal(continuation('Bonjour', 'plain', '  '), null);
  assert.deepEqual(continuation('- courses', 'markdown', '  '), { text: '- ' });
  assert.deepEqual(continuation('  3. trois', 'markdown', '  '), { text: '  4. ' });
  assert.deepEqual(continuation('- [x] fait', 'markdown', '  '), { text: '- [ ] ' });
  assert.deepEqual(continuation('- ', 'markdown', '  '), { clear: true });
});

test('find and replace, with or without the case of letters', () => {
  assert.deepEqual(findAll('Chat chat CHAT', 'chat'), [0, 5, 10]);
  assert.deepEqual(findAll('Chat chat CHAT', 'chat', true), [5]);
  assert.deepEqual(replaceEvery('pvp=true\npvp=TRUE', 'true', 'false'), { text: 'pvp=false\npvp=false', count: 2 });
  assert.deepEqual(replaceEvery('aaa', 'a', 'aa'), { text: 'aaaaaa', count: 3 });
  assert.equal(replaceEvery('x'.repeat(20000), 'x', 'y').count, 20000);
});

test('new languages are coloured', () => {
  assert.equal(syntaxOf('scss'), 'css');
  assert.equal(syntaxOf('BAT'), 'shell');
  assert.equal(syntaxOf('tsv'), 'csv');
  assert.equal(syntaxOf('sql'), 'sql');
  assert.ok(editable('ps1') && editable('less') && editable('markdown'));
  assert.match(colourLine('SELECT * FROM t', 'sql'), /tk-kw">SELECT/);
  assert.match(colourLine('ECHO %PATH%', 'shell'), /tk-kw">ECHO.*tk-attr">%PATH%/);
  assert.match(colourLine('  color: #ff0000;', 'css'), /tk-key">  color.*tk-num">#ff0000/);
  assert.equal(colourLine('a,"b,c",d', 'csv'), '<span class="tk-key">a</span>,<span class="tk-str">"b,c"</span>,<span class="tk-num">d</span>');
});

test('the Markdown preview escapes everything and follows no link', () => {
  const html = markdownToHtml('# Titre\n\n<img src=x onerror=alert(1)>\n\n[site](javascript:alert(1)) ![photo](a.png)\n\n| a | b |\n|---|--:|\n| 1 | 2 |');
  assert.match(html, /<h1>Titre<\/h1>/);
  assert.ok(!html.includes('<img'));
  assert.ok(!/href=|style=/.test(html));
  assert.match(html, /<span class="md-picture">photo<\/span>/);
  assert.match(html, /<td class="md-right">2<\/td>/);
  assert.match(markdownToHtml('- [ ] à faire\n- **gras** et `<code>`'), /md-task"><\/span>à faire.*<strong>gras<\/strong> et <code>&lt;code&gt;<\/code>/s);
  assert.match(markdownToHtml('```\n<b>\n```'), /<pre class="md-code"><code>&lt;b&gt;<\/code><\/pre>/);
});
