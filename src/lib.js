export const BOT_MARK = "[docs-bot]";
export const DOCS_DIR = "docs/";
const CODE_FILE = /\.(js|mjs|cjs|jsx|ts|tsx|py|go|rb|java|kt|rs|php|cs|c|cc|cpp|h|hpp|swift|scala|sh)$/i;

const enc = new TextEncoder();

// HMAC verify via WebCrypto is constant-time and works the same in Workers and Node.
export async function verifySignature(secret, body, header) {
  const hex = /^sha256=([0-9a-f]{64})$/.exec(header ?? "")?.[1];
  if (!secret || !hex) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const sig = Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
  return crypto.subtle.verify("HMAC", key, sig, enc.encode(body));
}

// shortcut: push payloads list at most 20 commits; larger pushes miss older files. Use the compare API if that matters.
export function changedFiles(commits) {
  const changed = new Set();
  const removed = new Set();
  for (const c of commits) {
    for (const p of [...c.added, ...c.modified]) { changed.add(p); removed.delete(p); }
    for (const p of c.removed) { removed.add(p); changed.delete(p); }
  }
  const keep = (p) => CODE_FILE.test(p) && !p.startsWith(DOCS_DIR);
  return { changed: [...changed].filter(keep), removed: [...removed].filter(keep) };
}

export function skipReason(push, appSlug) {
  if (push.sender?.login === `${appSlug}[bot]` || push.head_commit?.message?.includes(BOT_MARK)) return "own commit";
  if (push.deleted) return "branch deleted";
  if (push.ref !== `refs/heads/${push.repository.default_branch}`) return "not default branch";
  if (push.repository.private) return "private repo";
  const { changed, removed } = changedFiles(push.commits ?? []);
  if (!changed.length && !removed.length) return "no source changes";
  return null;
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function appJwt(appId, privateKeyPem) {
  const now = Math.floor(Date.now() / 1000);
  const part = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const data = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: appId })}`;
  // WebCrypto needs PKCS#8 ("BEGIN PRIVATE KEY"); GitHub hands out PKCS#1 — convert once, see README.
  const der = Uint8Array.from(atob(privateKeyPem.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(data));
  return `${data}.${b64url(new Uint8Array(sig))}`;
}
