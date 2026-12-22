const { ipcRenderer } = require('electron');
let key;
ipcRenderer.on('hints', (_, hints) => {
  key = hints.map(h => h.key).join(',');
  const many = hints.length > 1;
  document.querySelector('strong').textContent = many ? hints.length + ' machines nearby' : 'Ready to pair';
  document.querySelector('small').textContent = many ? 'On this network' : hints[0].address.split(':')[0];
  document.querySelector('#pair').textContent = many ? 'Choose' : 'Pair';
});
window.addEventListener('DOMContentLoaded', () => {
  for (const button of document.querySelectorAll('button'))
    button.addEventListener('click', () => ipcRenderer.send('offer', button.id, key));
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') ipcRenderer.send('offer', 'later', key);
  });
});
