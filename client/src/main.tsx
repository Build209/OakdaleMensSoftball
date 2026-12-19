import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import LeaguesPage from './LeaguesPage';
import RootGate from './RootGate';
import { AuthProvider } from './auth';
import { DEFAULT_LEAGUE, currentLeagueSlug, rememberLeague } from './league';
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import './styles.css';
import './redesign.css';

// /leagues is the league finder and sign-up page; everything else is a league app.
const barePath = window.location.pathname.replace(/\/+$/, '');
const isLeaguesPage = barePath === '/leagues';
const isFrontPage = barePath === '';

// Opening any league page (a shared link, an installed app) makes it this device's league.
if (!isLeaguesPage && !isFrontPage) rememberLeague(currentLeagueSlug() ?? DEFAULT_LEAGUE);

const app = (
  <AuthProvider>
    <App />
  </AuthProvider>
);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isLeaguesPage ? <LeaguesPage /> : isFrontPage ? <RootGate>{app}</RootGate> : app}
  </React.StrictMode>,
);
