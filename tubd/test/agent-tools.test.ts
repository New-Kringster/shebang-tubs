// Which assistants use an agent's key, for their logos on the Agents map (src/agents.ts).
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { AgentKeys } from '../src/agents.ts';

it('remembers every assistant that used a key, and nothing it does not know', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tubd-tools-'));
  try {
    const agents = new AgentKeys(dir);
    await agents.init();
    const { key } = (await agents.signIn((await agents.connectCode()).code, 'braven@desk'))!;
    const tools = () => Object.keys(agents.list()[0]!.tools ?? {});
    for (const ua of ['', 'curl/8', 'shebang-tubs/0.57.0']) agents.check(key, ua);
    assert.deepEqual(tools(), []);
    agents.check(key, 'shebang-tubs/0.57.0 (claude)');
    agents.check(key, 'codex_cli_rs/1.0'); // straight to the API or MCP
    agents.check(key);
    assert.deepEqual(tools(), ['claude', 'codex']);
    agents.check('tubs_wrong', 'gemini');
    assert.deepEqual(tools(), ['claude', 'codex']);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
