// The site is public and anyone can sign in with Google, so the Worker has to
// verify the caller's Firebase ID token itself before handing out Garmin data.
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

function fromBase64Url(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
const decodeJson = (part) => JSON.parse(new TextDecoder().decode(fromBase64Url(part)));

export async function fetchGoogleKeys() {
  const res = await fetch(JWKS_URL, { cf: { cacheTtl: 3600 } });
  if (!res.ok) throw new Error("Could not load Google signing keys");
  return (await res.json()).keys;
}

export async function verifyIdToken(token, { projectId, keys, now = Date.now() / 1000 }) {
  const [head, body, signature] = String(token).split(".");
  if (!signature) throw new Error("Malformed token");

  const header = decodeJson(head);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (header.alg !== "RS256" || !jwk) throw new Error("Unknown signing key");

  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromBase64Url(signature), new TextEncoder().encode(`${head}.${body}`));
  if (!valid) throw new Error("Bad signature");

  const claims = decodeJson(body);
  if (claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}`) throw new Error("Token is for another project");
  if (!(claims.exp > now) || !(claims.iat <= now + 60) || !claims.sub) throw new Error("Token expired or invalid");
  return claims;
}
