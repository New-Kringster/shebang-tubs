const { contextBridge, ipcRenderer } = require('electron');
const desktop = {};
for (const name of [
  'read',
  'desktopSetup',
  'agentBrief',
  'save',
  'refresh',
  'startHere',
  'useExisting',
  'checkHere',
  'stopHere',
  'updateHere',
  'resumeHere',
  'signIn',
  'retryKeychain',
  'signOut',
  'sync',
  'begin',
  'pairHint',
  'nearbyMode',
  'park',
  'match',
  'copy',
  'cancel',
  'finish',
  'attach',
  'copyForward',
  'discover',
  'disconnect',
  'portal',
  'knowControl',
  'permissions',
  'fleetAccess',
  'local',
  'dashboard',
  'openTub',
  'section',
  'peek',
  'remember',
  'shared',
  'changeShared',
  'chooseLeader',
  'services',
  'service',
  'sshStart',
  'sshStop',
  'navigate',
  'expandRail',
  'manage',
  'watch',
  'openLink',
  'remove',
  'project',
  'folder',
  'preview',
  'review',
  'deploy',
])
  desktop[name] = (value) => ipcRenderer.invoke('desktop', name, value);
desktop.subscribe = (callback) => ipcRenderer.on('changed', (_, state) => callback(state));
desktop.background = (callback) => ipcRenderer.on('background', (_, patch) => callback(patch));
desktop.onView = (callback) => ipcRenderer.on('view', (_, view) => callback(view));
desktop.onMark = (callback) => ipcRenderer.on('workspace-mark', (_, mark) => callback(mark));
desktop.choose = (callback) => ipcRenderer.on('choose', (_, key, id) => callback(key, id));
desktop.onSsh = (callback) => ipcRenderer.on('ssh-output', (_, data) => callback(data));
desktop.sshInput = (data) => ipcRenderer.send('ssh-input', data);
contextBridge.exposeInMainWorld('desktop', desktop);
