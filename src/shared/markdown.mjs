// The preview of a Markdown file in the text editor (1.9.0), for the window and the phone page. Every
// character of the file is escaped first: HTML written in the file shows as text, never as markup, and
// pictures show as their description, so a preview loads nothing. Links are not followed (the editor
// stops the click); their address shows when pointed at.

const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Bold, italics, code, struck text, links and pictures inside a line of escaped text. */
function inline(raw) {
  const codes = [];
  // Code first, so nothing inside it is read as Markdown.
  let text = escape(raw).replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  text = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => `<span class="md-picture">${alt || '▧'}</span>`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, label, href) => `<a class="md-link" title="${href}">${label}</a>`)
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)|(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/g,
      (_, p1, a, p2, b) => `${p1 ?? p2}<em>${a ?? b}</em>`)
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());

/** The HTML of a whole Markdown text. */
export function markdownToHtml(source) {
  const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let paragraph = [];
  let list = null; // { tag, items: [] }
  const flushParagraph = () => {
    if (paragraph.length) out.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.join('')}</${list.tag}>`);
    list = null;
  };
  const flush = () => {
    flushParagraph();
    flushList();
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (fence) {
      flush();
      const body = [];
      for (i += 1; i < lines.length && !lines[i].trim().startsWith(fence[1]); i += 1) body.push(lines[i]);
      out.push(`<pre class="md-code"><code>${escape(body.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      flush();
      out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push('<hr>');
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const quote = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i += 1) quote.push(lines[i].replace(/^\s*>\s?/, ''));
      i -= 1;
      out.push(`<blockquote>${markdownToHtml(quote.join('\n'))}</blockquote>`);
      continue;
    }
    // A table: a line of cells, then a line of dashes.
    if (line.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] || '')) {
      flush();
      const align = cells(lines[i + 1]).map((cell) => (cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : ''));
      const row = (values, tag) => `<tr>${values.map((value, n) => `<${tag}${align[n] ? ` class="md-${align[n]}"` : ''}>${inline(value)}</${tag}>`).join('')}</tr>`;
      const rows = [row(cells(line), 'th')];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i += 1) rows.push(row(cells(lines[i]), 'td'));
      i -= 1;
      out.push(`<table>${rows.join('')}</table>`);
      continue;
    }
    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (item) {
      flushParagraph();
      const tag = /\d/.test(item[2]) ? 'ol' : 'ul';
      if (list && list.tag !== tag) flushList();
      list ??= { tag, items: [] };
      const depth = Math.min(4, Math.floor(item[1].replace(/\t/g, '    ').length / 2));
      const task = item[3].match(/^\[([ xX])\]\s+(.*)$/);
      const body = task
        ? `<span class="md-task${task[1] === ' ' ? '' : ' done'}"></span>${inline(task[2])}`
        : inline(item[3]);
      list.items.push(`<li${depth ? ` class="md-depth-${depth}"` : ''}>${body}</li>`);
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) {
      // The next line of a list item.
      list.items[list.items.length - 1] = list.items.at(-1).replace(/<\/li>$/, ` ${inline(line.trim())}</li>`);
      continue;
    }
    flushList();
    paragraph.push(line.trim());
  }
  flush();
  return out.join('\n');
}
