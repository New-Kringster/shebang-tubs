// The headline is an actual reading. Compare severity before utilization so a
// healthy disk cannot conceal a CPU or memory warning.
export const pressureBands = {
  'CPU load': { warning: 0.60, critical: 0.85 },
  Memory: { warning: 0.60, critical: 0.85 },
  Disk: { warning: 0.90, critical: 0.95 },
};

/** @param {{ cpus:number, load:number[], memory:{totalBytes:number,availableBytes:number}|null, disk:{totalBytes:number,freeBytes:number}|null }} machine */
export function pressure({ cpus, load, memory, disk }) {
  /** @param {number} used @param {number} capacity */
  const ratio = (used, capacity) => Number.isFinite(capacity) && capacity > 0 && Number.isFinite(used) && used >= 0 ? used / capacity : null;
  /** @param {keyof typeof pressureBands} name @param {string} icon @param {number|null} value */
  function gauge(name, icon, value) {
    const { warning, critical } = pressureBands[name];
    const severity = value === null ? -1 : value >= critical ? 2 : value >= warning ? 1 : 0;
    return { name, icon, value, severity, tone: ['ok', 'warn', 'bad'][severity] ?? 'off' };
  }
  const gauges = [
    gauge('CPU load', 'cpu', ratio(load[1], cpus)),
    gauge('Memory', 'memory', memory && Number.isFinite(memory.availableBytes) ? ratio(memory.totalBytes - memory.availableBytes, memory.totalBytes) : null),
    gauge('Disk', 'drive', disk && Number.isFinite(disk.freeBytes) ? ratio(disk.totalBytes - disk.freeBytes, disk.totalBytes) : null),
  ];
  const { name, value, severity, tone } = gauges.reduce((a, b) =>
    b.severity > a.severity || (b.severity === a.severity && (b.value ?? -1) > (a.value ?? -1)) ? b : a);
  if (value === null) return { gauges, peak: null };
  const word = value >= 1 ? 'At capacity' : severity === 2 ? 'Critical' : severity === 1 ? 'Sweating' : value >= .25 ? 'Comfortable' : 'Barely awake';
  return { gauges, peak: { name, value, word, tone } };
}
