const BASE_URL = "https://personal.connectapi.garmin.com";
const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
const PAGE_SIZE = 100;
const MAX_PAGES = 5;
// Cloudflare's free plan allows 50 outgoing requests per call, and each new run
// needs one detail request for its minimum heart rate.
export const MAX_NEW_RUNS = 30;

let cached = null;

async function getToken(apiKey, fetcher) {
  if (cached && cached.apiKey === apiKey && cached.expires - Date.now() / 1000 > 3600) return cached.token;
  const res = await fetcher(BASE_URL + TOKEN_PATH, { method: "POST", headers: { Authorization: `ApiKey ${apiKey}` } });
  if (!res.ok) throw new Error(`Garmin rejected the API key (${res.status}). It may have expired.`);
  const token = (await res.text()).trim();
  const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  cached = { apiKey, token, expires: payload.exp };
  return token;
}

async function getJson(path, token, fetcher) {
  const res = await fetcher(BASE_URL + path, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  if (!res.ok) throw new Error(`Garmin request failed (${res.status})`);
  return res.json();
}

// Garmin reports metres, seconds and a local "YYYY-MM-DD HH:MM:SS" start time.
export function toRun(activity) {
  const start = String(activity.startTimeLocal || "");
  if (!activity.activityId || !/^\d{4}-\d{2}-\d{2}/.test(start) || !(activity.distance > 0) || !(activity.duration > 0)) return null;
  const bpm = (value) => (value > 0 ? Math.round(value) : null);
  return {
    garminId: String(activity.activityId),
    dateISO: start.slice(0, 10),
    timeOfDay: start.slice(11, 16) || null,
    distanceKm: Math.round(activity.distance / 10) / 100,
    durationSec: Math.round(activity.duration),
    hrMax: bpm(activity.maxHR),
    hrMin: bpm(activity.minHR),
    hrAvg: bpm(activity.averageHR),
  };
}

// Drops runs already imported, previously deleted, or typed in by hand
// (same day, within 200 m). Each hand-typed run only cancels one Garmin run.
export function filterNew(candidates, existing = [], ignored = []) {
  const ids = new Set([...ignored, ...existing.map((r) => r.garminId).filter(Boolean)].map(String));
  const manual = existing.filter((r) => !r.garminId);
  return candidates.filter((run) => {
    if (ids.has(run.garminId)) return false;
    const match = manual.findIndex((m) => m.dateISO === run.dateISO && Math.abs(m.distanceKm - run.distanceKm) <= 0.2);
    if (match < 0) return true;
    manual.splice(match, 1);
    return false;
  });
}

// The original activity file (a ZIP), passed to the browser to read.
export async function downloadActivity({ apiKey, garminId, fetcher = (...args) => fetch(...args) }) {
  const token = await getToken(apiKey, fetcher);
  const res = await fetcher(`${BASE_URL}/download-service/files/activity/${garminId}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/zip, application/x-zip-compressed, application/octet-stream" },
  });
  if (!res.ok) throw new Error(`Garmin request failed (${res.status})`);
  return res;
}

export async function importRuns({ apiKey, since, existing, ignored, fetcher = (...args) => fetch(...args) }) {
  const token = await getToken(apiKey, fetcher);

  const activities = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ start: page * PAGE_SIZE, limit: PAGE_SIZE, startDate: since, activityType: "running" });
    const batch = await getJson(`/activitylist-service/activities/search/activities?${query}`, token, fetcher);
    if (!Array.isArray(batch)) throw new Error("Garmin returned an unexpected format");
    activities.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }

  const runs = activities.map(toRun).filter(Boolean);
  // Field names only, never values, so a format change is easy to diagnose.
  if (activities.length && !runs.length) throw new Error(`Unrecognised Garmin fields: ${Object.keys(activities[0]).join(", ")}`);

  const fresh = filterNew(runs, existing, ignored);
  const selected = fresh.slice(0, MAX_NEW_RUNS);
  for (let i = 0; i < selected.length; i += 5) {
    await Promise.all(
      selected.slice(i, i + 5).map(async (run) => {
        if (run.hrMin) return;
        try {
          const detail = await getJson(`/activity-service/activity/${run.garminId}`, token, fetcher);
          run.hrMin = detail?.summaryDTO?.minHR > 0 ? Math.round(detail.summaryDTO.minHR) : null;
        } catch {
          // Minimum HR is optional; keep the run without it.
        }
      })
    );
  }
  return { runs: selected, remaining: fresh.length - selected.length };
}
