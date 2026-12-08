// What a file that is neither a video nor a picture is, from its extension: the icon its card shows and
// the name of its type (a key of the dictionaries). The PC page and the phone page share it.
const TYPES = [
  ['pdf', 'filePdf', ['pdf']],
  ['doc', 'fileDoc', ['doc', 'docx', 'odt', 'rtf', 'pages']],
  ['sheet', 'fileXls', ['xls', 'xlsx', 'xlsm', 'ods', 'csv', 'numbers']],
  ['slides', 'filePpt', ['ppt', 'pptx', 'odp', 'key']],
  ['text', 'fileText', ['txt', 'md', 'markdown', 'log', 'nfo', 'srt', 'ass', 'vtt', 'sub']],
  ['archive', 'fileZip', ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'iso', 'img', 'cab']],
  ['audio', 'fileAudio', ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'mid', 'midi']],
  ['code', 'fileCode', ['js', 'mjs', 'cjs', 'ts', 'py', 'c', 'h', 'cpp', 'cs', 'java', 'go', 'rs', 'php', 'rb', 'lua',
    'html', 'htm', 'css', 'json', 'xml', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'sh', 'ps1', 'bat', 'cmd', 'sql',
    'properties', 'conf', 'mcmeta', 'jsonc', 'json5', 'env', 'reg', 'jsx', 'tsx', 'kt', 'gradle', 'vue', 'svelte',
    'scss', 'less', 'bash', 'psm1', 'swift', 'dart', 'r', 'pl']],
  ['program', 'fileExe', ['exe', 'msi', 'msix', 'appx', 'apk', 'jar', 'lnk', 'url']],
  ['font', 'fileFont', ['ttf', 'otf', 'woff', 'woff2']],
  ['picture', 'image', ['heic', 'heif', 'tif', 'tiff', 'psd', 'svg', 'ico', 'raw', 'cr2', 'nef', 'arw', 'dng']],
];
const BY_EXTENSION = new Map(TYPES.flatMap(([type, icon, extensions]) => extensions.map((ext) => [ext, { type, icon }])));

/** { type, icon } of a file of another kind: `type` names the key `fileType.<type>` of the dictionaries. */
export function fileType(ext) {
  return BY_EXTENSION.get(String(ext || '').toLowerCase()) || { type: 'other', icon: 'file' };
}

// Files the text editor opens (textFiles.js): those written as text, and tables kept as text.
const EDITABLE = new Set([...TYPES.filter(([type]) => type === 'text' || type === 'code').flatMap(([, , extensions]) => extensions),
  'csv', 'tsv', 'svg']);

/** Whether the text editor opens a file of this extension. */
export function editable(ext) {
  return EDITABLE.has(String(ext || '').toLowerCase());
}

/**
 * The language the editor colours a file in: json, yaml, ini (properties, cfg, toml), xml, markdown,
 * css, sql, shell (sh, bat, cmd, ps1), csv, code, log or plain.
 */
export function syntaxOf(ext) {
  const name = String(ext || '').toLowerCase();
  if (['json', 'jsonc', 'json5', 'mcmeta'].includes(name)) return 'json';
  if (['yml', 'yaml'].includes(name)) return 'yaml';
  if (['ini', 'cfg', 'conf', 'properties', 'toml', 'env', 'reg'].includes(name)) return 'ini';
  if (['xml', 'html', 'htm', 'svg', 'vue', 'svelte'].includes(name)) return 'xml';
  if (['md', 'markdown'].includes(name)) return 'markdown';
  if (['css', 'scss', 'less'].includes(name)) return 'css';
  if (name === 'sql') return 'sql';
  if (['sh', 'bash', 'bat', 'cmd', 'ps1', 'psm1'].includes(name)) return 'shell';
  if (['csv', 'tsv'].includes(name)) return 'csv';
  if (name === 'log') return 'log';
  if (fileType(name).type === 'code') return 'code';
  return 'plain';
}

/** 'doc' for a Word file, 'sheet' for an Excel file that FileDeck shows itself (1.9.0), else null. */
export function officeKind(ext) {
  const name = String(ext || '').toLowerCase();
  if (name === 'docx') return 'doc';
  if (name === 'xlsx' || name === 'xlsm') return 'sheet';
  return null;
}

/** Every type, for the tests: each has its key and its icon. */
export const FILE_TYPES = [...TYPES.map(([type, icon]) => ({ type, icon })), { type: 'other', icon: 'file' }];
