// Joining a network without moving the container's default route (src/docker-net.ts).
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectNetwork, resetGwPriority } from '../src/docker-net.ts';

describe('connectNetwork', () => {
  beforeEach(() => resetGwPriority());

  it('joins at the lowest gateway priority, so the default route stays where it was', async () => {
    const calls: string[][] = [];
    await connectNetwork(async (a) => (calls.push(a), ''), 'tub-notes_default', 'tubd', { alias: 'tubd-dashboard' });
    assert.deepEqual(calls, [['network', 'connect', '--alias', 'tubd-dashboard', '--gw-priority=-1', 'tub-notes_default', 'tubd']]);
  });

  it('on a Docker before 28, joins without it, and remembers', async () => {
    const calls: string[][] = [];
    const docker = async (a: string[]) => {
      calls.push(a);
      if (a.includes('--gw-priority=-1')) throw new Error('docker exited 125: unknown flag: --gw-priority');
      return '';
    };
    await connectNetwork(docker, 'edge', 'proxy');
    await connectNetwork(docker, 'edge', 'other');
    assert.deepEqual(calls, [
      ['network', 'connect', '--gw-priority=-1', 'edge', 'proxy'],
      ['network', 'connect', 'edge', 'proxy'],
      ['network', 'connect', 'edge', 'other'],
    ]);
  });

  it('passes any other failure on', async () => {
    await assert.rejects(connectNetwork(async () => { throw new Error('docker exited 1: No such container: gone'); }, 'edge', 'gone'), /No such container/);
    // and a Docker known to take the flag doesn't retry without it
    await connectNetwork(async () => '', 'edge', 'ok');
    await assert.rejects(connectNetwork(async () => { throw new Error('unknown flag: --gw-priority'); }, 'edge', 'x'), /unknown flag/);
  });
});
