import { check } from './common.mjs';

// The settings that mean the same thing on every machine, read and changed
// with the owner's own session on each one, by whatever route reaches it.
const word = (v, max) => typeof v === 'string' && v ? v.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').slice(0, max) : undefined;
const id = /^[a-z][a-z.-]{1,40}$/;

async function readOne(fleet, row) {
  const maybe = path => fleet.read(row, path).catch(() => undefined);
  const [alerts, rules, disks] = await Promise.all([maybe('alerts'), maybe('rules'), maybe('disks')]);
  // The first refusal explains itself better than three empty answers.
  if (!alerts && !rules && !disks) return { id: row.id, state: fleet.row(row.id).status === 'Sign in' ? 'signin' : 'away' };
  // Alerts turned off there (Settings › Features) is an answer too: none to show.
  const quiet = !alerts && (await maybe('modules'))?.find?.(m => m?.id === 'alerts')?.state === 'off';
  const items = [];
  if (disks && disks.kind !== 'folder' && typeof disks.on === 'boolean') items.push({ key: 'disks', on: disks.on });
  for (const [event, value] of Object.entries(alerts?.events ?? {}).slice(0, 40)) {
    const text = word(value?.words, 160);
    if (event !== 'test' && id.test(event) && text && typeof value.on === 'boolean') items.push({ key: 'alert:' + event, on: value.on, text });
  }
  for (const rule of Array.isArray(rules?.common) ? rules.common.slice(0, 40) : []) {
    const text = word(rule?.text, 300);
    if (typeof rule?.id === 'string' && id.test(rule.id) && text) items.push({ key: 'rule:' + rule.id, on: !!rules.on?.includes(rule.id), text });
  }
  return { id: row.id, state: 'ok', items, ...((alerts || quiet) && rules && disks ? {} : { partial: true }) };
}

export function readShared(fleet, scope) {
  const rows = scope === 'fleet' ? fleet.view() : [fleet.row(scope)];
  return Promise.all(rows.map(row => row.origin ? readOne(fleet, row) : { id: row.id,
    state: { off: 'off', basic: 'old', offline: 'away' }[row.access] ?? 'signin' }));
}

// Changes to one machine go one after another. Rules are saved as a list, and
// two at once would undo each other.
const queues = new Map();
function changeOne(fleet, row, key, on) {
  const work = (queues.get(row.id) ?? Promise.resolve()).then(() => save(fleet, row, key, on));
  const rest = work.catch(() => {}).then(() => { if (queues.get(row.id) === rest) queues.delete(row.id); });
  queues.set(row.id, rest);
  return work;
}
async function save(fleet, row, key, on) {
  const put = (path, body) => fleet.direct(row, path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, 12000);
  fleet.checkIdentity(row);
  if (key === 'disks') await put('instance', { disks: on });
  else if (key.startsWith('alert:')) await put('alerts', { events: { [key.slice(6)]: on } });
  else {
    // The list is saved as a whole. Start from what the machine has now, and
    // send its own lines back unchanged.
    const rules = await fleet.read(row, 'rules');
    check(Array.isArray(rules?.on) && Array.isArray(rules.own));
    const rule = key.slice(5);
    await put('rules', { on: on ? [...new Set([...rules.on, rule])] : rules.on.filter(r => r !== rule), own: rules.own });
  }
}

// Each machine answers for itself. One that fails keeps its setting and is
// named. The others stay changed. What is shown is read back afterwards.
export async function changeShared(fleet, { ids, key, on }) {
  check(typeof on === 'boolean' && typeof key === 'string' && /^(?:disks|(?:alert|rule):[a-z][a-z.-]{1,40})$/.test(key) &&
    Array.isArray(ids) && ids.length && ids.length <= 100 && new Set(ids).size === ids.length);
  const rows = ids.map(machine => fleet.row(machine));
  check(rows.every(row => row.origin), 'This machine can’t be changed from here right now.');
  const failed = [];
  await Promise.all(rows.map(row => changeOne(fleet, row, key, on).catch(() => {
    failed.push({ id: row.id, reason: fleet.row(row.id).status === 'Sign in' ? 'Sign in to change this.' : 'The change wasn’t saved. Try again.' });
  })));
  return { failed, machines: await Promise.all(rows.map(row => readOne(fleet, row))) };
}
