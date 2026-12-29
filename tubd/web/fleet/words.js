// Whether a machine can be reached, before it has said more itself.
/** @param {{ status: string, remoteStatus?: string }} m */
export function reach({ status, remoteStatus }) {
  if (status === 'Online' || status === 'Sign in' && remoteStatus === 'online') return { text: 'Online', tone: 'ok' };
  return { Offline: { text: 'Offline', tone: 'off' }, 'Sign in': { text: 'Needs sign-in', tone: 'warn' }, Disabled: { text: 'Remote control off', tone: 'off' } }[status] ?? { text: 'Connecting…', tone: 'off' };
}
// Sizes and times in the words the dashboard uses for them.
export function bytes(n) {
  if (!Number.isFinite(n)) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  for (; n >= 1000 && i < units.length - 1; i++) n /= 1024;
  return (n >= 100 || i < 2 ? Math.round(n) : Math.round(n * 10) / 10) + ' ' + units[i];
}
export function ago(at, now = Date.now()) {
  const minutes = Math.round((now - at) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 1440) return Math.round(minutes / 60) + ' h ago';
  return new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
}
export function uptime(seconds) {
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds / 3600);
  return days ? days + (days === 1 ? ' day' : ' days') : hours ? hours + ' h' : Math.max(1, Math.floor(seconds / 60)) + ' min';
}
