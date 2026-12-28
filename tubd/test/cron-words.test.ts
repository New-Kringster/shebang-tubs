import assert from 'node:assert/strict';
import test from 'node:test';
import { cronWords } from '../web/cron.js';

test('says the schedules people write in words', () => {
  const words: Record<string, string> = {
    '* * * * *': 'Every minute',
    '*/15 * * * *': 'Every 15 minutes',
    '0 * * * *': 'Every hour',
    '@hourly': 'Every hour',
    '15 * * * *': '15 minutes past every hour',
    '0 */6 * * *': 'Every 6 hours',
    '10 */6 * * *': 'Every 6 hours, 10 minutes past',
    '5 16 * * *': 'Every day at 16:05',
    '@daily': 'Every day at 00:00',
    '0 8,12,18 * * *': 'Every day at 08:00, 12:00 and 18:00',
    '30 3 * * sun': 'Every Sunday at 03:30',
    '30 3 * * 7': 'Every Sunday at 03:30',
    '0 9 * * 1-5': 'Every weekday at 09:00',
    '0 9 * * MON,thu': 'Every Monday and Thursday at 09:00',
    '0 9 * * 0,6': 'Every Saturday and Sunday at 09:00',
    '@monthly': 'On the 1st of each month at 00:00',
    '0 0 1,15,22 * *': 'On the 1st, 15th and 22nd of each month at 00:00',
    '0 0 11 * *': 'On the 11th of each month at 00:00',
  };
  for (const [expr, said] of Object.entries(words)) assert.equal(cronWords(expr), said, expr);
});

test('leaves a schedule it cannot say exactly to be shown as it is', () => {
  // Every 7 minutes and every 5 hours start over, so the words would be wrong.
  for (const expr of ['*/7 * * * *', '0 */5 * * *', '0 0 1 1 *', '@yearly', '0 0 1 * mon', '5-10 * * * *', '* 3 * * *', '0 9-17 * * *', '0 9 * * 1-5/2', '0 25 * * *', '', 'nonsense']) {
    assert.equal(cronWords(expr), undefined, expr);
  }
});
