// The trusted shell owns the window frame. Only these existing Tubs actions
// can be projected into it. No markup, labels, URLs or IPC commands from a
// server become shell controls.
const pages = ['overview', 'tubs', 'cdn', 'mesh', 'settings'];
const tools = ['search', 'activity', 'owner'];

export function workspaceNavigation(value) {
  if (!value || !Array.isArray(value.keys) || !value.keys.includes('overview') || !value.keys.includes('tubs'))
    return;
  const keys = [...pages, ...tools].filter(key => value.keys.includes(key));
  const current = pages.includes(value.current) && keys.includes(value.current) ? value.current :
    value.current === 'account' && keys.includes('owner') ? 'owner' : undefined;
  const unread = keys.includes('activity') && typeof value.unread === 'string' && /^(?:[1-9]\d?|99\+)$/.test(value.unread)
    ? value.unread : '';
  return { keys, current, unread, failed: !!unread && value.failed === true };
}

// Where each section starts in a machine's dashboard.
const sections = new Map([['tubs', 'tubs'], ['templates', 'tubs'], ['project', 'tubs'], ['core', 'tubs'], ['cdn', 'cdn'], ['fleet', 'mesh'], ['settings', 'settings']]);
const starts = { overview: '/', tubs: '/#/tubs', cdn: '/#/cdn', mesh: '/#/fleet', settings: '/#/settings' };
const tubName = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
export function pathOf(page, name) {
  if (page === 'app') return typeof name === 'string' && tubName.test(name) ? '/#/tub/' + name : undefined;
  return Object.hasOwn(starts, page) ? starts[page] : undefined;
}
// The page to return to next time. Nothing for what is only passed through,
// such as setup, an approval or a sign-in.
export function placeOf(url) {
  const { pathname, hash } = new URL(url);
  if (pathname !== '/') return;
  const [, section = '', name = ''] = hash.split('?')[0].split('/');
  if (['welcome', 'ask', 'approve', 'connect'].includes(section)) return;
  if (section === 'tub') return tubName.test(name) ? { page: 'app', name } : undefined;
  return { page: sections.get(section) ?? 'overview' };
}

// CSS pixels in the shell at its fixed zoom. Reserve the entire rail here so
// a machine can never draw over the picker or the native controls.
export function dashboardBounds(width, height, expanded = false) {
  const narrow = width <= 760;
  const x = narrow ? 0 : 90;
  const y = 56;
  const bottom = narrow ? (expanded ? 148 : 82) : 0;
  return { x, y, width: Math.max(0, width - x), height: Math.max(0, height - y - bottom) };
}
