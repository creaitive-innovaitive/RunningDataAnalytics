import { GARMIN_WORKER_URL } from "./garmin-config.js";
import { addImportedRun, listIgnoredGarminIds } from "./db.js";
import { unzipFit, parseFit } from "./fit.js";

const HISTORY_DAYS = 90;

export const isGarminConfigured = Boolean(GARMIN_WORKER_URL);

async function callWorker(user, body) {
  return fetch(GARMIN_WORKER_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const sampleCache = new Map();

/** Second-by-second [time, metres, heart rate] for one imported run. */
export async function fetchSamples(user, garminId) {
  if (!sampleCache.has(garminId)) {
    const res = await callWorker(user, { garminId });
    if (!res.headers.get("Content-Type")?.includes("application/zip")) {
      const { error } = await res.json().catch(() => ({}));
      // A Worker deployed before this feature treats the request as an import.
      throw new Error(error === "Bad start date" ? "The Cloudflare Worker needs redeploying (see README)" : error || `Download failed (${res.status})`);
    }
    sampleCache.set(garminId, parseFit(await unzipFit(await res.arrayBuffer())));
  }
  return sampleCache.get(garminId);
}

export async function importFromGarmin(user, runs) {
  const since = new Date(Date.now() - HISTORY_DAYS * 86400000).toISOString().slice(0, 10);
  const res = await callWorker(user, {
    since,
    existing: runs.map(({ garminId, dateISO, distanceKm }) => ({ garminId, dateISO, distanceKm })),
    ignored: await listIgnoredGarminIds(user.uid),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Import failed (${res.status})`);
  for (const run of data.runs) await addImportedRun(user.uid, { ...run, type: "easy", notes: null });
  return { added: data.runs.length, remaining: data.remaining };
}
