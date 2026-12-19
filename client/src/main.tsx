import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import LeaguesPage from './LeaguesPage';
import StartLeaguePage from './StartLeaguePage';
import RootGate from './RootGate';
import { AuthProvider } from './auth';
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
const isStartPage = barePath === '/start-a-league';

const app = <App />;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isLeaguesPage ? <LeaguesPage /> : isStartPage ? <StartLeaguePage /> : isFrontPage ? (
      <AuthProvider>
        <RootGate>{app}</RootGate>
      </AuthProvider>
    ) : (
      <AuthProvider>{app}</AuthProvider>
    )}
  </React.StrictMode>,
);
