# Oakdale Men's Softball: project notes

League app for the Oakdale Men's Softball League. Goal: run the local league first, then open it to any league and publish on Google Play and the Apple App Store. See `ROADMAP.md` for the phases.

## Stack
- `server/`: Express + TypeScript, SQLite via `better-sqlite3` (data in `data/league.db`, git-ignored)
- `client/`: React + Vite + TypeScript, installable PWA
- npm workspaces; Node 20 or newer (built and tested on Node 22)

## Commands (run from the repo root)
- `npm install`, then `npm run dev` (API on :3001, web on :5173)
- `npm test` (server and client), `npm run lint`, `npm run build`

## Rules that matter
- Production (`NODE_ENV=production`) refuses to start without a real `ADMIN_PASSWORD` and a `SESSION_SECRET`. Keep `SEED_DEMO_USERS` unset or false there.
- Joining a team is a request that the team's manager or an admin approves (`/api/join-requests`). Do not reintroduce direct self-join.
- Never commit `.env`, the SQLite database, or Google service-account keys.
- Work on a branch, run lint, build and tests, then merge. Do not force-push `main`.
- Local dev logins come from `server/src/demoUsers.ts` (dev only). The admin password for local dev is the dev default.

## Working on this PC (Windows)
This folder is a copy of `main`. To connect it to GitHub so you can pull and push, run these once in a terminal inside the folder:

    git init -b main
    git remote add origin https://github.com/Build209/OakdaleMensSoftball.git
    git fetch origin
    git reset origin/main
    git checkout -- .

The last line restores `.github/workflows/fly-deploy.yml`, which could not be copied onto this PC by Claude (workflow files are protected). After that `git status` should be clean, and `git pull` brings in new changes.

## Seeing it as a phone or tablet
- `/device-preview.html` (on the live site or locally) shows the app inside iPhone, Pixel, Galaxy, iPad and Android-tablet frames, with rotate and zoom. Same origin, so sign-in carries over. The app allows framing by itself only.
- `node scripts/device-matrix.mjs [baseUrl] [outDir] [path ...]` opens the app as every device (sizes, density, touch, both ways up) and reports overflow, small tap targets and errors, with screenshots. Needs Playwright and Chrome (`PLAYWRIGHT`, `CHROME`); sign in with local dev logins only via `LOGIN_EMAIL`/`LOGIN_PASSWORD`. Chrome engine only, not Safari.

## Known leftovers
- Vite 5 and Vitest 2 (dev tools only) have advisories; upgrading them is a major version change, planned with the redesign.
- Two old branches are intentionally not merged: `cursor/suggestions-team-chat-73f2` (the app dropped the suggestions box) and any other `cursor/*` branch already contained in `main`.
