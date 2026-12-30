import { fetchGoogleKeys, verifyIdToken } from "./firebase-token.js";
import { importRuns, downloadActivity } from "./garmin.js";

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = env.ALLOWED_ORIGINS.split(",").includes(origin);
    const cors = allowed
      ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Methods": "POST", Vary: "Origin" }
      : {};
    const reply = (status, body) => Response.json(body, { status, headers: cors });

    if (request.method === "OPTIONS") return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    if (request.method !== "POST" || !allowed) return reply(403, { error: "Not allowed" });
    if (!env.GARMIN_API_KEY || !env.ALLOWED_EMAIL) return reply(500, { error: "Worker secrets are not set" });

    let claims;
    try {
      const token = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
      claims = await verifyIdToken(token, { projectId: env.FIREBASE_PROJECT_ID, keys: await fetchGoogleKeys() });
    } catch {
      return reply(401, { error: "Sign in again, then retry" });
    }
    if (!claims.email_verified || claims.email.toLowerCase() !== env.ALLOWED_EMAIL.trim().toLowerCase()) {
      return reply(403, { error: "This Google account can't use Garmin import" });
    }

    try {
      const { since, existing, ignored, garminId } = await request.json();
      if (garminId !== undefined) {
        if (!/^\d{1,20}$/.test(garminId)) return reply(400, { error: "Bad activity" });
        const file = await downloadActivity({ apiKey: env.GARMIN_API_KEY.trim(), garminId });
        return new Response(file.body, { headers: { ...cors, "Content-Type": "application/zip" } });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return reply(400, { error: "Bad start date" });
      return reply(200, await importRuns({ apiKey: env.GARMIN_API_KEY.trim(), since, existing, ignored }));
    } catch (error) {
      return reply(502, { error: error.message });
    }
  },
};
