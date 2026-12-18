import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import LeaguesPage from './LeaguesPage';
import { AuthProvider } from './auth';
import './styles.css';

// /leagues is the league finder and sign-up page; everything else is a league app.
const isLeaguesPage = window.location.pathname.replace(/\/+$/, '') === '/leagues';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isLeaguesPage ? (
      <LeaguesPage />
    ) : (
      <AuthProvider>
        <App />
      </AuthProvider>
    )}
  </React.StrictMode>,
);
