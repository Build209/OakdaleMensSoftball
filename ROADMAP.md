# Roadmap: from one league to the app stores

Goal: make this the best softball league app, start with the Oakdale league, then let any league sign up and ship on Google Play and the Apple App Store.

Decisions so far: any league can sign up (multi-league), wrap the existing web app with Capacitor for the stores, and priorities are security first, a new look and easier navigation, push notifications with live scoring, and easier league setup.

## Phase 0: Safe foundation (this branch)
- [x] Team joins need manager/admin approval
- [x] Production refuses to start with the public default admin password or no session secret
- [x] Demo accounts off by default in production, Render config fixed
- [x] Login attempt limit
- [ ] Upgrade `nodemailer` (major version, retest email) and `qs`
- [ ] Merge the latest app branch into `main` (it currently holds only a title line) plus the two branches not yet in it (Fly deploy, suggestions/team chat)
- [ ] Make the GitHub repo private if it does not need to be public

## Phase 1: Multi-league
Design: one database per league (not one shared database with a league column). Leagues cannot read each other's data by construction, a league can be exported or deleted as a single file (needed for store account-deletion rules), and the existing 3,400-line data layer did not have to be rewritten.

Done (server, merged, not yet used by the app):
- League directory, `/api/l/<slug>/...` routing, per-league session key and cookie, blank-league creation, gated sign-up (`ALLOW_LEAGUE_SIGNUP`), per-league nightly backups
- The original Oakdale league is untouched: same file, same routes, same logins

Done (app, merged, not yet deployed): `/leagues` page to find a league or start one, league-aware links (`/l/<slug>`), per-league title, install-to-home-screen manifest and names, no Oakdale or Kerr Park wording in other leagues' screens.

Next:
- Schedule builder for other leagues: the generator still assumes Wednesday nights, 11 weeks and Oakdale's fields and times
- Per-league Google Sheets sync (today it is Oakdale only; other leagues get the CSV download)
- Decide who pays for email from other leagues (it currently goes through the platform's mail account)
- Link to `/leagues` from somewhere discoverable (kept off Oakdale's screens on purpose)
- One account across leagues (a shared identity table), invite links and codes for players
- Per-league stats-sheet sync and email settings
- Rate limits and abuse controls before sign-up is opened publicly
- Revisit Postgres only if one server stops being enough (hundreds of active leagues)

## Phase 2: Redesign
- Phone-first navigation (bottom tabs), consistent components, dark mode
- Split the 4,900-line `App.tsx` into screens and components so changes stay safe
- Simpler league setup: schedule builder, team and roster import, invite flow

## Phase 3: Notifications and live scoring
- Push notifications: game reminders, check-in nudges, live score and chat alerts
- Live score updates without refreshing

## Phase 4: Store release
- Wrap with Capacitor for iOS and Android; add real native features (push, camera for photos) so Apple does not treat it as a plain website
- Needed from you: Apple Developer account (about $99 per year) and Google Play Console account (about $25 one time); building for iOS needs a Mac or a cloud build service
- Needed in the app: privacy policy and terms pages, in-app account deletion (both stores require it), store listings and screenshots, age rating
- Closed testing round with your league before public release (Google may require a minimum number of testers for new accounts; check current rules)
- Verify all store policy details at submission time, since they change
