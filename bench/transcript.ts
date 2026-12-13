// Reads Claude Code's stream-json transcript: the agent's last words (its
// public address, or what blocked it), its cost and turns, and every shell
// command that failed, which is friction the target put in the agent's way.

export type Friction = { command: string; output: string };
export type Transcript = { publicUrl?: string; blocked?: string; costUsd?: number; turns?: number; final: string; frictions: Friction[] };

type Block = { type: string; id?: string; name?: string; input?: { command?: string }; tool_use_id?: string; is_error?: boolean; content?: unknown; text?: string };

export function readTranscript(jsonl: string): Transcript {
  const commands = new Map<string, string>();
  const frictions: Friction[] = [];
  let final = '';
  let costUsd: number | undefined;
  let turns: number | undefined;
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    let ev: { type?: string; message?: { content?: Block[] }; result?: string; total_cost_usd?: number; num_turns?: number };
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    for (const b of ev.message?.content ?? []) {
      if (b.type === 'tool_use' && b.name === 'Bash' && b.id) commands.set(b.id, b.input?.command ?? '');
      if (b.type === 'tool_result' && b.is_error && b.tool_use_id && commands.has(b.tool_use_id)) {
        const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((c: { text?: string }) => c.text ?? '').join('\n') : '';
        frictions.push({ command: (commands.get(b.tool_use_id) ?? '').slice(0, 300), output: text.slice(0, 600) });
      }
      if (b.type === 'text' && b.text) final = b.text;
    }
    if (ev.type === 'result') {
      if (typeof ev.result === 'string') final = ev.result;
      costUsd = ev.total_cost_usd;
      turns = ev.num_turns;
    }
  }
  const publicUrl = /PUBLIC_URL:\s*(https?:\/\/\S+)/.exec(final)?.[1]?.replace(/[`)>.,]+$/, '');
  const blocked = /BLOCKED:\s*(.+)/.exec(final)?.[1]?.trim();
  return { publicUrl, blocked, costUsd, turns, final, frictions };
}
