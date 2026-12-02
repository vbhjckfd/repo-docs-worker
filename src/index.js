import { BOT_MARK, DOCS_DIR, verifySignature, skipReason, changedFiles, appJwt } from "./lib.js";

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_FILES = 10; // per push, keeps one job well inside Workers AI free-tier limits
const MAX_BYTES = 30_000; // fits the model context with room for the answer

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (req.method === "GET" && pathname === "/") return page(env);
    if (req.method === "POST" && pathname === "/webhook") return webhook(req, env);
    return new Response("Not found", { status: 404 });
  },

  async queue(batch, env) {
    for (const msg of batch.messages) {
      await generateDocs(msg.body, env); // throw = retry
      msg.ack();
    }
  },
};

function page(env) {
  const install = `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`;
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Repo Docs</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;color:#222;background:#fff}
a.btn{display:inline-block;padding:.7rem 1.2rem;background:#24292f;color:#fff;border-radius:6px;text-decoration:none}
@media (prefers-color-scheme:dark){body{color:#ddd;background:#111}a.btn{background:#2ea043}}</style></head>
<body><h1>Repo Docs</h1>
<p>Connect a public GitHub repository. On every push to its default branch, changed source files get Markdown docs written to <code>${DOCS_DIR}</code> in one commit.</p>
<p><a class="btn" href="${install}">Connect a GitHub repo</a></p>
<p><small>Private repos and the bot's own commits are ignored.</small></p></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

async function webhook(req, env) {
  const body = await req.text();
  if (!(await verifySignature(env.GITHUB_WEBHOOK_SECRET, body, req.headers.get("x-hub-signature-256")))) {
    return new Response("bad signature", { status: 401 });
  }
  if (req.headers.get("x-github-event") !== "push") return new Response("ignored");

  const push = JSON.parse(body);
  const reason = skipReason(push, env.GITHUB_APP_SLUG);
  if (reason) return new Response(`skipped: ${reason}`);

  // Send only what the job needs: full push payloads can exceed the 128 KB queue message limit.
  await env.JOBS.send({
    installationId: push.installation.id,
    repo: push.repository.full_name,
    branch: push.ref.slice("refs/heads/".length),
    sha: push.after,
    ...changedFiles(push.commits),
  });
  return new Response("queued", { status: 202 });
}

async function generateDocs({ installationId, repo, branch, sha, changed, removed }, env) {
  const gh = await github(env, installationId, repo);
  const tree = [];

  for (const path of changed.slice(0, MAX_FILES)) {
    const file = await gh(`/contents/${encodePath(path)}?ref=${sha}`);
    if (file.size > MAX_BYTES || file.encoding !== "base64") continue;
    const source = new TextDecoder().decode(Uint8Array.from(atob(file.content.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
    const { response } = await env.AI.run(MODEL, {
      max_tokens: 2048,
      messages: [
        {
          role: "system",
          content:
            "You are a technical writer. Write concise Markdown documentation for the given source file: " +
            "a one-paragraph purpose, then each exported/public function, class or command with parameters, " +
            "return values and side effects, then a short usage example if obvious. Output only Markdown.",
        },
        { role: "user", content: `File: ${path}\n\n\`\`\`\n${source}\n\`\`\`` },
      ],
    });
    if (response?.trim()) tree.push({ path: `${DOCS_DIR}${path}.md`, mode: "100644", type: "blob", content: response });
  }

  for (const path of removed) {
    const doc = `${DOCS_DIR}${path}.md`;
    if (await gh(`/contents/${encodePath(doc)}?ref=${sha}`, {}, true)) tree.push({ path: doc, mode: "100644", type: "blob", sha: null });
  }

  if (!tree.length) return;

  const base = await gh(`/git/commits/${sha}`);
  const newTree = await gh("/git/trees", { method: "POST", body: JSON.stringify({ base_tree: base.tree.sha, tree }) });
  const commit = await gh("/git/commits", {
    method: "POST",
    body: JSON.stringify({ message: `docs: update for ${sha.slice(0, 7)} ${BOT_MARK} [skip ci]`, tree: newTree.sha, parents: [sha] }),
  });
  try {
    await gh(`/git/refs/heads/${branch}`, { method: "PATCH", body: JSON.stringify({ sha: commit.sha, force: false }) });
  } catch (e) {
    if (!e.message.includes(": 422 ")) throw e;
    // Someone pushed after `sha`; that newer push has its own job, so drop this one instead of retrying.
    console.warn(`ref moved, dropping docs for ${repo}@${sha}: ${e.message}`);
  }
}

// Returns a fetcher scoped to one repo, authenticated as the app installation.
async function github(env, installationId, repo) {
  const headers = { accept: "application/vnd.github+json", "user-agent": "repo-docs-worker", "x-github-api-version": "2022-11-28" };
  const call = async (url, init = {}, allow404 = false) => {
    const res = await fetch(`https://api.github.com${url}`, { ...init, headers: { ...headers, ...init.headers } });
    if (allow404 && res.status === 404) return null;
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${url}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const { token } = await call(`/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: { authorization: `Bearer ${await appJwt(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY)}` },
  });
  return (path, init = {}, allow404) =>
    call(`/repos/${repo}${path}`, { ...init, headers: { authorization: `Bearer ${token}` } }, allow404);
}

const encodePath = (p) => p.split("/").map(encodeURIComponent).join("/");
