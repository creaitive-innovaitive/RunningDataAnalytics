import { requireAuth } from "./auth.js";
import { renderNav } from "./nav.js";
import { initTheme } from "./theme.js";
import { fmtMSS } from "./plan-engine.js";
import { estimateCurrent, buildMyPlan, startForWeek, parseISO, fmtClock } from "./my-plan.js";
import { listRuns, listGoals, addGoal, updateGoal, deleteGoal } from "./db.js";

initTheme();
renderNav("progress");
const user = await requireAuth();
document.getElementById("app-content").hidden = false;

let allRuns = [];
let goals = [];
const openPlans = new Set();

/* ── DISTANCE / TIME HELPERS ── */
function distanceLabel(km) {
  if (Math.abs(km - 5) < 0.01) return "5K";
  if (Math.abs(km - 10) < 0.01) return "10K";
  if (Math.abs(km - 21.0975) < 0.05) return "Half marathon";
  if (Math.abs(km - 42.195) < 0.05) return "Marathon";
  return km + " km";
}
function computeProgressPct(baselineSec, currentSec, targetSec) {
  if (currentSec == null) return null;
  if (baselineSec <= targetSec) return 100;
  const raw = ((baselineSec - currentSec) / (baselineSec - targetSec)) * 100;
  return Math.max(0, Math.min(100, raw));
}
/* ── LOAD / RELOAD ── */
async function reload() {
  [allRuns, goals] = await Promise.all([listRuns(user.uid), listGoals(user.uid)]);
  renderGoals();
}

/* ── GOAL CARDS ── */
function renderGoals() {
  const list = document.getElementById("goal-list");
  const active = goals.filter((g) => !g.archived);
  if (!active.length) {
    list.innerHTML = `<div class="empty-state">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/></svg>
      <p>No goals yet. Add a race target above to start tracking progress.</p>
    </div>`;
    return;
  }
  list.innerHTML = active.map(renderGoalCard).join("");

  list.querySelectorAll("[data-delete-goal]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Delete this goal?")) return;
      await deleteGoal(user.uid, btn.dataset.deleteGoal);
      await reload();
    });
  });
  list.querySelectorAll("[data-toggle-plan]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.togglePlan;
      if (openPlans.has(id)) openPlans.delete(id);
      else openPlans.add(id);
      renderGoals();
    });
  });
  list.querySelectorAll("[data-plan-form]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      await savePlanSettings(form);
    });
  });
  list.querySelectorAll(".tp-week-header[data-week-id]").forEach((el) => {
    el.addEventListener("click", () => {
      const detail = el.nextElementSibling;
      const chev = el.querySelector(".tp-week-chevron");
      const open = detail.classList.toggle("open");
      chev.classList.toggle("open", open);
    });
  });
}

