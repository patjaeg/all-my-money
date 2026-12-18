const { contextBridge, ipcRenderer } = require('electron');

const call = (name) => (arg) => ipcRenderer.invoke(name, arg);
contextBridge.exposeInMainWorld('api', {
  getState: call('state:get'),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  addWallet: call('wallet:add'),
  addManual: call('manual:add'),
  updateSource: call('source:update'),
  removeSource: call('source:remove'),
  syncSource: call('source:sync'),
  syncAll: call('sync:all'),
  updateAccount: call('account:update'),
  setKeys: call('keys:set'),
  schwabSignIn: call('schwab:signin'),
  schwabBrowser: call('schwab:browser'),
  schwabPaste: call('schwab:paste'),
  plaidLink: call('plaid:link'),
  plaidReconnect: call('plaid:reconnect'),
  setPref: call('prefs:set'),
  openHelp: call('open:help'),
  openFolder: call('open:folder'),
  checkUpdate: call('update:check'),
  installUpdate: call('update:install')
});
