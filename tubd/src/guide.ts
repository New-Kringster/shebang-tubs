// HOW-TO-RUN.md: put in every export so a tub runs without shebang.
import type { TubMeta } from './meta.ts';

export function runGuide(meta: TubMeta, opts: { encrypted: boolean; offline: boolean; hasExport: boolean; template?: boolean }): string {
  const n = meta.name;
  const zip = opts.template ? `${n}-template.tub.zip` : `${n}.tub.zip`;
  const open = opts.encrypted
    ? `7z x ${zip} -o${n} && cd ${n}`
    : `unzip ${zip} -d ${n} && cd ${n}`;
  if (opts.template) return templateGuide(meta, open, opts);
  const q = meta.export.quiesce.join(' ');
  return `# ${n}

A shebang tub: one app with its database, files and secrets, in plain Docker
Compose. It runs on any machine with Docker Compose 2.24.4 or later. You
don't need shebang.
${opts.encrypted ? `
Everything except this file is AES-256 encrypted. Open it with 7-Zip, Keka or
\`7z x\` (the stock macOS unzipper and Linux \`unzip\` can't open it).
` : ''}
## Run it

\`\`\`
${open}
for f in images/*.tar; do docker load -i "$f"; done
docker compose up -d
\`\`\`
${meta.publics.length === 1 ? `
The app is the \`${meta.publics[0]!.service}\` service on container port
${meta.publics[0]!.port}; see its \`ports:\` in compose.yaml for the host port.
` : meta.publics.length ? `
The apps are these services; see each one's \`ports:\` in compose.yaml for its host port:
${meta.publics.map((p) => `- \`${p.service}\` on container port ${p.port}`).join('\n')}
` : ''}
If the tub came with saved data, it loads on first start, which takes a few
seconds longer.

## What's in here

- \`compose.yaml\`: every service.
- \`.env\`: every secret and setting. Keep it private.
- \`data/\`: persistent files.
- \`restore/\`: saved database data, loaded once on first start.
- \`images/\`: ${opts.offline ? 'every image the tub uses (offline export)' : "the images built for this tub; public images download on first start"}.
- \`tub.yaml\`: details only shebang reads.

## Save it again

${opts.hasExport ? `\`\`\`
${q ? `docker compose stop ${q}\n` : ''}docker compose --profile tub-export run --rm export
${q ? `docker compose start ${q}\n` : ''}\`\`\`

then zip` : `Stop it, then zip`} the folder, leaving out ${meta.export.exclude.map((e) => `\`${e}\``).join(', ') || 'nothing'}.
`;
}

/** A template: the code only. Each copy makes its own secrets and starts empty. */
function templateGuide(meta: TubMeta, open: string, opts: { encrypted: boolean; offline: boolean }): string {
  const n = meta.name;
  const init = meta.init?.length ? meta.init.join(' ') : '';
  return `# ${n} (template)

A shebang tub without its data: the app's code, ready to run as a new copy.
It has no database contents, files or secrets of the copy it came from.
${opts.encrypted ? `
Everything except this file is AES-256 encrypted. Open it with 7-Zip, Keka or
\`7z x\`.
` : ''}
## On a shebang tubs instance

Deploy the zip (Deploy a tub in the dashboard, or \`npx -y shebang-tubs deploy\`
on the unzipped folder). The instance makes its secrets and gives it its own
addresses.

## Anywhere with Docker Compose

\`\`\`
${open}
${init ? `${init}            # makes .env with new secrets\n` : ''}${opts.offline ? `for f in images/*.tar; do docker load -i "$f"; done\n` : ''}docker compose up -d
\`\`\`

Set \`TUB_PUBLIC_URL\` (and any other \`TUB_*\` variable compose.yaml uses) in
\`.env\` to the address people will open it at.
`;
}
