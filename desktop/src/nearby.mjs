import { randomUUID } from 'node:crypto';
import { check } from './common.mjs';

// Advertisements repeat every 1.2 s. Retain a short lease, not an inventory.
// Only a local opaque key and the address reach the shell. Multicast can
// neither claim a machine nor trigger an outgoing connection.
export class Nearby {
  constructor(changed, now = Date.now) {
    this.now = now;
    this.changed = changed;
    this.hints = new Map();
    this.muted = new Map();
  }
  offer({ expected, address }) {
    const now = this.now();
    const last = this.hints.get(expected);
    if (last && last.until > now) {
      if (address === last.address) last.until = now + 9000;
      return;
    }
    if (this.hints.size >= 12) return;
    this.hints.set(expected, { key: randomUUID(), address, expected, until: now + 9000 });
    this.changed();
  }
  expire() {
    let changed = false;
    const now = this.now();
    for (const [tag, until] of this.muted) if (until <= now) this.muted.delete(tag);
    for (const [tag, hint] of this.hints) {
      if (hint.until > now) continue;
      this.hints.delete(tag);
      changed = true;
    }
    if (changed) this.changed();
  }
  view(unseenOnly = false) {
    return [...this.hints.values()]
      .filter(h => h.until > this.now() && (!unseenOnly || !this.muted.has(h.expected)))
      .map(({ key, address }) => ({ key, address }));
  }
  mute(keys) {
    for (const h of this.hints.values()) {
      if (!keys.includes(h.key)) continue;
      if (this.muted.size >= 96) this.muted.delete(this.muted.keys().next().value);
      this.muted.set(h.expected, this.now() + 600000);
    }
  }
  candidate(key) {
    const hint = [...this.hints.values()].find(h => h.key === key && h.until > this.now());
    check(hint, 'That installer stopped announcing. Check the server or use the private setup link.');
    return { expected: hint.expected, address: hint.address };
  }
  clear() {
    this.hints.clear();
    this.muted.clear();
    this.changed();
  }
}
