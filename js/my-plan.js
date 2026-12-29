/* Personalised plan maths: works out where you are in a plan from dates and logged runs.
   DOM and Firebase free so it can be tested with node. */
import { computeTrainingPlan, remapWeekDays, DAY_ORDER } from "./plan-engine.js";

const DAY_MS = 86400000;
const RECENT_DAYS = 56;
const MIN_ESTIMATE_KM = 3; // very short runs make wildly optimistic predictions

export function parseISO(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}
export function toISO(date) {
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
}
export function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}
export function mondayOf(date) {
  return addDays(date, -((date.getDay() + 6) % 7));
}
export function fmtClock(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600),
    m = Math.floor((sec % 3600) / 60),
    s = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

const riegel = (t1, d1, d2) => t1 * Math.pow(d2 / d1, 1.06);

/** Best recent time at the distance, falling back to older runs if nothing is recent. */
export function estimateCurrent(runs, distanceKm, today = new Date()) {
  const usable = runs.filter((r) => r.durationSec > 0 && r.distanceKm >= Math.min(MIN_ESTIMATE_KM, distanceKm * 0.95));
  const cutoff = toISO(addDays(today, -RECENT_DAYS));
  const recent = usable.filter((r) => r.dateISO >= cutoff);
  const pool = recent.length ? recent : usable;
  if (!pool.length) return null;
  const logged = pool.filter((r) => Math.abs(r.distanceKm - distanceKm) <= distanceKm * 0.05);
  if (logged.length) return { time: Math.min(...logged.map((r) => r.durationSec)), source: "logged" };
  return { time: Math.min(...pool.map((r) => riegel(r.durationSec, r.distanceKm, distanceKm))), source: "estimated" };
}

export function recentWeeklyKm(runs, today = new Date()) {
  const from = toISO(addDays(today, -27)),
    to = toISO(today);
  return runs.filter((r) => r.dateISO >= from && r.dateISO <= to).reduce((sum, r) => sum + r.distanceKm, 0) / 4;
}

/** The furthest pre-taper week whose volume you are already running. */
export function weekFromVolume(weeks, taperLength, avgKm) {
  let match = 1;
  weeks.slice(0, weeks.length - taperLength).forEach((w) => {
    if (!w.focus.startsWith("Deload") && parseInt(w.km) <= avgKm + 2) match = w.week;
  });
  return match;
}

export function startForWeek(week, today = new Date()) {
  return toISO(addDays(mondayOf(today), -7 * (week - 1)));
}

export function defaultPlanWeeks(raceDateISO, today = new Date()) {
  if (!raceDateISO) return 12;
  return Math.max(8, Math.min(24, Math.ceil((parseISO(raceDateISO) - today) / (7 * DAY_MS)) || 8));
}

function weekOf(startISO, today) {
  return Math.round((mondayOf(today) - parseISO(startISO)) / (7 * DAY_MS)) + 1;
}

export function buildMyPlan(goal, runs, { today = new Date(), schedule = null } = {}) {
  const settings = goal.plan || {};
  const totalWeeks = settings.totalWeeks || defaultPlanWeeks(goal.raceDateISO, today);
  const estimate = estimateCurrent(runs, goal.distanceKm, today);
  const currentTimeSec = settings.currentTimeSec || (estimate ? estimate.time : goal.baselineTimeSec || goal.targetTimeSec * 1.1);
  const plan = computeTrainingPlan(goal.targetTimeSec, goal.distanceKm, currentTimeSec, totalWeeks);

  const remap = (weeks) => (schedule ? remapWeekDays(weeks, schedule) : weeks);
  const weeks = [...remap(plan.weeks.base), ...remap(plan.weeks.build), ...remap(plan.weeks.sharp), ...plan.weeks.taper];
  const avgKm = recentWeeklyKm(runs, today);

  let startISO = settings.startISO || null;
  let basis = "chosen";
  if (!startISO && goal.raceDateISO) {
    startISO = toISO(addDays(mondayOf(parseISO(goal.raceDateISO)), -7 * (totalWeeks - 1)));
    basis = "race date";
  } else if (!startISO) {
    startISO = startForWeek(weekFromVolume(weeks, plan.phases.taper, avgKm), today);
    basis = "recent running";
  }

  const rawWeek = weekOf(startISO, today);
  const currentWeek = Math.max(1, Math.min(weeks.length, rawWeek));
  const todayISO = toISO(today);

  const dated = weeks.map((w, i) => {
    const monday = addDays(parseISO(startISO), 7 * i);
    const from = toISO(monday),
      to = toISO(addDays(monday, 6));
    const done = runs.filter((r) => r.dateISO >= from && r.dateISO <= to);
    const days = w.days
      .map((day) => {
        const dateISO = toISO(addDays(monday, DAY_ORDER.indexOf(day.d)));
        return { ...day, dateISO, isToday: dateISO === todayISO, runs: done.filter((r) => r.dateISO === dateISO) };
      })
      .sort((a, b) => a.dateISO.localeCompare(b.dateISO));
    return { ...w, days, doneKm: done.reduce((sum, r) => sum + r.distanceKm, 0) };
  });

  return {
    totalWeeks,
    weeks: dated,
    currentWeek,
    notStarted: rawWeek < 1,
    finished: rawWeek > weeks.length,
    basis,
    avgKm,
    volumeWeek: weekFromVolume(weeks, plan.phases.taper, avgKm),
    currentTimeSec,
    currentSource: settings.currentTimeSec ? "entered" : estimate ? estimate.source : "assumed",
    paces: plan.paces,
  };
}
