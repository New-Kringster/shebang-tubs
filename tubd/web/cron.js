// @ts-check
// A task's schedule in words. tubd reads and runs it (src/tasks.ts); this only
// says what it means, for the ones people write. Anything else is undefined
// and the page shows the expression itself.

/** @type {Record<string, string>} */
const MACROS = { '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *' };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHORT = DAYS.map((d) => d.slice(0, 3).toLowerCase());

/** @param {number} n */
const nth = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
/** @param {string[]} list */
const and = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

/** Plain numbers in a field, such as 8 or 8,12. @param {string} text @param {number} max @returns {number[] | undefined} */
function numbers(text, max) {
  const list = text.split(',').map((x) => (/^\d+$/.test(x) ? Number(x) : NaN));
  return list.every((n) => n <= max) ? [...new Set(list)].sort((a, b) => a - b) : undefined;
}

/** @param {string} text @returns {string | undefined} */
function weekdays(text) {
  if (text === '*') return 'day';
  /** @type {Set<number>} */
  const on = new Set();
  for (const part of text.toLowerCase().split(',')) {
    const ends = part.split('-').map((x) => (SHORT.includes(x) ? SHORT.indexOf(x) : /^[0-7]$/.test(x) ? Number(x) : NaN));
    const [from = NaN, to = from] = ends;
    if (ends.length > 2 || Number.isNaN(from) || Number.isNaN(to) || from > to) return undefined;
    for (let d = from; d <= to; d++) on.add(d % 7);
  }
  if (on.size === 7) return 'day';
  if (on.size === 5 && !on.has(0) && !on.has(6)) return 'weekday';
  // The week starts on Monday, as people say it.
  return and([...on].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => /** @type {string} */ (DAYS[d])));
}

/**
 * "Every day at 08:00", or undefined for a schedule too particular to say.
 * @param {string} expr
 * @param {(hour: number, minute: number) => string} [time]
 */
export function cronWords(expr, time = (hour, minute) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`) {
  const parts = (MACROS[expr.trim().toLowerCase()] ?? expr.trim()).split(/\s+/);
  if (parts.length !== 5) return undefined;
  const [minute = '', hour = '', date = '', month = '', week = ''] = parts;
  if (month !== '*' || (date !== '*' && week !== '*')) return undefined;
  const everyDay = date === '*' && week === '*';
  const step = /^\*\/(\d+)$/;
  if (hour === '*' && everyDay) {
    if (minute === '*' || minute === '*/1') return 'Every minute';
    const each = Number(step.exec(minute)?.[1]);
    // Every 7 minutes starts over each hour, so it is not every 7 minutes.
    if (each && 60 % each === 0) return `Every ${each} minutes`;
    const at = numbers(minute, 59);
    if (at?.length === 1) return at[0] ? `${at[0]} minute${at[0] === 1 ? '' : 's'} past every hour` : 'Every hour';
    return undefined;
  }
  const at = numbers(minute, 59);
  if (at?.length !== 1) return undefined;
  const past = at[0] ?? 0;
  const each = Number(step.exec(hour)?.[1]);
  if (each > 1 && 24 % each === 0 && everyDay) return `Every ${each} hours${past ? `, ${past} minute${past === 1 ? '' : 's'} past` : ''}`;
  const hours = numbers(hour, 23);
  if (!hours || hours.length > 3) return undefined;
  const times = and(hours.map((x) => time(x, past)));
  if (date !== '*') {
    const dates = numbers(date, 31);
    return dates && dates.length <= 3 && !dates.includes(0) ? `On the ${and(dates.map(nth))} of each month at ${times}` : undefined;
  }
  const days = weekdays(week);
  return days && `Every ${days} at ${times}`;
}
