// docs/api.md, written from the registry so it can't drift from the code.
// `npm run docs` writes it; test/parity.test.ts fails when it is stale.
import { GROUP_WORDS, GROUPS } from '../access.ts';
import { registry } from './catalog/index.ts';
import type { Field } from './schema.ts';

export function apiDoc(): string {
  const out: string[] = [
    '# tubd API',
    '',
    'Generated from the action registry (tubd/src/actions/) by `npm run docs` in tubd/. Do not edit by hand.',
    '',
    'Every action is an HTTP route, an MCP tool (POST /mcp, named with underscores: `tub.start` is `tub_start`), and a command (`tubs do <action>`).',
    'Agents send `Authorization: Bearer <key>`; the dashboard sends its session cookie and `x-tubd-csrf: 1`.',
    'What an agent may run follows the access mode: full (everything) or scoped (its groups; `sensitive` actions also need its secrets switch).',
    '`GET /v1/actions` answers this list as JSON, with whether the caller may run each one.',
    '',
  ];
  for (const g of GROUPS) {
    const actions = registry.actions.filter((a) => a.group === g);
    if (!actions.length) continue;
    out.push(`## ${GROUP_WORDS[g].split(':')[0]} (\`${g}\`)`, '');
    if (GROUP_WORDS[g].includes(':')) out.push(GROUP_WORDS[g].split(':').slice(1).join(':').trim().replace(/^./, (c) => c.toUpperCase()) + '.', '');
    for (const a of actions) {
      const flags = [a.destructive ? 'destructive' : '', a.sensitive ? (a.sensitive === true ? 'sensitive' : 'sensitive for some inputs') : '', a.body === 'raw' ? 'raw body' : ''].filter(Boolean);
      out.push(`### \`${a.method} ${a.path}\``, '', `\`${a.id}\`${flags.length ? ` (${flags.join(', ')})` : ''}: ${a.doc}`, '');
      const fields = Object.entries(a.input);
      if (fields.length) {
        const params = registry.paramsOf(a);
        for (const [name, f] of fields) {
          const where = f.in ?? (params.includes(name) ? 'path' : a.method === 'GET' || a.method === 'DELETE' ? 'query' : 'body');
          out.push(`- \`${name}\` (${typeName(f)}, ${where}${f.opt ? ', optional' : ''}${f.nullable ? ', nullable' : ''}): ${f.doc ?? ''}`.trimEnd());
        }
        out.push('');
      }
    }
  }
  return out.join('\n');
}

function typeName(f: Field): string {
  if (f.t === 'string' && f.enum) return f.enum.join(' | ');
  return { string: 'string', integer: 'integer', number: 'number', boolean: 'boolean', strings: 'string list', object: 'object', any: 'any' }[f.t];
}

// `node src/actions/doc.ts <file>` writes it.
if (import.meta.url === `file://${process.argv[1]}`) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(process.argv[2] ?? '../docs/api.md', apiDoc());
}
