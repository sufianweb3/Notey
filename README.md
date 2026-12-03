# Notey

A self-hosted, single-owner workspace for docs, tasks, whiteboards and mindmaps, built to work with AI. One codebase runs on Cloudflare, Vercel or your own server, and you own the data.

- **Docs** with a block editor: tables, charts, code, math, Mermaid, callouts, toggles, page links, images and files. Markdown from ChatGPT, Claude or Gemini pastes in as clean blocks.
- **Tasks**: once, repeating or dated, with Inbox, Today, Upcoming and per-project views, as a list or a board. Quick add understands "Call Rafi tomorrow 3pm".
- **Canvas** (Excalidraw) and **mindmaps** you type into, both embeddable in docs.
- **Important** pins, **Home** with today's tasks and recent pages, search with `⌘K`, history and a 30-day Trash.
- **AI from outside:** Claude, ChatGPT, Claude Code or a script work inside one workspace at a time over MCP or a REST API, with scoped tokens and an "Edited by" trail you can undo.
- **AI inside:** bring your own key (Anthropic, OpenAI, Google, OpenRouter or any OpenAI-compatible server). It reads only the pages you give it, and nothing changes until you accept.
- **Installable** on your phone as an app, with a bottom tab bar and quick capture.
- **Yours:** export a workspace as Markdown in a zip, import folders of Markdown, print any doc to PDF.

## Deploy

Pick one. Each takes about 10 minutes the first time.

