import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

// A renderer screenshot misses the dashboard and trusted prompt, both native
// siblings of the shell. Use the actual mapped window in the Xvfb test lab.
export async function windowShot(win, file) {
  if (process.platform !== 'linux' || !process.env.TUBS_WINDOW_SHOTS) return;
  const id = await win.evaluate(w => {
    w.moveTop();
    return String(w.getNativeWindowHandle().readUInt32LE(0));
  });
  await delay(160);
  await promisify(execFile)('ffmpeg', [
    '-nostdin', '-loglevel', 'error', '-y', '-f', 'x11grab', '-window_id', id,
    '-i', process.env.DISPLAY, '-frames:v', '1', '-threads', '1', file,
  ]);
}
