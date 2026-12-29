import { GARMIN_WORKER_URL } from "./garmin-config.js";
import { addImportedRun, listIgnoredGarminIds } from "./db.js";

const HISTORY_DAYS = 90;

export const isGarminConfigured = Boolean(GARMIN_WORKER_URL);

export async function importFromGarmin(user, runs) {
  const since = new Date(Date.now() - HISTORY_DAYS * 86400000).toISOString().slice(0, 10);
  const res = await fetch(GARMIN_WORKER_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${await user.getIdToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      since,
      existing: runs.map(({ garminId, dateISO, distanceKm }) => ({ garminId, dateISO, distanceKm })),
      ignored: await listIgnoredGarminIds(user.uid),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Import failed (${res.status})`);
  for (const run of data.runs) await addImportedRun(user.uid, { ...run, type: "easy", notes: null });
  return { added: data.runs.length, remaining: data.remaining };
}
