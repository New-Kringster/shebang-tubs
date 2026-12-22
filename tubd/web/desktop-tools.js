// Shared by the Tubs search box and the packaged Desktop navigation.
// These are destinations only. Opening one never runs a command.
export const desktopTools = [
  { key: 'fleet', label: 'Machines', icon: 'server', symbol: 'server', words: 'fleet devices servers install pair' },
  { key: 'terminal', label: 'Terminal', icon: 'terminal', symbol: 'terminal', words: 'shell ssh host services' },
  { key: 'dev', label: 'Develop', icon: 'code-xml', symbol: 'folder', words: 'project local folder preview deploy' },
  { key: 'defaults', label: 'Defaults', icon: 'settings-2', symbol: 'gear', words: 'preferences sync new machines' },
  { key: 'account', label: 'Connect', icon: 'cloud', symbol: 'cloud', words: 'shebang account nearby remote dashboard' },
];
