# repo-docs-worker

**English** · [Українська](README.uk.md)

A Cloudflare Worker that keeps documentation for a public GitHub repository up to date. Connect a repo through a GitHub App, and on every push to the default branch the Worker writes Markdown docs for each changed source file to `docs/<path>.md`, then pushes them back in a single commit.

- Live instance: https://repo-docs.vbhjckfd.workers.dev
- GitHub App: [RepoDocsGenerator](https://github.com/apps/repodocsgenerator)
- Example output: [sunlight-tracker/docs](https://github.com/vbhjckfd/sunlight-tracker/tree/main/docs)

## Contents

- [How it works](#how-it-works)
- [What triggers a run](#what-triggers-a-run)
- [Generated output](#generated-output)
- [Using the hosted instance](#using-the-hosted-instance)
- [Deploying your own](#deploying-your-own)
- [Configuration](#configuration)
- [Development](#development)
- [Operations](#operations)
- [Limits](#limits)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Project layout](#project-layout)

## How it works

```
GitHub push ──► POST /webhook ──► Queue "repo-docs-jobs" ──► queue consumer
                 verify HMAC          (one job at a time)       │
                 apply skip rules                               ├─ get installation token (GitHub App JWT)
                 enqueue small job                              ├─ read changed files at the pushed commit
                 reply 202                                      ├─ Workers AI: one doc per file
                                                                ├─ build one tree + commit via Git Data API
                                                                └─ fast-forward the branch
```

1. **Connect.** The page at `/` has a "Connect a GitHub repo" button that opens the App's install screen. You choose which repositories it may access.
2. **Webhook.** GitHub sends a `push` event to `/webhook`. The Worker checks the `X-Hub-Signature-256` HMAC against the webhook secret and rejects anything unsigned with `401`.
3. **Filter.** Skip rules (below) drop pushes that must not produce docs, including the bot's own commits.
4. **Queue.** GitHub expects a reply within 10 seconds, while generating docs takes longer, so the webhook only enqueues a small job (`installationId`, repo, branch, commit SHA, changed and removed paths) and returns `202`. The full push payload is not queued because it can exceed the 128 KB message limit.
5. **Generate.** The queue consumer signs a short-lived JWT with the App's private key, exchanges it for an installation token, reads each changed file at the pushed commit, and asks Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) for Markdown docs.
6. **Commit.** All new, updated and deleted doc files go into one tree and one commit on top of the pushed commit, and the branch is fast-forwarded to it (`force: false`).

The consumer runs with `max_concurrency = 1`, so two pushes never race on the same branch.

## What triggers a run

A push is processed only if **all** of these hold:

| Rule | Skipped with |
|---|---|
| Not pushed by `<app-slug>[bot]` and head commit message does not contain `[docs-bot]` | `own commit` |
| Branch was not deleted | `branch deleted` |
| Ref is the repository's default branch | `not default branch` |
| Repository is public | `private repo` |
| At least one code file outside `docs/` was added, changed or removed | `no source changes` |

Code files are recognised by extension: `js mjs cjs jsx ts tsx py go rb java kt rs php cs c cc cpp h hpp swift scala sh`.

Commits in a push are replayed in order, so a file added and then removed in the same push counts as removed, and vice versa.

The skip reason is returned in the webhook response body, so you can see it under the App's **Advanced → Recent Deliveries**.

## Generated output

- Each source file `path/to/file.ext` gets `docs/path/to/file.ext.md`.
- Each doc contains a short purpose paragraph, the public functions, classes or commands with parameters, return values and side effects, and a usage example when one is obvious.
- When a source file is deleted, its doc is deleted too (only if it exists).
- Commit message: `docs: update for <short-sha> [docs-bot] [skip ci]`. `[docs-bot]` is the loop guard, and `[skip ci]` keeps the docs commit from triggering your CI.
- Author: `<app-slug>[bot]`.

Docs are regenerated only for files changed in the push. Existing docs for untouched files are left as they are.

## Using the hosted instance

1. Open https://repo-docs.vbhjckfd.workers.dev and click **Connect a GitHub repo**.
2. Choose **Only select repositories** and pick one or more **public** repos.
3. Push a change to a code file on the default branch. A docs commit appears within a minute or so.

To disconnect, go to GitHub **Settings → Applications → Installed GitHub Apps → RepoDocsGenerator** and uninstall it or remove the repository.

## Deploying your own

Requirements: Node.js 22 (`.nvmrc`), a Cloudflare account (the Workers Free plan covers Workers, Queues and Workers AI within their free limits), and a GitHub account.

### 1. Deploy the Worker

```bash
git clone https://github.com/vbhjckfd/repo-docs-worker.git
cd repo-docs-worker
nvm use
npm install
npx wrangler login
npx wrangler queues create repo-docs-jobs
npx wrangler deploy
```

Note the URL printed at the end, for example `https://repo-docs.<your-subdomain>.workers.dev`.

### 2. Create the webhook secret

```bash
(umask 077; openssl rand -hex 32 > .webhook-secret)
npx wrangler secret put GITHUB_WEBHOOK_SECRET < .webhook-secret
```

### 3. Register a GitHub App

Go to https://github.com/settings/apps/new and set:

| Field | Value |
|---|---|
| Homepage URL | your Worker URL |
| Callback URL / Redirect URI | leave empty |
| Request user authorization (OAuth) during installation | off |
| Enable Device Flow | off |
| Setup URL | leave empty |
| Webhook → Active | on |
| Webhook URL | `<worker URL>/webhook` |
| Webhook secret | contents of `.webhook-secret` |
| Repository permissions → Contents | Read and write |
| Repository permissions → Metadata | Read-only (default) |
| Subscribe to events | Push |
| Where can this GitHub App be installed | Any account (or only yours) |

After creating it, note the **App ID** and the slug from `https://github.com/apps/<slug>`.

### 4. Add the private key

On the App's page, open **Credentials → Key pairs → New key** (older UI: **Generate a private key**). GitHub downloads a PKCS#1 PEM, but WebCrypto in Workers needs PKCS#8, so convert it once:

```bash
mv ~/Downloads/<slug>.*.private-key.pem app.private-key.pem
(umask 077; openssl pkcs8 -topk8 -nocrypt -in app.private-key.pem -out app.pkcs8.pem)
npx wrangler secret put GITHUB_APP_PRIVATE_KEY < app.pkcs8.pem
```

`*.pem` and `.webhook-secret` are git-ignored.

### 5. Set the App details and redeploy

Edit `wrangler.toml`:

```toml
[vars]
GITHUB_APP_SLUG = "<slug>"
GITHUB_APP_ID = "<app id>"
```

```bash
npx wrangler deploy
```

### 6. Install and test

Open your Worker URL, click **Connect**, select a public repo, and push a code change to its default branch. Watch it with `npx wrangler tail`.

## Configuration

| Name | Kind | Where | Purpose |
|---|---|---|---|
| `GITHUB_APP_SLUG` | variable | `wrangler.toml` | Builds the install link and identifies the bot's own pushes |
| `GITHUB_APP_ID` | variable | `wrangler.toml` | JWT issuer when authenticating as the App |
| `GITHUB_WEBHOOK_SECRET` | secret | `wrangler secret put` | Verifies webhook signatures |
| `GITHUB_APP_PRIVATE_KEY` | secret | `wrangler secret put` | PKCS#8 PEM used to sign App JWTs |
| `AI` | binding | `wrangler.toml` `[ai]` | Workers AI |
| `JOBS` | binding | `wrangler.toml` queue producer | Queue `repo-docs-jobs` |

Tuning constants in [src/index.js](src/index.js):

| Constant | Default | Meaning |
|---|---|---|
| `MODEL` | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | Workers AI model |
| `MAX_FILES` | `10` | Files documented per push |
| `MAX_BYTES` | `30000` | Larger files are skipped |

Queue consumer settings in `wrangler.toml`: `max_batch_size = 1`, `max_concurrency = 1`, `max_retries = 2`.

## Development

```bash
nvm use
npm test          # node:test unit tests
npm run dev       # wrangler dev (local)
npx wrangler deploy --dry-run --outdir /tmp/build   # check the bundle
```

Unit tests in [test/lib.test.js](test/lib.test.js) cover the trust-boundary and decision logic in [src/lib.js](src/lib.js):

- webhook signature verification, using GitHub's documented example;
- skip rules (own commits, branches, deletions, private repos, docs-only pushes);
- changed-file replay across commits;
- App JWT signing, checked against a freshly generated RSA key.

To test the webhook against a deployed Worker without GitHub, sign a body yourself:

```bash
B='{"zen":"hi"}'
S=$(printf %s "$B" | openssl dgst -sha256 -hmac "$(cat .webhook-secret)" | awk '{print $NF}')
curl -X POST https://<worker>/webhook -H 'x-github-event: ping' -H "x-hub-signature-256: sha256=$S" -d "$B"
# -> ignored
```

## Operations

- **Logs:** `npx wrangler tail` shows each webhook request and queue run. Errors from GitHub API calls include the method, path, status and response body.
- **Deliveries:** the App's **Advanced → Recent Deliveries** page shows every webhook with its response (`queued`, `skipped: <reason>`, `ignored`, `bad signature`) and can redeliver one.
- **Retries:** a failed job is retried twice, then dropped. Every retry regenerates the docs from scratch.
- **Rotating the webhook secret:** generate a new one, run `wrangler secret put GITHUB_WEBHOOK_SECRET`, then update it in the App settings. Deliveries in between fail with `401`; redeliver them afterwards.
- **Rotating the private key:** create a new key, convert it, run `wrangler secret put GITHUB_APP_PRIVATE_KEY`, then delete the old key on GitHub.

## Limits

- At most 10 files are documented per push, and files over 30 KB are skipped.
- A push payload lists at most 20 commits, so in larger pushes files changed only in the oldest commits are missed.
- If the branch moves while docs are being generated (someone pushed again), that run is dropped instead of retried. The newer push has its own run.
- Only the default branch of public repositories is documented.
- Doc quality depends on the Workers AI model; the output is not reviewed before it is committed.
- Workers AI free-tier usage is limited per day; heavy repos may run out.

## Security

- Every webhook is authenticated with HMAC-SHA256 before its body is parsed; verification is constant-time via WebCrypto.
- The App asks only for **Contents: read and write** and **Metadata: read**.
- Installation tokens are fetched per job and expire after one hour; nothing is stored.
- The private key and webhook secret live only in Cloudflare secrets and git-ignored local files.
- Private repositories are skipped even if the App is installed on them.
- Source code of changed files is sent to Workers AI to generate docs.

## Troubleshooting

| Symptom | Check |
|---|---|
| Delivery response `bad signature` (401) | Webhook secret in the App differs from `GITHUB_WEBHOOK_SECRET`. A secret just set may take a few seconds to apply. |
| Delivery response `skipped: …` | Expected; see [What triggers a run](#what-triggers-a-run). |
| `queued` but no docs commit | `npx wrangler tail`; look for GitHub API errors in the queue run. |
| `POST /app/installations/…/access_tokens: 401` | Wrong `GITHUB_APP_ID`, or the key is not PKCS#8 (`-----BEGIN PRIVATE KEY-----`). |
| `403 Resource not accessible by integration` | App lacks **Contents: Read and write**, or the repo was not selected during install. After changing permissions, accept them under the installation settings. |
| `ref moved, dropping docs` in logs | Someone pushed during generation; the newer push will produce docs. |
| Install button points to `your-app-slug` | `GITHUB_APP_SLUG` not set in `wrangler.toml`, or not redeployed. |

## Project layout

```
src/index.js       Worker entry: page, webhook, queue consumer, GitHub API calls
src/lib.js         Signature check, skip rules, changed-file replay, App JWT
test/lib.test.js   Unit tests for src/lib.js
wrangler.toml      Worker, Workers AI and Queue configuration
```
