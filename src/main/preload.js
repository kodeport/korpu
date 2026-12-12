'use strict';
// Bridge between the sandboxed pages and the main process. Exposed as window.korpuNative.
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = new Set(['cfg:changed', 'host:kick-all', 'secure:state', 'secure:frame', 'agent:changed']);

contextBridge.exposeInMainWorld('korpuNative', {
  isElectron: true,
  getConfig: () => ipcRenderer.invoke('cfg:get'),
  setConfig: (patch) => ipcRenderer.invoke('cfg:set', patch),
  hostCreds: () => ipcRenderer.invoke('host:creds'),
  setHostPassword: (pw) => ipcRenderer.invoke('host:password:set', pw),
  newHostPassword: () => ipcRenderer.invoke('host:password:new'),
  hostState: (st) => ipcRenderer.send('host:state', st),
  showMain: () => ipcRenderer.invoke('host:show'),
  listDisplays: () => ipcRenderer.invoke('displays:list'),
  prepareCapture: (id) => ipcRenderer.invoke('capture:prepare', id),
  input: (a, displayId) => ipcRenderer.send('input', a, displayId),
  inputRelease: () => ipcRenderer.send('input:release'),
  inputStatus: () => ipcRenderer.invoke('input:status'),
  secureDisplay: (displayId) => ipcRenderer.send('secure:display', displayId),
  secureState: () => ipcRenderer.invoke('secure:state'),
  agentStatus: () => ipcRenderer.invoke('agent:status'),
  agentInstall: () => ipcRenderer.invoke('agent:install'),
  agentUninstall: () => ipcRenderer.invoke('agent:uninstall'),
  clipboardRead: () => ipcRenderer.invoke('clip:read'),
  clipboardWrite: (t) => ipcRenderer.send('clip:write', t),
  fileBegin: (meta) => ipcRenderer.invoke('file:begin', meta),
  fileChunk: (id, u8) => ipcRenderer.send('file:chunk', id, u8),
  fileEnd: (id) => ipcRenderer.invoke('file:end', id),
  fileAbort: (id) => ipcRenderer.send('file:abort', id),
  openFilesDir: () => ipcRenderer.invoke('files:open-dir'),
  openSession: (p) => ipcRenderer.invoke('session:open', p),
  sessionParams: () => ipcRenderer.invoke('session:params'),
  recentConnected: (code, hostName) => ipcRenderer.invoke('recent:connected', code, hostName),
  recentRename: (code, name) => ipcRenderer.invoke('recent:rename', code, name),
  recentRemove: (code) => ipcRenderer.invoke('recent:remove', code),
  recentForgetPassword: (code) => ipcRenderer.invoke('recent:forget-password', code),
  appInfo: () => ipcRenderer.invoke('app:info'),
  install: () => ipcRenderer.invoke('app:install'),
  uninstall: () => ipcRenderer.invoke('app:uninstall'),
  relaunchAdmin: () => ipcRenderer.invoke('app:relaunch-admin'),
  openLogs: () => ipcRenderer.invoke('app:open-logs'),
  exportViewer: () => ipcRenderer.invoke('app:export-viewer'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  on: (channel, fn) => {
    if (!EVENTS.has(channel)) throw new Error('unknown channel');
    const h = (_e, ...a) => fn(...a);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
});
