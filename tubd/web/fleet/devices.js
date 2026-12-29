// The palette matches the dashboard's instance icon picker. Only these
// values may select a local asset or CSS class in the native shell.
export const deviceIcons = {
  laptop: 'Laptop', monitor: 'Desktop', server: 'Server', 'hard-drive': 'Storage',
  house: 'Home', 'code-xml': 'Code', rocket: 'Rocket', 'gamepad-2': 'Games', coffee: 'Coffee',
};
export const deviceColors = {
  '#ff4d3d': 'Coral', '#ff9f1c': 'Orange', '#f5d547': 'Gold', '#3ddc97': 'Green',
  '#2ec4b6': 'Teal', '#4d9de0': 'Blue', '#9b7bff': 'Violet', '#ff6fae': 'Pink', '#f2f0ee': 'White',
};
export const defaultIcon = { icon: 'laptop', color: '#2ec4b6' };
export function validLook(profile) {
  return typeof profile?.icon === 'string' && typeof profile.color === 'string' &&
    Object.hasOwn(deviceIcons, profile.icon) && Object.hasOwn(deviceColors, profile.color);
}
export function lookClass(profile) {
  if (!validLook(profile)) return '';
  return 'look-' + profile.icon + ' tint-' + deviceColors[profile.color].toLowerCase();
}
