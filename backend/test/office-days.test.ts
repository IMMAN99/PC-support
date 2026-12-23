import "./env.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { closedFrom, isClosedAt, openDays, openSlots, smsDate, smsTime, tehranAt, tehranIso, tehranKey } from "../src/reservations/office-days.js";
import { SETTING_KEYS } from "../src/policy/load.js";

describe("office days, in Tehran time", () => {
  it("names a moment by its Tehran day", () => {
    const at = new Date("2026-12-25T21:00:00Z"); // 00:30 on Saturday in Tehran
    assert.deepEqual([tehranIso(at), tehranKey(at)], ["2026-12-26", "1405-10-05"]);
    assert.equal(tehranAt("2026-12-26", 10).toISOString(), "2026-12-26T06:30:00.000Z");
    assert.deepEqual([smsDate(tehranAt("2026-12-26", 10)), smsTime(tehranAt("2026-12-26", 9.5))], ["۱۴۰۵/۱۰/۰۵", "۰۹:۳۰"]);
  });
  it("a slot can be chosen on a working day, if it ends before the office closes", () => {
    assert.deepEqual(openSlots("2026-12-26", []), [0, 1]);
    assert.deepEqual(openSlots("2026-12-26", ["1405-10-05"]), []);
    assert.deepEqual(openSlots("2026-12-26", ["1405-10-05T15:00"]), [0]);
    assert.deepEqual(openSlots("2026-12-26", ["1405-10-05T13:00"]), [0]);
    assert.deepEqual(openSlots("2026-12-26", ["1405-10-05T12:30"]), []);
    assert.deepEqual(openSlots("2026-12-26", ["1405-10-06"]), [0, 1]);
    assert.deepEqual([openSlots("2026-12-23", []), openSlots("2026-12-24", []), openSlots("2026-12-25", [])], [[], [], []]); // holiday, Thursday, Friday
  });
  it("a time is closed from the closing time on", () => {
    assert.deepEqual([closedFrom("2026-12-26", ["1405-10-05T14:30"]), closedFrom("2026-12-26", ["1405-10-05"]), closedFrom("2026-12-26", [])], [870, 0, null]);
    const c = ["1405-10-05T14:00"];
    assert.deepEqual([13, 13.99, 14, 16].map((h) => isClosedAt(tehranAt("2026-12-26", h), c)), [false, false, true, true]);
    assert.equal(isClosedAt(tehranAt("2026-12-25", 14), c), false);
  });
  it("the days on offer start today, end after 60 days and drop a slot that is over", () => {
    assert.deepEqual(openDays([], new Date("2026-12-23T08:00:00Z"))[0], { day: "2026-12-26", slots: [0, 1] });
    const first = (h: number) => openDays([], tehranAt("2026-12-26", h))[0];
    assert.deepEqual([first(12.9), first(13), first(17)], [{ day: "2026-12-26", slots: [0, 1] }, { day: "2026-12-26", slots: [1] }, { day: "2026-12-27", slots: [0, 1] }]);
    assert.ok(openDays([], tehranAt("2026-12-26", 9)).every((d) => d.day <= "2027-02-24" && d.slots.length));
  });
  it("the setting takes whole days and half hours between 10:30 and 16:30, one entry a day", () => {
    const ok = SETTING_KEYS["office.closed_days"].valid;
    for (const v of [[], ["1405-10-05"], ["1405-10-05T10:30"], ["1405-10-05T16:30", "1405-10-06"]]) assert.equal(ok(v), true, String(v));
    for (const v of [["1405-10-05T10:00"], ["1405-10-05T17:00"], ["1405-10-05T14:15"], ["1405-10-05", "1405-10-05T14:00"], ["1405-10-05T"], ["1405-13-01"]]) assert.equal(ok(v), false, String(v));
  });
});
