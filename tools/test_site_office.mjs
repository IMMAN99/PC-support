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
  const box = { K: k => k, T: (k, v) => k + (v ? ':' + (v.day || v.time) : ''), fmtNum: String, CAL_MONTH_KEYS: Array.from({ length: 12 }, (_, i) => 'm' + (i + 1)), Intl, Date, Object, Number };
  vm.runInNewContext(block + '\nthis.api = { officeStatus, officeClosedOn, OFFICE_HOLIDAYS, setClosed(d) { OFFICE_CLOSED = d; }, setEarly(d) { OFFICE_EARLY = d; }, officeSlotOpen };', box);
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
    vm.runInNewContext('let OFFICE_CLOSED = [], OFFICE_EARLY = {};' + fn + "\nsetOfficeClosed(['1405-10-05'], {});", box);
    return n;
  };
  assert.deepEqual([1, 2, 3, 4].map(picked), [0, 1, 0, 0]);
});
test('a day that closed while the form was open is not sent', () => {
  const at0 = src.indexOf('async function confirmBooking');
  const guard = src.indexOf('officeSlotOpen(day.jy', at0), send = src.indexOf('submitServiceRequest(', at0);
  assert.ok(guard > at0 && guard < send);
});
test('the server and the site know the same holidays', () => {
  const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../backend/src/reservations/office-days.ts'), 'utf8');
  const list = server.slice(server.indexOf('OFFICE_HOLIDAYS'), server.indexOf('];'));
  assert.deepEqual(list.match(/14\d\d-\d\d-\d\d/g), [...load().OFFICE_HOLIDAYS]);
});
test('a day that closes early: open until then, closed after, and only a slot that ends by then can be chosen', () => {
  const o = load();
  o.setEarly({ '1405-10-05': '14:00' });
  assert.deepEqual(at(o, '2026-12-26T08:00:00Z'), [true, 'office.status.until.early:14:00']);
  assert.deepEqual(at(o, '2026-12-26T10:30:00Z'), [false, 'office.status.day:office.day.sun']);   // 14:00 in Tehran
  assert.deepEqual([o.officeSlotOpen(1405, 10, 5, 0), o.officeSlotOpen(1405, 10, 5, 1), o.officeSlotOpen(1405, 10, 6, 1)], [true, false, true]);
  assert.equal(o.officeClosedOn(1405, 10, 5), false);
  o.setEarly({ '1405-10-05': '12:30' });
  assert.equal(o.officeClosedOn(1405, 10, 5), true);
  assert.deepEqual(at(o, '2026-12-26T08:00:00Z'), [true, 'office.status.until.early:12:30']);
});
test('the chosen Persian day is sent as a real date', () => {
  const i = src.indexOf('function bookingIsoDay'), box = { toGregorian: (jy, jm, jd) => (jm === 10 ? { gy: 2026, gm: 12, gd: 21 + jd } : { gy: 2027, gm: 3, gd: 20 }) };
  assert.ok(i > 0);
  vm.runInNewContext(src.slice(i, src.indexOf('\n', src.indexOf('}', src.indexOf('return', i)))) + '\nthis.iso = bookingIsoDay;', box);
  assert.deepEqual([box.iso({ jy: 1405, jm: 10, jd: 5 }), box.iso({ jy: 1405, jm: 12, jd: 29 })], ['2026-12-26', '2027-03-20']);
});
