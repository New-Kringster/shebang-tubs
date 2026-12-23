// Operate only on the exact deployment identities enrolled by the owner.
export function plan(policy, pool, status, metrics, maintenance, memory) {
  const { min = 2, max = pool.members.length, high = 80, low = 20 } = policy;
  if (policy.stateless !== true || ![min,max].every(Number.isInteger) || min < 1 || max < min ||
      max > pool.members.length || !(low >= 0 && high > low) ||
      Object.keys(policy.members).length !== pool.members.length ||
      !pool.members.every(m => Object.hasOwn(policy.members,m.id) && policy.members[m.id] === m.createdAt))
    throw Error('invalid policy or deployment identities changed');
  const members = pool.members.map(m => {
    const source = metrics.sources.find(s => s.id === m.id)?.data;
    const tub = source?.tubs.find(t => t.name === pool.name);
    const probe = status.members.find(s => s.id === m.id);
    const host = source?.machine;
    return { ...m, online:!!host, healthy:probe?.healthy, reason:probe?.reason,
      cpu:tub?.containers ? tub.cpuPercent : null, load:host?.cpuPercent ?? null,
      blocked:maintenance.includes(m.id), free:host?.memory?.availableBytes ?? 0 };
  });
  const active = members.filter(m => !m.standby);
  const good = active.filter(m => m.healthy && !m.blocked);
  const spare = members.filter(m => m.standby && !m.blocked && m.online && m.load !== null &&
    m.free >= (policy.memoryMiB ?? 0)*1048576).sort((a,b) => a.load-b.load || b.free-a.free)[0];
  const action = (m, operation, minimum = min) => ({ id:m.id, createdAt:m.createdAt, operation, minimum });
  const drain = active.find(m => m.blocked && m.online && m.healthy);
  if (good.length < min && spare && (policy.heal === true || drain || active.length < min)) return action(spare,'wake');
  if (drain && good.length >= min) return action(drain,'sleep');
  if (drain) throw Error('insufficient spare capacity for maintenance');
  const bad = active.find(m => m.online && !m.healthy && !m.reason && !m.blocked);
  if (bad && policy.heal === true) return action(bad,'heal');
  if (good.length !== active.length || good.length < min) return;
  if (memory.evacuate) {
    const old = good.find(m => m.id === memory.evacuate);
    delete memory.evacuate;
    if (old && good.length > min) return action(old,"sleep");
  }
  if (policy.limits) {
    const next = good.find(m => memory.quotas?.[m.id] !== JSON.stringify([m.createdAt,policy.limits]));
    if (next && good.length > min) return { ...action(next,'quota'), limits:policy.limits };
    if (next && spare && active.length < max) return action(spare,'wake');
    if (next) throw Error('insufficient spare capacity for quota change');
  }
  if (good.some(m => m.cpu === null || m.load === null)) return;
  const average = good.reduce((n,m) => n+m.cpu,0)/good.length;
  const busiest = good.sort((a,b) => b.load-a.load)[0];
  if (active.length > max || (policy.scale && active.length > min && average < low))
    return action(busiest,'sleep');
  if (spare && active.length < max && policy.scale && average >= high) return action(spare,'wake');
  if (policy.balance && spare && busiest.load > 85 && busiest.load-spare.load >= 35 && active.length < max) {
    memory.evacuate = busiest.id;
    return action(spare,'wake');
  }
}