function renderGoalCard(g) {
  const current = estimateCurrent(allRuns, g.distanceKm);
  const hasBaseline = g.baselineTimeSec != null;
  const pct = hasBaseline ? computeProgressPct(g.baselineTimeSec, current ? current.time : null, g.targetTimeSec) : null;
  const achieved = current != null && current.time <= g.targetTimeSec;
  const raceDateStr = g.raceDateISO
    ? new Date(g.raceDateISO + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
    : null;

  const progressBlock =
    pct == null
      ? `<div class="goal-estimated-note">Log a run to start tracking progress toward this goal.</div>`
      : `
      <div class="progress-stats">
        <span class="progress-pct">${Math.round(pct)}%</span>
        <span class="progress-label">to goal</span>
      </div>
      <div class="progress-bar-goal"><div class="progress-bar-goal-inner" style="width:${pct}%"></div></div>
      <div class="goal-compare">
        <div class="goal-compare-item"><div class="metric-label">Baseline</div><div class="goal-compare-val">${fmtClock(g.baselineTimeSec)}</div></div>
        <div class="goal-compare-item"><div class="metric-label">Current${current && current.source === "estimated" ? " (est.)" : ""}</div><div class="goal-compare-val">${current ? fmtClock(current.time) : "—"}</div></div>
        <div class="goal-compare-item"><div class="metric-label">Target</div><div class="goal-compare-val">${fmtClock(g.targetTimeSec)}</div></div>
      </div>
      ${achieved ? `<div class="goal-badge-achieved">🏆 Goal achieved</div>` : ""}
      ${current && current.source === "estimated" ? `<div class="goal-estimated-note">Estimated from your other runs via the Riegel formula — log a run at this distance for a more precise reading.</div>` : ""}
    `;

  const isOpen = openPlans.has(g.id);
  const planPanel = isOpen ? renderPlanPanel(g) : "";

  return `
    <div class="goal-card">
      <div class="goal-header">
        <div>
          <div class="goal-name">${escapeHtml(g.raceName)}</div>
          <div class="goal-sub">${distanceLabel(g.distanceKm)} · Target ${fmtClock(g.targetTimeSec)}${raceDateStr ? " · " + raceDateStr : ""}</div>
        </div>
        <button class="goal-menu-btn" data-delete-goal="${g.id}" aria-label="Delete goal">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
        </button>
      </div>
      ${progressBlock}
      <div class="goal-plan-link">
        <button class="btn btn-sm" data-toggle-plan="${g.id}">${isOpen ? "Hide" : "My"} training plan</button>
      </div>
      ${planPanel}
    </div>
  `;
}

function escapeHtml(s) {
  const div = document.createElement("div");
  div.textContent = s;
  return div.innerHTML;
}

/* ── MY TRAINING PLAN ── */
// The weekly days chosen on the Tools page (kept per device) apply here too.
function savedSchedule(distanceKm) {
  try {
    return JSON.parse(localStorage.getItem("rda-plan-schedule-" + (distanceKm > 15 ? "h-" : "10k")));
  } catch {
    return null;
  }
}

const shortDate = (iso) => parseISO(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

const badgeMap = {
  easy: { cls: "tp-badge-easy", label: "Easy" },
  long: { cls: "tp-badge-long", label: "Long" },
  intervals: { cls: "tp-badge-intervals", label: "Intervals" },
  tempo: { cls: "tp-badge-tempo", label: "Threshold" },
  strength: { cls: "tp-badge-strength", label: "Strength" },
  race: { cls: "tp-badge-race", label: "Race" },
  rest: { cls: "tp-badge-rest", label: "Rest" },
};

function renderDay(day) {
  const bm = badgeMap[day.t] || badgeMap.rest;
  const done = day.runs.map((r) => `<div class="plan-done">✓ ${r.distanceKm} km in ${fmtClock(r.durationSec)} · ${fmtMSS(r.paceSecPerKm)}/km</div>`).join("");
  return `<div class="tp-day-row${day.isToday ? " is-today" : ""}"><div class="tp-day-name">${day.d}</div><span class="tp-day-badge ${bm.cls}">${bm.label}</span><div class="tp-day-work${day.t === "rest" ? " is-rest" : ""}">${day.w}${done}</div></div>`;
}

function renderWeek(w, goalId, currentWeek) {
  const open = w.week === currentWeek ? " open" : "";
  const km = w.week <= currentWeek ? `${Math.round(w.doneKm)} / ${w.km}` : w.km;
  return `<div class="tp-week-row">
    <div class="tp-week-header" data-week-id="plan-${goalId}-w${w.week}"><span class="tp-week-num">Week ${w.week}</span><span class="tp-week-focus">${w.focus}<span class="plan-week-date">from ${shortDate(w.days[0].dateISO)}</span></span><span class="tp-week-km">${km}</span><span class="tp-week-chevron${open}">▶</span></div>
    <div class="tp-week-detail${open}"><div class="tp-day-grid">${w.days.map(renderDay).join("")}</div></div>
  </div>`;
}

const BASIS_TEXT = {
  chosen: "Week set by you",
  "race date": "Week counted back from your race date",
  "recent running": "Week matched to your recent weekly distance",
};
const SOURCE_TEXT = { entered: "entered by you", logged: "from your logged runs", estimated: "estimated from your recent runs", assumed: "assumed until you log a run" };

function durationFields(prefix, sec) {
  const parts = sec ? [Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), Math.round(sec % 60)] : ["", "", ""];
  return `<div class="duration-inputs">${["h", "m", "s"]
    .map((k, i) => `<input type="number" name="${prefix}-${k}" inputmode="numeric" min="0" max="${i ? 59 : 23}" value="${parts[i]}" aria-label="${["Hours", "Minutes", "Seconds"][i]}">`)
    .join("")}</div><div class="duration-labels"><span>Hours</span><span>Mins</span><span>Secs</span></div>`;
}

function renderPlanPanel(g) {
  const plan = buildMyPlan(g, allRuns, { schedule: savedSchedule(g.distanceKm) });
  const settings = g.plan || {};
  const earlier = plan.weeks.filter((w) => w.week < plan.currentWeek);
  const ahead = plan.weeks.filter((w) => w.week >= plan.currentWeek);

  const status = plan.finished ? "Plan complete" : plan.notStarted ? `Starts ${shortDate(plan.weeks[0].days[0].dateISO)}` : `Week ${plan.currentWeek} of ${plan.totalWeeks}`;
  const mismatch =
    Math.abs(plan.volumeWeek - plan.currentWeek) >= 2 && plan.basis !== "recent running"
      ? `<div class="goal-estimated-note">Your last 4 weeks average ${Math.round(plan.avgKm)} km, which is closer to week ${plan.volumeWeek}.</div>`
      : "";

  const paces = [["Race pace", plan.paces.race], ["Intervals", plan.paces.intC], ["Threshold", plan.paces.thresh], ["Easy / Long", plan.paces.easy]]
    .map(([label, sec]) => `<div class="tp-pace-card"><div class="tp-pace-label">${label}</div><div class="tp-pace-val">${fmtMSS(sec)}</div><div class="tp-pace-sub">per km</div></div>`)
    .join("");

  return `
    <div class="my-plan">
      <div class="my-plan-status">${status}</div>
      <div class="field-hint">${BASIS_TEXT[plan.basis]}. Current time ${fmtClock(plan.currentTimeSec)}, ${SOURCE_TEXT[plan.currentSource]}.</div>
      ${mismatch}
      <details class="my-plan-settings">
        <summary>Update my progress</summary>
        <form data-plan-form="${g.id}">
          <div class="form-row-2 form-field">
            <div class="form-field"><label>Week I'm on</label><input type="number" name="week" inputmode="numeric" min="1" max="30" value="${settings.startISO ? plan.currentWeek : ""}" placeholder="Auto"></div>
            <div class="form-field"><label>Plan length (weeks)</label><input type="number" name="weeks" inputmode="numeric" min="8" max="30" value="${plan.totalWeeks}" required></div>
          </div>
          <div class="form-field"><label>Race date</label><input type="date" name="date" value="${g.raceDateISO || ""}"></div>
          <div class="form-field"><label>Target time</label>${durationFields("target", g.targetTimeSec)}</div>
          <div class="form-field"><label>Current time (blank = from my runs)</label>${durationFields("current", settings.currentTimeSec)}</div>
          <button type="submit" class="btn btn-primary btn-block">Update plan</button>
        </form>
      </details>
      <div class="tp-pace-grid">${paces}</div>
      ${earlier.length ? `<details class="my-plan-settings"><summary>Earlier weeks (${earlier.length})</summary><div class="tp-week-list">${earlier.map((w) => renderWeek(w, g.id, plan.currentWeek)).join("")}</div></details>` : ""}
      <div class="tp-week-list">${ahead.map((w) => renderWeek(w, g.id, plan.currentWeek)).join("")}</div>
    </div>
  `;
}

async function savePlanSettings(form) {
  const num = (name) => parseInt(form.elements[name].value) || 0;
  const seconds = (prefix) => num(`${prefix}-h`) * 3600 + num(`${prefix}-m`) * 60 + num(`${prefix}-s`);
  const goal = goals.find((g) => g.id === form.dataset.planForm);
  const totalWeeks = Math.max(8, Math.min(30, num("weeks")));
  const week = Math.min(num("week"), totalWeeks);
  await updateGoal(user.uid, goal.id, {
    targetTimeSec: seconds("target") || goal.targetTimeSec,
    raceDateISO: form.elements.date.value || null,
    plan: { totalWeeks, startISO: week > 0 ? startForWeek(week) : null, currentTimeSec: seconds("current") || null },
  });
  await reload();
}

/* ── ADD GOAL FORM ── */
document.getElementById("g-distance").addEventListener("change", (e) => {
  document.getElementById("g-distance-custom-wrap").style.display = e.target.value === "custom" ? "" : "none";
});

document.getElementById("goal-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const distSel = document.getElementById("g-distance").value;
  const distanceKm = distSel === "custom" ? parseFloat(document.getElementById("g-distance-custom").value) : parseFloat(distSel);
  const targetTimeSec = (parseInt(document.getElementById("g-h").value) || 0) * 3600 + (parseInt(document.getElementById("g-m").value) || 0) * 60 + (parseInt(document.getElementById("g-s").value) || 0);
  if (!distanceKm || !targetTimeSec) return;

  const current = estimateCurrent(allRuns, distanceKm);

  await addGoal(user.uid, {
    raceName: document.getElementById("g-name").value,
    distanceKm,
    targetTimeSec,
    raceDateISO: document.getElementById("g-date").value || null,
    baselineTimeSec: current ? current.time : null,
    baselineSource: current ? current.source : null,
  });

  document.getElementById("goal-form").reset();
  document.getElementById("g-distance-custom-wrap").style.display = "none";
  await reload();
});

await reload();
