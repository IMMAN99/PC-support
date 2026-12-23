// Office "open now" with public holidays and the days the owner closes:  node --test tools/test_site_office.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../assets/js/site/app.js'), 'utf8');
const block = src.slice(src.indexOf('const OFFICE_HOLIDAYS'), src.indexOf('function renderOfficeNow'));
const load = () => {
  const box = { K: k => k, T: (k, v) => k + (v ? ':' + v.day : ''), fmtNum: String, CAL_MONTH_KEYS: Array.from({ length: 12 }, (_, i) => 'm' + (i + 1)), Intl, Date, Object, Number };
  vm.runInNewContext(block + '\nthis.api = { officeStatus, officeClosedOn, OFFICE_HOLIDAYS, setClosed(d) { OFFICE_CLOSED = d; } };', box);
  return box.api;
};
const at = (o, iso) => { const s = o.officeStatus(new Date(iso)); return [s.open, s.sub]; };

test('a public holiday closes the office on a working day', () => {
  const o = load();
  assert.deepEqual(at(o, '2026-12-23T08:00:00Z'), [false, 'office.status.day:office.day.sat']);   // Wed 2 Dey 1405
  assert.deepEqual(at(o, '2026-12-22T08:00:00Z'), [true, 'office.status.until']);
});
test('a day the owner closes is closed at once, and opens again when it is taken back', () => {
  const o = load();
  o.setClosed(['1405-10-05']);
  assert.deepEqual(at(o, '2026-12-26T08:00:00Z'), [false, 'office.status.day:office.day.sun']);
  assert.equal(o.officeClosedOn(1405, 10, 5), true);
  assert.equal(o.officeClosedOn(1405, 10, 6), false);
  o.setClosed([]);
  assert.equal(at(o, '2026-12-26T08:00:00Z')[0], true);
});
test('after a long closure the next open day is named with its date, not only its weekday', () => {
  const o = load();
  o.setClosed(['1405-10-05', '1405-10-06', '1405-10-07', '1405-10-08', '1405-10-09']);
  assert.deepEqual(at(o, '2026-12-23T08:00:00Z'), [false, 'office.status.day:office.day.sat 12 m10']);
});
test('every holiday is a real date, written once, in order', () => {
  const h = [...load().OFFICE_HOLIDAYS];
  assert.ok(h.length > 20 && h.every(d => /^14\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(d)));
  assert.deepEqual(h, [...new Set(h)].sort());
});
test('closing a day picks another one only while the calendar is in sight', () => {
  const fn = src.slice(src.indexOf('function setOfficeClosed'), src.indexOf('function startPresencePolling'));
  const picked = step => {
    let n = 0;
    const box = { document: { getElementById: id => ({ classList: { contains: () => id !== 'bookingStep' + step } }) }, renderOfficeNow() {}, initBookingCalendar() { n++; }, selectedBookingDateObj: {} };
    vm.runInNewContext('let OFFICE_CLOSED = [];' + fn + "\nsetOfficeClosed(['1405-10-05']);", box);
    return n;
  };
  assert.deepEqual([1, 2, 3, 4].map(picked), [0, 1, 0, 0]);
});
test('a day that closed while the form was open is not sent', () => {
  const at0 = src.indexOf('async function confirmBooking');
  const guard = src.indexOf('officeClosedOn(day.jy', at0), send = src.indexOf('submitServiceRequest(', at0);
  assert.ok(guard > at0 && guard < send);
});
test('the server and the site know the same holidays', () => {
  const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../backend/src/reservations/office-days.ts'), 'utf8');
  const list = server.slice(server.indexOf('OFFICE_HOLIDAYS'), server.indexOf('];'));
  assert.deepEqual(list.match(/14\d\d-\d\d-\d\d/g), [...load().OFFICE_HOLIDAYS]);
});
