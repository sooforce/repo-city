# Repo City backend (Cloudflare Worker)

The site works without this. Deploying it adds:

| Feature | What it needs |
| --- | --- |
| **Shared cache + higher limits.** Requests from people without a token go through the Worker, so everyone shares one cache and one 5,000-an-hour limit | `GITHUB_TOKEN` |
| **Vulnerability checks that always work.** The OSV database is reached through the Worker | nothing extra |
| **Sign in with GitHub** (instead of pasting a token) | GitHub OAuth App + `STATE_SECRET` |
| **Short links, saved views, per-repo link previews** | KV namespace |
| **Pins and notes synced across devices** | KV + sign-in |
| **Live README badges** | `GITHUB_TOKEN` (KV optional) |
| **Weekly watch emails** | KV + Resend account |

Everything runs on Cloudflare's **free plan**. On the free plan the watch job checks 3 repos per hour, which is about 500 watched repos a week.

## 1. Create the Worker (5 minutes)

You need [Node.js](https://nodejs.org) 20+ and a free [Cloudflare account](https://dash.cloudflare.com/sign-up).

```bash
cd worker
npm install
npx wrangler login                        # opens the browser once
npx wrangler kv namespace create RC_KV    # prints an id
```

Paste the printed `id` into `wrangler.toml` (replace `PASTE_KV_NAMESPACE_ID_HERE`), then deploy:

```bash
npx wrangler deploy
```

Wrangler prints your Worker's address, such as `https://repo-city.yourname.workers.dev`. Then:

1. Put that address in `WORKER_URL` in `worker/wrangler.toml`, and run `npx wrangler deploy` again.
2. Put it in `config.js` at the repo root (`export const WORKER_URL = 'https://…workers.dev';`), commit and push. The site picks it up on the next deploy.

If you use a custom domain instead of `workers.dev`, also add it to `connect-src` and `img-src` in `tools/update-csp.py`, then run `python3 tools/update-csp.py`.

## 2. Shared cache token (recommended)

1. Open GitHub → **Settings → Developer settings → Fine-grained tokens → Generate new token**.
2. Under **Repository access**, choose **Public repositories (read-only)**. Don't grant anything else.
3. Run `npx wrangler secret put GITHUB_TOKEN` and paste the token.

The Worker also checks that every repo it proxies is public, so private data can never enter the shared cache.

## 3. Sign in with GitHub

1. Open GitHub → **Settings → Developer settings → OAuth Apps → New OAuth App**.
   - Homepage URL: `https://sooforce.github.io/repo-city/`
   - Authorization callback URL: `https://YOUR-WORKER/auth/callback`
2. Copy the **Client ID** and generate a **Client secret**.
3. Run each of these and paste the value when asked:

```bash
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put STATE_SECRET      # type any long random string
```

How it works: GitHub sends the person back to the Worker, which swaps the one-time code for a token. It then hands the token to the person's browser in the `#fragment` of the address. Browsers never send a fragment to any server, and the Worker doesn't store tokens.

By default the sign-in asks for no extra permissions: public data only, plus the higher limit. If someone ticks "Also allow private repositories", it asks for GitHub's `repo` permission. That's the only way an OAuth App can read private repos, and it also allows changes, which the site never makes.

## 4. Watch emails (optional)

1. Create a free [Resend](https://resend.com) account and verify a domain you own (Resend → Domains).
2. Run `npx wrangler secret put RESEND_API_KEY`.
3. Set `EMAIL_FROM` in `wrangler.toml`, for example `"Repo City <watch@yourdomain.com>"`, and deploy again.

Watching uses double opt-in: the person must click a confirmation link first, so nobody can sign someone else up. Every email has an unsubscribe link. The hourly cron job checks due repos and emails only when new risky files or new vulnerable dependencies appear (or old ones get fixed).

## 5. Deploy automatically (optional)

The workflow `.github/workflows/deploy-worker.yml` redeploys the Worker whenever `worker/` changes:

1. Create a Cloudflare API token from the **Edit Cloudflare Workers** template.
2. In the GitHub repo: **Settings → Secrets and variables → Actions**
   - add the secret `CLOUDFLARE_API_TOKEN`
   - add the variable `DEPLOY_WORKER` = `true`

## Local development

```bash
cd worker
printf 'GITHUB_TOKEN=...\nSTATE_SECRET=dev\n' > .dev.vars   # never commit this file
npx wrangler dev                                             # http://localhost:8787
```

Set `DEV_ORIGINS = "http://localhost:8000"` in `wrangler.toml`, serve the site with `python3 -m http.server 8000`, and point `config.js` at `http://localhost:8787`.

Tests (no network or Cloudflare account needed): `npm test`.

## What is stored

| KV key | Contents | Kept for |
| --- | --- | --- |
| `link:<id>`, `img:<id>` | A saved view (repo, file, camera, colour mode, pins) and its preview picture | Until deleted |
| `repoimg:<owner/repo>` | Latest preview picture of a repo | 180 days |
| `pins:<github user id>:<repo>` | That user's pins and notes | Until cleared |
| `watch:<token>` | Repo, email address, last check result | Until unsubscribed (unconfirmed: 2 days) |
| `rl:…` | Per-IP daily counters against abuse | 2 days |

No GitHub tokens are ever stored. Short links and pictures are only created for public repos.
