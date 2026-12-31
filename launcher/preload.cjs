const { contextBridge, ipcRenderer } = require('electron');

const listen = channel => listener => {
  const pass = (_event, ...args) => listener(...args);
  ipcRenderer.on(channel, pass);
  return () => ipcRenderer.removeListener(channel, pass);
};
const call = channel => (...args) => ipcRenderer.invoke(channel, ...args);

/** Every call resolves to {result} or {problem}. */
contextBridge.exposeInMainWorld('launcher', {
  info: call('info'),
  settings: call('settings'),
  tools: call('tools'),
  installable: call('installable'),
  features: call('features'),
  open: call('open'),
  reveal: call('reveal'),
  removal: call('removal'),
  running: call('running'),
  uninstall: call('uninstall'),
  systemApps: call('systemApps'),
  page: call('page'),
  choose: call('choose'),
  call: call('call'),
  cancel: id => ipcRenderer.send('cancel', id),
  tasks: call('tasks'),
  cancelTask: call('tasks.cancel'),
  clearTasks: call('tasks.clear'),
  place: call('place'),
  updates: call('updates'),
  onTools: listen('tools'),
  onTasks: listen('tasks'),
  onProgress: listen('progress'),
  onUpdates: listen('updates'),
});
