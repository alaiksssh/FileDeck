// What a file that is neither a video nor a picture is, from its extension: the icon its card shows and
// the name of its type (a key of the dictionaries). The PC page and the phone page share it.
const TYPES = [
  ['pdf', 'filePdf', ['pdf']],
  ['doc', 'fileDoc', ['doc', 'docx', 'odt', 'rtf', 'pages']],
  ['sheet', 'fileXls', ['xls', 'xlsx', 'xlsm', 'ods', 'csv', 'numbers']],
  ['slides', 'filePpt', ['ppt', 'pptx', 'odp', 'key']],
  ['text', 'fileText', ['txt', 'md', 'log', 'nfo', 'srt', 'ass', 'vtt', 'sub']],
  ['archive', 'fileZip', ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'iso', 'img', 'cab']],
  ['audio', 'fileAudio', ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'mid', 'midi']],
  ['code', 'fileCode', ['js', 'mjs', 'cjs', 'ts', 'py', 'c', 'h', 'cpp', 'cs', 'java', 'go', 'rs', 'php', 'rb', 'lua',
    'html', 'htm', 'css', 'json', 'xml', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'sh', 'ps1', 'bat', 'cmd', 'sql']],
  ['program', 'fileExe', ['exe', 'msi', 'msix', 'appx', 'apk', 'jar', 'lnk', 'url']],
  ['font', 'fileFont', ['ttf', 'otf', 'woff', 'woff2']],
  ['picture', 'image', ['heic', 'heif', 'tif', 'tiff', 'psd', 'svg', 'ico', 'raw', 'cr2', 'nef', 'arw', 'dng']],
];
const BY_EXTENSION = new Map(TYPES.flatMap(([type, icon, extensions]) => extensions.map((ext) => [ext, { type, icon }])));

/** { type, icon } of a file of another kind: `type` names the key `fileType.<type>` of the dictionaries. */
export function fileType(ext) {
  return BY_EXTENSION.get(String(ext || '').toLowerCase()) || { type: 'other', icon: 'file' };
}

/** Every type, for the tests: each has its key and its icon. */
export const FILE_TYPES = [...TYPES.map(([type, icon]) => ({ type, icon })), { type: 'other', icon: 'file' }];
