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
- Add a `leagues` table; every team, game, user role, rule, landing page and theme belongs to a league
- A person has one account and can belong to several leagues, with a role in each (admin / manager / player)
- League creation flow, invite links and codes for players, per-league admin
- Stats-sheet sync and email settings become per-league
- Move from SQLite on one server to a hosted database (Postgres) before real traffic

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
