// A saturated resource can stall the whole host. Match internal's five-minute
// load per core and available-memory calculation, without its service gauges.
/** @param {{ cpus:number, load:number[], memory:{totalBytes:number,availableBytes:number}|null, disk:{totalBytes:number,freeBytes:number}|null }} machine */
export function pressure({ cpus, load, memory, disk }) {
  /** @param {number} used @param {number} capacity */
  const ratio = (used, capacity) => Number.isFinite(capacity) && capacity > 0 && Number.isFinite(used) && used >= 0 ? used / capacity : null;
  const gauges = [
    { name: 'CPU load', icon: 'cpu', value: ratio(load[1], cpus) },
    { name: 'Memory', icon: 'memory', value: memory && Number.isFinite(memory.availableBytes) ? ratio(memory.totalBytes - memory.availableBytes, memory.totalBytes) : null },
    { name: 'Disk', icon: 'drive', value: disk && Number.isFinite(disk.freeBytes) ? ratio(disk.totalBytes - disk.freeBytes, disk.totalBytes) : null },
  ];
  let peak = null;
  for (const { name, value } of gauges) {
    if (value !== null && (!peak || value > peak.value)) peak = { name, value };
  }
  if (!peak) return { gauges, peak: null };
  const { value } = peak;
  const word = value >= 1 ? 'At capacity' : value >= .85 ? 'Critical' : value >= .6 ? 'Sweating' : value >= .25 ? 'Comfortable' : 'Barely awake';
  const tone = value >= .85 ? 'bad' : value >= .6 ? 'warn' : 'ok';
  return { gauges, peak: { ...peak, word, tone } };
}
