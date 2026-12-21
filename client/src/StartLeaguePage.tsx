import { useEffect, useState } from 'react';
import { api } from './api';

const BENEFITS: { title: string; body: string }[] = [
  {
    title: 'Schedule and standings that run themselves',
    body: 'Enter a score once and the standings update. Everyone sees the same schedule, field and time.',
  },
  {
    title: 'Live scoring from the dugout',
    body: 'Managers log runs, hits and outs as the game happens, and the whole league can follow along.',
  },
  {
    title: 'Rosters, lineups and check-ins',
    body: 'Teams set their lineups and players check in, so managers know who is coming before game day.',
  },
  {
    title: 'Players find you and ask to join',
    body: 'Players search for your league in the app and request a team. Managers approve, and free agents can fill open spots.',
  },
  {
    title: 'Waivers handled in the app',
    body: 'Players send in their waiver and the commissioner approves it, so there is no paper to chase.',
  },
  {
    title: 'Rules and announcements in one place',
    body: 'Message your whole league from one place, and managers message their own team. Notices show on every home screen, and players can turn off alerts.',
  },
  {
    title: 'Team chat',
    body: 'Each team gets its own chat, so game-day logistics stay with the people who need them.',
  },
  {
    title: 'Your league, your look',
    body: 'Pick your colors and set up your league name and details. It is your league on the app, not a copy of someone else\u2019s.',
  },
];

const STEPS = [
  'Create your league with its name, city and state.',
  'Add your teams and give each manager their spot with their email address.',
  'Set your schedule and post your rules.',
  'Tell your players the name of your league. They find it in the app and sign up.',
];

export default function StartLeaguePage() {
  const [signupOpen, setSignupOpen] = useState<boolean | null>(null);

  useEffect(() => {
    api
      .getPlatform()
      .then((p) => setSignupOpen(p.signupOpen))
      .catch(() => setSignupOpen(false));
  }, []);

  return (
    <div className="league-finder-page">
      <main className="start-league">
        <p>
          <a href="/?find=1">← All leagues</a>
        </p>
        <img className="start-league-logo" src="/logo-mark.svg" alt="Hometown League" width="110" height="110" />
        <h1>Run your league on one app</h1>
        <p className="start-league-lead">
          Everything your league needs, in the pocket of every player. Players and managers always join free. A league
          pays one simple yearly fee.
        </p>

        <ul className="start-league-benefits">
          {BENEFITS.map((b) => (
            <li key={b.title}>
              <h2>{b.title}</h2>
              <p>{b.body}</p>
            </li>
          ))}
        </ul>

        <section aria-labelledby="how-it-works">
          <h2 id="how-it-works">How it works</h2>
          <ol className="start-league-steps">
            {STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>

        <section className="start-league-cta" aria-live="polite">
          {signupOpen === null && <p className="muted-copy">Loading…</p>}
          {signupOpen === true && (
            <a className="league-finder-start-btn" href="/leagues">
              Create your league
            </a>
          )}
          {signupOpen === false && (
            <p className="muted-copy">League sign-up is not open yet. Check back soon.</p>
          )}
        </section>
      </main>
    </div>
  );
}
