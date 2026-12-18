# Oakdale Men's Softball

Website for the Oakdale Men's Softball League — league standings, the season schedule, and team rosters.

It's a small full-stack TypeScript app:

- **`server/`** — Express + TypeScript REST API with a SQLite-backed data store (`better-sqlite3`). Computes standings from recorded game results.
- **`client/`** — React + Vite + TypeScript single-page app with Standings, Schedule, and Rosters views (including an "add a player" form).

## Prerequisites

- Node.js >= 20 (developed against Node 22)
- npm (uses npm workspaces)

## Getting started

```bash
npm install        # install all workspace dependencies
npm run dev         # run API (:3001) and web client (:5173) together
```

Then open http://localhost:5173. The Vite dev server proxies `/api/*` to the API on port 3001.

## Common scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Run server + client dev servers concurrently |
| `npm run dev:server` | Run only the API (`:3001`) |
| `npm run dev:client` | Run only the web client (`:5173`) |
| `npm run build` | Type-check and build both packages for production |
| `npm start` | Serve the built client from the API (`:3001`) after `npm run build` |
| `npm test` | Run server (Vitest + Supertest) and client (Vitest + Testing Library) tests |
| `npm run lint` | Lint the whole repo with ESLint |

## API overview

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | Health check |
| GET | `/api/teams` | List teams |
| GET | `/api/standings` | League standings, computed from played games |
| GET | `/api/schedule` | Full season schedule with team names |
| GET | `/api/teams/:id/roster` | A team and its roster |
| POST | `/api/players` | Add a player (`teamId`, `name`, `number`, `position`) |
| POST | `/api/join-requests` | Player asks to join a team (`teamId`); the team's manager or an admin must approve |
| GET | `/api/join-requests` | Pending requests: admin sees all, manager their team, player their own |
| POST | `/api/join-requests/:id/respond` | Manager/admin approves or declines (`accept: true/false`) |
| DELETE | `/api/join-requests/:id` | Player withdraws their own request |
| POST | `/api/games/:id/result` | Record a game result (`homeScore`, `awayScore`) |
| GET | `/api/admin/player-stats-sheet` | Admin: Google Sheet sync status (spreadsheet ID is persisted) |
| POST | `/api/admin/player-stats-sheet/sync` | Admin: write player stats, or `{ "dryRun": true }` for the payload |
| GET | `/api/admin/player-stats-sheet.csv` | Admin: team-categorized batting CSV (same layout as the sheet) |

## Google Sheet (player stats)

David's workbook is [Softball Stats](https://docs.google.com/spreadsheets/d/1LwMlsDCZBEqCQqb2qW0lhpTlWNNa-OpcGOPQnbqj1wc/edit). When we inspected it, it had a single empty `Sheet1` tab (cell A1 was `1`) and no team or player rows yet. The app writes a dedicated **Player Stats** tab only — schedule/standings/`Sheet1` are left alone.

Layout (one section per team with **15 roster spots**, then Free Agents if anyone is unattached):

`Player | # | Pos | GP | Hits | AB | AVG | 1B | 2B | 3B | HR | K | Out`

On the Admin tab: **Update Google Sheet**, **Preview rows**, and **Download CSV**. After a game result is saved, the server also tries a background push when credentials exist.

### Auth David still needs

The site boots without Google credentials. To write the live sheet:

1. In Google Cloud, enable the **Google Sheets API**.
2. Create a **service account** and download its JSON key.
3. Share the spreadsheet with that `client_email` as **Editor**.
4. Set `SPREADSHEET_ID=1LwMlsDCZBEqCQqb2qW0lhpTlWNNa-OpcGOPQnbqj1wc` and either `GOOGLE_SERVICE_ACCOUNT_JSON` (the JSON string) or `GOOGLE_SHEETS_CREDENTIALS` (path to the JSON file).

Do not commit the key. Until those secrets exist, use **Preview rows** or **Download CSV** and paste into the Player Stats tab.

## Security notes

- In production (`NODE_ENV=production`) the server **refuses to start** without a real `ADMIN_PASSWORD` (not the old default) and a `SESSION_SECRET`.
- Forgot the admin password? Changing `ADMIN_PASSWORD` alone does not change an existing account. Set `RESET_ADMIN_PASSWORD=true` and a new `ADMIN_PASSWORD`, deploy once, sign in, then remove `RESET_ADMIN_PASSWORD`.
- Demo accounts are only created locally. In production they need `SEED_DEMO_USERS=true`, which you should never set on a real site.
- Joining a team is a request that the team's manager (or an admin) approves; players can still leave on their own.
- Sign-in is limited to 8 failed attempts per email and IP address per 15 minutes (in memory, resets on restart).

## Data

Seed data lives in `server/src/seed.ts`. At runtime the API persists to `data/league.db` (git-ignored), so changes made through the app survive restarts. A leftover `data/league.json` is imported once on first boot.

## Deploy (self-host, including free)

Production is a single Node process that serves the built client and stores data in SQLite. Copy `.env.example` to `.env`, set a strong `ADMIN_PASSWORD` and `SESSION_SECRET`, and keep `SEED_DEMO_USERS=false`.

**Free and cheap options** (Oracle Always Free VM, Cloudflare Tunnel, Fly.io, Render) with copy-paste steps are in [`DEPLOY.md`](DEPLOY.md). The one-command path on a VM is `docker compose up -d --build`.

## Backups

The server writes a verified copy of the database to `DATA_DIR/backups` (named `league-YYYYMMDD-HHMMSS.db`, UTC) at startup if the newest one is over 24 hours old, then checks hourly. The newest 14 are kept. Settings: `BACKUP_DIR`, `BACKUP_KEEP`, `BACKUP_DISABLED=true`.

These copies live on the same disk as the database, so they protect against bad data, bad deploys and corruption, not against losing the disk. Keep an off-site copy too (planned with the Postgres move).

To restore: stop the app, copy a backup over `DATA_DIR/league.db`, delete any `league.db-wal` and `league.db-shm` next to it, start the app.

## Multiple leagues

One server can host many leagues. Each league has its own database, logins and session cookie, so leagues cannot see each other's data.

- `/api/...` is the original Oakdale league and works exactly as before (its data stays in `DATA_DIR/league.db`).
- `/api/l/<slug>/...` is any other league (data in `DATA_DIR/leagues/<slug>/league.db`; backups in `DATA_DIR/backups/<slug>/`).
- `GET /api/leagues/<slug>` returns a league's public name.
- `POST /api/leagues` creates a league (`name`, `adminEmail`, `adminName`, `adminPassword`, optional `slug`). It is **closed unless `ALLOW_LEAGUE_SIGNUP=true`**, and limited to 5 creations per connection per hour.

The web app does not use these yet (screens for creating and picking a league come next).

