# repo-docs-worker

Cloudflare Worker. Connect a public GitHub repo via a GitHub App; on every push to the default branch it writes Markdown docs for changed source files to `docs/<path>.md` in one commit (Workers AI, Llama 3.3 70B).

- `GET /` — page with "Connect a GitHub repo" button (installs the App).
- `POST /webhook` — GitHub push webhook. Verifies signature, enqueues a job.
- Queue consumer — fetches changed files, generates docs, commits `docs: update for <sha> [docs-bot] [skip ci]`.

Loop guard: pushes by `<app-slug>[bot]` or with `[docs-bot]` in the head commit are ignored; `docs/` and non-code files never trigger generation. Other branches, deleted branches and private repos are ignored too.

## Setup

1. Deploy once to get the URL:
   ```bash
   npm i
   npx wrangler queues create repo-docs-jobs
   npx wrangler deploy
   ```
2. Create a GitHub App (Settings → Developer settings → GitHub Apps → New):
   - Webhook URL: `https://repo-docs.<your-subdomain>.workers.dev/webhook`
   - Webhook secret: a random string (`openssl rand -hex 32`)
   - Repository permissions: **Contents: Read and write** (Metadata: read is automatic)
   - Subscribe to events: **Push**
   - Where can it be installed: **Any account** (or only yours)
   - Generate a private key, download the `.pem`.
3. Put the App slug and ID into `wrangler.toml` `[vars]`, then secrets:
   ```bash
   openssl pkcs8 -topk8 -nocrypt -in app.private-key.pem -out app.pkcs8.pem
   npx wrangler secret put GITHUB_APP_PRIVATE_KEY < app.pkcs8.pem
   npx wrangler secret put GITHUB_WEBHOOK_SECRET
   npx wrangler deploy
   ```
4. Open the Worker URL, click Connect, pick a public repo, push a commit.

Logs: `npx wrangler tail`.

## Limits

- At most 10 files per push, each ≤ 30 KB; bigger files are skipped.
- Push payloads list ≤ 20 commits; older files in huge pushes are missed.
- If the branch moved while docs were generating, that run is dropped (the newer push gets its own run).

## Test

```bash
nvm use && npm test
```