| | Cost | Database | Files |
|---|---|---|---|
| [Cloudflare](#cloudflare) | Free plan is enough for one person | D1 | R2 |
| [Vercel](#vercel) | Hobby plan | Turso (free), or Cloudflare D1 | Vercel Blob |
| [Docker](#docker) | Your server | SQLite file | Local disk |

> **Claim your instance straight away.** Until an owner exists, anyone who opens the URL can create the account at `/setup`. After that, sign-up is closed.

### Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/sufianweb3/Notey)

The button forks the repo to your GitHub account, creates the D1 database and R2 bucket, and asks for `NOTEY_SECRET`. Generate it with `openssl rand -base64 32`, or in PowerShell:

```powershell
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
```

Then open the Worker's URL and create your account. If you add a custom domain, set `PUBLIC_URL` to it under the Worker's variables.

<details>
<summary>From the command line instead</summary>

```bash
pnpm install
pnpm wrangler login
pnpm deploy:cf                                   # creates the D1 database and R2 bucket on first deploy
openssl rand -base64 32 | pnpm wrangler secret put NOTEY_SECRET
```

</details>

### Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fsufianweb3%2FNotey&project-name=notey&env=NOTEY_SECRET,TURSO_URL,TURSO_TOKEN&envDescription=NOTEY_SECRET%3A%2032%2B%20random%20bytes,%20base64%20%28run%20openssl%20rand%20-base64%2032%29.%20TURSO_URL%20and%20TURSO_TOKEN%3A%20a%20free%20Turso%20database%20%28turso%20db%20show%20--url%20%3Cdb%3E,%20turso%20db%20tokens%20create%20%3Cdb%3E%29.&envLink=https%3A%2F%2Fgithub.com%2Fsufianweb3%2FNotey%23vercel&stores=%5B%7B%22type%22%3A%22blob%22,%22access%22%3A%22private%22%7D%5D)

The button clones the repo, adds a private Blob store and asks for three values:

1. `NOTEY_SECRET`: `openssl rand -base64 32`.
2. `TURSO_URL` and `TURSO_TOKEN`: create a free database at [turso.tech](https://turso.tech), then `turso db show --url <name>` and `turso db tokens create <name>`. (Turso from the Vercel Marketplace works too; Notey also reads its `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.)
3. Optional: set `NOTEY_VERCEL_REGION` to the Vercel region nearest your database (for example `fra1` or `sin1`) and redeploy. Across an ocean, each request is several times slower.

<details>
<summary>Use Cloudflare D1 instead of Turso</summary>

A small gateway Worker gives the Vercel deploy a D1 database.

1. `pnpm wrangler login`, then `pnpm deploy:gateway`.
2. Generate one secret and set it twice: `pnpm wrangler secret put GATEWAY_SECRET -c wrangler.gateway.jsonc`, and `NOTEY_DB_GATEWAY_SECRET` on Vercel.
3. On Vercel, set `NOTEY_DB_GATEWAY_URL` to the gateway Worker's URL, and `NOTEY_VERCEL_REGION` to the region nearest the database (`pnpm wrangler d1 info notey-vercel` shows where it is). Leave `TURSO_URL` unset.
4. Redeploy.

</details>

<details>
<summary>From the command line instead</summary>

1. `vercel link`, then add a private Blob store to the project.
2. Set `NOTEY_SECRET` and a database (Turso or the D1 gateway above) in the project's environment variables.
3. `vercel deploy --prod`. Vercel runs `pnpm build:vercel`.

</details>

### Docker

```bash
git clone https://github.com/sufianweb3/Notey && cd Notey
docker compose up -d --build    # http://localhost:3000, data in the notey-data volume
```

`NOTEY_SECRET` is generated into the volume on first run, next to the database. Behind a reverse proxy, set `PUBLIC_URL` to your public origin and `TRUST_PROXY=1`. Without Docker (Node 22+): `pnpm install && pnpm build:web && pnpm build:node && pnpm start`.

## After you deploy

1. Open the URL and create your account at `/setup`.
2. On your phone, open the URL and use **Add to Home Screen** (Safari) or **Install app** (Chrome). On Android, long-press the icon for New task and Search.
3. Check the deploy: `pnpm smoke https://your-url`. (`--full` claims a fresh instance and exercises everything; run it only on an instance nobody has claimed.)

## Connect an AI

Each connection sees **one workspace**. Manage them in Settings › AI access.

- **Claude.ai, ChatGPT and other apps with remote MCP connectors:** add `https://your-url/mcp` as a custom connector. You'll sign in, pick a workspace and choose Read or Read and write.
- **Claude Code, Codex and scripts:** create a token in Settings › AI access, then:

  ```bash
  claude mcp add --transport http notey https://your-url/mcp --header "Authorization: Bearer ntk_..."
  ```

- **REST:** the same operations at `https://your-url/api/v1`, described at `/api/v1/openapi.json`.

Agents can read, write, move, pin and send things to Trash. Every agent edit saves a version first, shows "Edited by <token name>", and can be undone from the page's history. Agents can't delete anything permanently.

For the built-in assistant, add a provider and key in Settings › AI.

## Your data

- **Export:** Settings › Import & export downloads a zip of the workspace: docs as Markdown, mindmaps as outlines, canvases as Excalidraw files, tasks (`Tasks.md` and `tasks.json`) and the files your pages use. Links between pages become relative links.
- **Import:** Markdown files, a folder, a zip, or a Notey export (its projects and tasks come back). A single page: ⋯ › Download Markdown, or Print or save as PDF.
- **Database backups:** Cloudflare: `pnpm wrangler d1 export notey --remote --output notey.sql`. Docker: back up the `notey-data` volume. Turso: `turso db shell <name> .dump`.

## Update

Sync your fork with this repository (GitHub's **Sync fork** button). Cloudflare and Vercel redeploy from your fork; for Docker, `git pull && docker compose up -d --build`. Database migrations run by themselves on the first request after an update. An open app offers **Reload** when a new version is ready.

## Environment

| Variable | Where | Notes |
|---|---|---|
| `NOTEY_SECRET` | all | 32+ random bytes, base64. Signs sessions and encrypts AI keys. Keep it: changing it signs you out and makes saved AI keys unreadable. Docker generates it |
| `PUBLIC_URL` | all | Your public origin, for sign-in redirects and MCP metadata. Needed behind a proxy or with a custom domain |
| `TURSO_URL`, `TURSO_TOKEN` | Vercel | Turso database |
| `NOTEY_DB_GATEWAY_URL`, `NOTEY_DB_GATEWAY_SECRET` | Vercel | D1 through the gateway Worker, used when `TURSO_URL` is unset |
| `NOTEY_VERCEL_REGION` | Vercel (build) | Function region, next to the database |
| `BLOB_READ_WRITE_TOKEN` | Vercel | Set by the Blob store |
| `DATA_DIR` | Node, Docker | Defaults to `./data` (`/data` in the image) |
| `TRUST_PROXY` | Node, Docker | `1` behind a reverse proxy, so sign-in limits see real client addresses |
| `NOTEY_TOKEN_RATE_LIMIT` | all | Requests per minute per API or MCP token. Default 60 |

## Develop

```bash
pnpm install
pnpm dev            # http://localhost:5173, data in ./data
```

`pnpm test` · `pnpm test:e2e` · `pnpm lint` · `pnpm typecheck` · `pnpm build` · `pnpm budget`. Read [CLAUDE.md](CLAUDE.md), [PRD.md](PRD.md) and [DESIGN.md](DESIGN.md) first.

MIT licensed.
