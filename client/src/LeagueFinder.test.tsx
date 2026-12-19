import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LeagueFinder from './LeagueFinder';
import RootGate from './RootGate';
import { AuthProvider } from './auth';
import { lastLeague, leagueBrowsePath, leagueHomePath, rememberLeague } from './league';

function mockFetch(handler: (url: string) => { status?: number; body: unknown } | 'fail') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const out = handler(String(url));
      if (out === 'fail') throw new Error('offline');
      const { status = 200, body } = out;
      return { ok: status < 400, status, json: async () => body } as Response;
    }),
  );
}

const assign = vi.fn();
const replace = vi.fn();
function setLocation(search = '') {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, search, pathname: '/', assign, replace },
  });
}

beforeEach(() => {
  window.localStorage.clear();
  assign.mockReset();
  replace.mockReset();
  setLocation();
});
afterEach(() => vi.unstubAllGlobals());

describe('league memory', () => {
  it('browses Oakdale through a marker and other leagues by their own address', () => {
    expect(leagueBrowsePath('oakdale')).toBe('/?open=1');
    expect(leagueBrowsePath('friday-night')).toBe('/l/friday-night');
  });

  it('sends Oakdale to the root and every other league under /l/', () => {
    expect(leagueHomePath('oakdale')).toBe('/');
    expect(leagueHomePath('friday-night')).toBe('/l/friday-night');
  });

  it('remembers a league and ignores junk values', () => {
    expect(lastLeague()).toBeNull();
    rememberLeague('friday-night');
    expect(lastLeague()).toBe('friday-night');
    window.localStorage.setItem('oakdale.lastLeague', '../evil');
    expect(lastLeague()).toBeNull();
  });
});

describe('LeagueFinder', () => {
  it('shows the full list straight away, then narrows it when searching', async () => {
    const asked: string[] = [];
    mockFetch((url) => {
      if (url === '/api/platform') return { body: { signupOpen: false } };
      asked.push(url);
      return {
        body: url.endsWith('q=fri')
          ? [{ slug: 'friday-night', name: 'Friday Night Slowpitch' }]
          : [
              { slug: 'alpha', name: 'Alpha League' },
              { slug: 'friday-night', name: 'Friday Night Slowpitch' },
            ],
      };
    });
    render(<LeagueFinder />);
    expect(screen.getByLabelText(/Search leagues/i)).toBeInTheDocument();
    const buttons = await screen.findAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Alpha League', 'Friday Night Slowpitch']);
    fireEvent.change(screen.getByLabelText(/Search leagues/i), {
      target: { value: 'fri' },
    });
    await waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(1));
    expect(asked).toContain('/api/leagues?q=fri');
  });

  it('opens a league for browsing without making it the device league', async () => {
    mockFetch((url) => {
      if (url === '/api/platform') return { body: { signupOpen: false } };
      if (url.startsWith('/api/leagues?q='))
        return {
          body: [{ slug: 'friday-night', name: 'Friday Night Slowpitch' }],
        };
      return { status: 404, body: {} };
    });
    render(<LeagueFinder />);
    fireEvent.change(screen.getByLabelText(/Search leagues/i), {
      target: { value: 'friday' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Friday Night Slowpitch' }));
    expect(lastLeague()).toBeNull();
    expect(assign).toHaveBeenCalledWith('/l/friday-night');
  });

  it('says so when nothing matches and offers to start a league only when sign-up is open', async () => {
    mockFetch((url) => {
      if (url === '/api/platform') return { body: { signupOpen: true } };
      return { body: [] };
    });
    render(<LeagueFinder />);
    fireEvent.change(screen.getByLabelText(/Search leagues/i), {
      target: { value: 'zzz' },
    });
    expect(await screen.findByText(/No league found/i)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Start one/i })).toHaveAttribute('href', '/leagues');
  });
});

describe('RootGate', () => {
  const app = <div>league app</div>;

  it('shows the finder to a new visitor who is not signed in', async () => {
    mockFetch((url) => (url === '/api/auth/me' ? { body: { user: null } } : { body: { signupOpen: false } }));
    render(<RootGate>{app}</RootGate>);
    expect(await screen.findByRole('heading', { name: /Find your league/i })).toBeInTheDocument();
    expect(screen.queryByText('league app')).not.toBeInTheDocument();
  });

  it('lets a signed-in Oakdale member straight in', async () => {
    mockFetch(() => ({ body: { user: { id: 'u1' } } }));
    render(<RootGate>{app}</RootGate>);
    expect(await screen.findByText('league app')).toBeInTheDocument();
    expect(lastLeague()).toBe('oakdale');
  });

  it('opens the remembered Oakdale league without asking again', async () => {
    rememberLeague('oakdale');
    mockFetch(() => 'fail');
    render(<RootGate>{app}</RootGate>);
    expect(await screen.findByText('league app')).toBeInTheDocument();
  });

  it('sends a remembered other league to its own address', async () => {
    rememberLeague('friday-night');
    mockFetch(() => 'fail');
    render(<RootGate>{app}</RootGate>);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/l/friday-night'));
  });

  it('shows the finder when asked to switch league, even if one is remembered', async () => {
    rememberLeague('oakdale');
    setLocation('?find=1');
    mockFetch(() => ({ body: { signupOpen: false } }));
    render(<RootGate>{app}</RootGate>);
    expect(await screen.findByRole('heading', { name: /Find your league/i })).toBeInTheDocument();
  });

  it('shows Oakdale when it is opened from the finder, even if another league is the device league', async () => {
    rememberLeague('friday-night');
    setLocation('?open=1');
    mockFetch(() => 'fail');
    render(<RootGate>{app}</RootGate>);
    expect(await screen.findByText('league app')).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it('keeps the app when offline with nothing remembered', async () => {
    mockFetch(() => 'fail');
    render(<RootGate>{app}</RootGate>);
    expect(await screen.findByText('league app')).toBeInTheDocument();
  });
});

describe('which league is "mine"', () => {
  it('is set by being signed in to it, not by looking at it', async () => {
    mockFetch(() => ({ body: { user: null } }));
    const { unmount } = render(<AuthProvider>x</AuthProvider>);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(lastLeague()).toBeNull();
    unmount();

    mockFetch(() => ({ body: { user: { id: 'u1', name: 'Pat', email: 'pat@example.com', role: 'player' } } }));
    render(<AuthProvider>x</AuthProvider>);
    await waitFor(() => expect(lastLeague()).toBe('oakdale'));
  });
});
