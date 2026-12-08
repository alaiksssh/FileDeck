const { contextBridge, ipcRenderer, webUtils } = require('electron');

const methods = [
  'state', 'rescan', 'update', 'rename', 'reveal', 'openFile', 'openInPageForge', 'revealFolder', 'importFiles', 'copyPath', 'trash', 'cancelJob',
  'moveFiles', 'createFolder', 'renameFolder', 'moveFolder', 'trashFolder', 'pickImport', 'readText', 'saveText', 'savePicture', 'readOffice', 'exportOffice', 'createFile',
  'addCategory', 'renameCategory', 'removeCategory', 'setCategoryLook', 'orderCategories', 'setTagColor', 'addTag', 'renameTag', 'removeTag',
  'playable', 'cancelPlayable', 'setTheme', 'setAccent', 'setLanguage', 'showShortcuts', 'fullScreen',
  'storage', 'compress', 'addFolder', 'removeFolder', 'orderFolders', 'orderFiles', 'lockFolderOrder', 'welcomeDone', 'openPip', 'pipBack', 'pipClose',
  'setPin', 'removePin', 'unlock', 'lock', 'setFolderPrivacy',
  'analysis', 'proxy', 'moments', 'addMusic', 'overwrite', 'saveCopy',
  'downloadUpdate', 'installUpdate',
];

// Resolves to { value } or { error }: rejected IPC promises would carry a technical prefix.
const api = Object.fromEntries(methods.map((name) => [name, (...args) => ipcRenderer.invoke(name, ...args)]));

contextBridge.exposeInMainWorld('bridge', {
  ...api,
  drag: (ids) => ipcRenderer.send('drag', ids),
  // The paths of files dropped from the Explorer: only the preload may read them.
  pathsOf: (files) => files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
  onChanged: (fn) => { ipcRenderer.on('changed', (_, data) => fn(data)); },
  onProgress: (fn) => { ipcRenderer.on('progress', (_, value, phase) => fn(value, phase)); },
  // { label } when a job starts, null when it ends.
  onJob: (fn) => { ipcRenderer.on('job', (_, job) => fn(job)); },
  // The share (0 to 1) of a copy being made for the player.
  onPlayProgress: (fn) => { ipcRenderer.on('playProgress', (_, id, share) => fn(id, share)); },
  // { id, time }: the small window gives its file back to the app.
  onFromPip: (fn) => { ipcRenderer.on('fromPip', (_, data) => fn(data)); },
  // The share (0 to 1) of an update being downloaded.
  onUpdateProgress: (fn) => { ipcRenderer.on('updateProgress', (_, share) => fn(share)); },
});
