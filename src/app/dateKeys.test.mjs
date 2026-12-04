// Month/day keys from the real ledger.ts. Must pass in every timezone:
//   TZ=America/Chicago node src/app/dateKeys.test.mjs
import assert from 'node:assert/strict';
import { localDateStr, localMonthStr, formatBillDate } from './ledger.ts';

// The bug that started it all: new Date("2026-06-01") is UTC midnight, which
// is 31 May anywhere west of UTC, so day-01 bills fell out of their own month.
for (const day of ['01', '02', '15', '28', '30']) {
  assert.equal(localMonthStr(`2026-06-${day}`), '2026-06', `2026-06-${day} files under June`);
}
assert.equal(localDateStr('2026-06-01'), '2026-06-01');
assert.equal(formatBillDate('2026-06-01'), '01 Jun 2026', 'and displays as the 1st');
for (const junk of ['', 'N/A', 'not a date', null, undefined, 123]) {
  assert.equal(localMonthStr(junk), '', `${JSON.stringify(junk)} gives no month, never "NaN-NaN"`);
}
console.log(`✓ date key checks pass (TZ=${process.env.TZ || 'system'})`);
