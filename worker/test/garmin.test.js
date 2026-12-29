import test from "node:test";
import assert from "node:assert/strict";
import { toRun, filterNew, importRuns, MAX_NEW_RUNS } from "../src/garmin.js";
import { verifyIdToken } from "../src/firebase-token.js";

const activity = (id, extra = {}) => ({ activityId: id, startTimeLocal: "2026-12-20 07:15:00", distance: 10012.4, duration: 3001.6, averageHR: 150, maxHR: 172, ...extra });
const b64 = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

test("converts Garmin units", () => {
  assert.deepEqual(toRun(activity(1)), { garminId: "1", dateISO: "2026-12-20", timeOfDay: "07:15", distanceKm: 10.01, durationSec: 3002, hrMax: 172, hrMin: null, hrAvg: 150 });
  assert.equal(toRun(activity(1, { distance: 0 })), null);
});

test("skips imported, deleted and hand-typed runs", () => {
  const candidates = ["1", "2", "3", "4"].map((id) => toRun(activity(id)));
  const existing = [{ garminId: "1" }, { dateISO: "2026-12-20", distanceKm: 10 }];
  // 3 matches the typed run, 4 is a genuine second run that day
  assert.deepEqual(filterNew(candidates, existing, ["2"]).map((r) => r.garminId), ["4"]);
});

test("caps a large import and adds minimum HR", async () => {
  const token = `x.${b64({ exp: Date.now() / 1000 + 86400 })}.y`;
  const list = Array.from({ length: MAX_NEW_RUNS + 5 }, (_, i) => activity(i + 1));
  const fetcher = async (url) => {
    if (url.includes("/token")) return new Response(token);
    if (url.includes("/search/")) return Response.json(list);
    return Response.json({ summaryDTO: { minHR: 98 } });
  };
  const result = await importRuns({ apiKey: "test", since: "2026-10-01", existing: [], ignored: [], fetcher });
  assert.equal(result.runs.length, MAX_NEW_RUNS);
  assert.equal(result.remaining, 5);
  assert.equal(result.runs[0].hrMin, 98);
});

test("accepts only a correctly signed, unexpired token for this project", async () => {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const keys = [{ ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" }];
  const sign = async (claims) => {
    const data = `${b64({ alg: "RS256", kid: "k1" })}.${b64(claims)}`;
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(data));
    return `${data}.${Buffer.from(sig).toString("base64url")}`;
  };
  const claims = { aud: "p", iss: "https://securetoken.google.com/p", sub: "u", iat: 100, exp: 200 };
  const options = { projectId: "p", keys, now: 150 };

  const good = await sign(claims);
  assert.equal((await verifyIdToken(good, options)).sub, "u");
  await assert.rejects(verifyIdToken(good, { ...options, now: 300 }));
  await assert.rejects(verifyIdToken(await sign({ ...claims, aud: "other" }), options));
  const [head, , sig] = good.split(".");
  await assert.rejects(verifyIdToken(`${head}.${b64({ ...claims, sub: "attacker" })}.${sig}`, options));
});
