import { test } from "node:test";
import assert from "node:assert/strict";
import { verifySignature, skipReason, changedFiles, appJwt } from "../src/lib.js";

// Known-good pair from GitHub docs: secret "It's a Secret to Everybody", payload "Hello, World!".
const GH_SIG = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

test("verifySignature accepts GitHub's documented example", async () => {
  assert.equal(await verifySignature("It's a Secret to Everybody", "Hello, World!", GH_SIG), true);
});

test("verifySignature rejects tampered body, missing header, missing secret", async () => {
  assert.equal(await verifySignature("It's a Secret to Everybody", "Hello, World?", GH_SIG), false);
  assert.equal(await verifySignature("It's a Secret to Everybody", "Hello, World!", null), false);
  assert.equal(await verifySignature("", "Hello, World!", GH_SIG), false);
});

const push = (over = {}) => ({
  ref: "refs/heads/main",
  deleted: false,
  repository: { default_branch: "main", private: false },
  sender: { login: "alice", type: "User" },
  head_commit: { message: "feat: thing" },
  commits: [{ added: ["src/a.js"], modified: [], removed: [] }],
  ...over,
});

test("skipReason lets a normal push through", () => {
  assert.equal(skipReason(push(), "docs-app"), null);
});

test("skipReason ignores the app's own commits", () => {
  assert.equal(skipReason(push({ sender: { login: "docs-app[bot]", type: "Bot" } }), "docs-app"), "own commit");
  assert.equal(skipReason(push({ head_commit: { message: "docs: x [docs-bot]" } }), "docs-app"), "own commit");
});

test("skipReason ignores other branches, deletions, private repos, docs-only pushes", () => {
  assert.equal(skipReason(push({ ref: "refs/heads/feature" }), "docs-app"), "not default branch");
  assert.equal(skipReason(push({ deleted: true }), "docs-app"), "branch deleted");
  assert.equal(skipReason(push({ repository: { default_branch: "main", private: true } }), "docs-app"), "private repo");
  assert.equal(
    skipReason(push({ commits: [{ added: [], modified: ["docs/src/a.js.md", "README.md"], removed: [] }] }), "docs-app"),
    "no source changes",
  );
});

test("changedFiles replays commits in order and skips docs/ and non-code files", () => {
  const result = changedFiles([
    { added: ["src/a.js", "src/b.py", "docs/x.md", "logo.png"], modified: [], removed: ["old.go"] },
    { added: [], modified: ["src/a.js"], removed: ["src/b.py"] },
    { added: ["old.go"], modified: [], removed: [] },
  ]);
  assert.deepEqual(result, { changed: ["src/a.js", "old.go"], removed: ["src/b.py"] });
});

test("appJwt signs an RS256 GitHub App JWT verifiable with the app's public key", async () => {
  const { generateKeyPairSync, createVerify } = await import("node:crypto");
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const jwt = await appJwt("42", pem);
  const [h, p, s] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "RS256", typ: "JWT" });
  const claims = JSON.parse(Buffer.from(p, "base64url"));
  assert.equal(claims.iss, "42");
  assert.ok(claims.exp - claims.iat <= 600, "GitHub caps JWT lifetime at 10 minutes");
  assert.ok(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(s, "base64url")));
});
