import test from "node:test";
import assert from "node:assert/strict";
import { buildMyPlan, estimateCurrent, startForWeek, fmtClock } from "../js/my-plan.js";

const today = new Date(2026, 11, 30); // a Wednesday
const goal = { distanceKm: 21.0975, targetTimeSec: 6600, raceDateISO: null };
const run = (dateISO, distanceKm, durationSec) => ({ dateISO, distanceKm, durationSec, paceSecPerKm: durationSec / distanceKm });

test("a chosen week skips the earlier phases and advances with the calendar", () => {
  const g = { ...goal, plan: { totalWeeks: 10, startISO: startForWeek(4, today) } };
  assert.equal(buildMyPlan(g, [], { today }).currentWeek, 4);
  assert.equal(buildMyPlan(g, [], { today: new Date(2027, 0, 6) }).currentWeek, 5);
});

test("counts back from the race date", () => {
  const plan = buildMyPlan({ ...goal, raceDateISO: "2027-02-07", plan: { totalWeeks: 10 } }, [], { today });
  assert.equal(plan.currentWeek, 5);
  assert.equal(plan.weeks.at(-1).days.at(-1).dateISO, "2027-02-07");
});

test("with no date, more recent running means a later week", () => {
  const heavy = [0, 1, 2, 3].flatMap((w) => [1, 2, 3].map((d) => run(`2026-12-${String(28 - 7 * w - d).padStart(2, "0")}`, 13, 4700)));
  const g = { ...goal, plan: { totalWeeks: 16 } };
  assert.equal(buildMyPlan(g, [], { today }).currentWeek, 1);
  assert.ok(buildMyPlan(g, heavy, { today }).currentWeek > 4);
});

test("marks logged runs against their day", () => {
  const g = { ...goal, plan: { totalWeeks: 10, startISO: startForWeek(3, today) } };
  const week = buildMyPlan(g, [run("2026-12-28", 8, 2800)], { today }).weeks[2];
  assert.equal(week.doneKm, 8);
  assert.equal(week.days[0].runs.length, 1);
});

test("ignores very short and stale runs when estimating", () => {
  const runs = [run("2026-12-20", 1, 200), run("2026-03-01", 10, 2400), run("2026-12-21", 10, 3000)];
  assert.equal(Math.round(estimateCurrent(runs, 10, today).time), 3000);
  assert.equal(fmtClock(6600), "1:50:00");
});
