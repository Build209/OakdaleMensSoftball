import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('./LeagueMap', () => ({
  default: ({ leagues, onOpen }: { leagues: Array<{ slug: string; name: string }>; onOpen: (l: { slug: string }) => void }) => (
    <div role="region" aria-label="Map of leagues">
      {leagues.map((l) => (
        <button key={l.slug} onClick={() => onOpen(l)}>
          Pin {l.name}
        </button>
      ))}
    </div>
  ),
}));
import LeagueFinder from './LeagueFinder';
import StartLeaguePage from './StartLeaguePage';
import RootGate from './RootGate';
import { AuthProvider } from './auth';
import { lastLeague, leagueBrowsePath, leagueHomePath, rememberLeague } from './league';

function mockFetch(handler: (url: string, init?: RequestInit) => { status?: number; body: unknown } | 'fail') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const out = handler(String(url), init);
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

describe('LeagueFinder map view', () => {
  it('switches between the list and a map, and a pin opens that league', async () => {
    mockFetch((url) => {
      if (url.includes('/api/platform')) return { body: { signupOpen: false, welcome: 'Hi', owner: false } };
      return {
        body: [
          { slug: 'oakdale', name: "Oakdale Men's Softball", city: 'Oakdale', state: 'CA', lat: 37.77, lng: -120.85 },
          { slug: 'unplaced', name: 'Unplaced League', city: 'Zzyzxville', state: 'CA', lat: null, lng: null },
        ],
      };
    });
    render(
      <AuthProvider>
        <LeagueFinder />
      </AuthProvider>,
    );
    expect(await screen.findByRole('button', { name: /Oakdale Men's Softball/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('region', { name: 'Map of leagues' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    expect(await screen.findByRole('region', { name: 'Map of leagues' })).toBeInTheDocument();
    expect(screen.getByText(/only in the list/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: "Pin Oakdale Men's Softball" }));
    expect(assign).toHaveBeenCalledWith('/?open=1');

    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(await screen.findByText('Unplaced League')).toBeInTheDocument();
  });
});

describe('LeagueFinder logos', () => {
  it('shows a league logo when it has one and its first letter when it does not', async () => {
    mockFetch((url) => {
      if (url.includes('/api/platform')) return { body: { signupOpen: false, welcome: 'Hi', owner: false } };
      return {
        body: [
          { slug: 'oakdale', name: "Oakdale Men's Softball", city: 'Oakdale', state: 'CA', logoUrl: null },
          { slug: 'logo', name: 'Zed League', city: 'Modesto', state: 'CA', logoUrl: '/api/leagues/logo/logo?v=1' },
        ],
      };
    });
    const { container } = render(
      <AuthProvider>
        <LeagueFinder />
      </AuthProvider>,
    );
    await screen.findByRole('button', { name: /Oakdale Men's Softball/ });
    const oakdale = screen.getByRole('button', { name: /Oakdale Men's Softball/ });
    expect(oakdale.querySelector('.league-avatar-letter')?.textContent).toBe('O');
    expect(oakdale.querySelector('img')).toBeNull();
    const zed = screen.getByRole('button', { name: /Zed League/ });
    expect(zed.querySelector('img')?.getAttribute('src')).toBe('/api/leagues/logo/logo?v=1');
    expect(container.querySelectorAll('.league-avatar')).toHaveLength(2);
  });
});

describe('LeagueFinder field address', () => {
  it('never shows where a league plays, even if the server were to send it', async () => {
    mockFetch((url) => {
      if (url.includes('/api/platform')) return { body: { signupOpen: false, welcome: 'Hi', owner: false } };
      return {
        body: [{ slug: 'oakdale', name: "Oakdale Men's Softball", city: 'Oakdale', state: 'CA', fieldAddress: 'Secret Park, 1 Main St' }],
      };
    });
    render(
      <AuthProvider>
        <LeagueFinder />
      </AuthProvider>,
    );
    await screen.findByRole('button', { name: /Oakdale Men's Softball/ });
    expect(document.body.textContent).not.toContain('Secret Park');
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    expect(document.body.textContent).not.toContain('Secret Park');
  });
});

describe('LeagueFinder near me', () => {
  const leagues = [
    { slug: 'la', name: 'A Far League', city: 'Los Angeles', state: 'CA', lat: 34.05, lng: -118.24 },
    { slug: 'oakdale', name: "Oakdale Men's Softball", city: 'Oakdale', state: 'CA', lat: 37.77, lng: -120.85 },
    { slug: 'unplaced', name: 'Unplaced League', city: 'Zzyzxville', state: 'CA', lat: null, lng: null },
  ];
  const names = () =>
    screen
      .getAllByRole('button')
      .filter((b) => b.closest('.league-finder-results'))
      .map((b) => b.querySelector('.league-finder-result-text')?.firstChild?.textContent);

  function renderFinder() {
    mockFetch((url) => {
      if (url.includes('/api/platform')) return { body: { signupOpen: false, welcome: 'Hi', owner: false } };
      return { body: leagues };
    });
    render(
      <AuthProvider>
        <LeagueFinder />
      </AuthProvider>,
    );
  }

  afterEach(() => {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });
  });

  it('has no Near me button on a device without location', async () => {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });
    renderFinder();
    await screen.findByRole('button', { name: /Oakdale Men's Softball/ });
    expect(screen.queryByRole('button', { name: 'Near me' })).toBeNull();
  });

  it('asks for location only when Near me is tapped, then lists the nearest league first', async () => {
    const getCurrentPosition = vi.fn((ok: PositionCallback) =>
      ok({ coords: { latitude: 37.64, longitude: -120.99 } } as GeolocationPosition),
    );
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } });
    renderFinder();
    await screen.findByRole('button', { name: /Oakdale Men's Softball/ });
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(names()).toEqual(['A Far League', "Oakdale Men's Softball", 'Unplaced League']);

    fireEvent.click(screen.getByRole('button', { name: 'Near me' }));
    await screen.findByRole('button', { name: 'Show A to Z' });
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(["Oakdale Men's Softball", 'A Far League', 'Unplaced League']);
    expect(screen.getByText(/stays on this device/)).toBeInTheDocument();
    // Both placed leagues show a distance; the one we could not place does not.
    expect(screen.getAllByText(/mi$/, { selector: '.league-finder-miles' })).toHaveLength(2);
    expect(screen.getAllByText(/mi$/, { selector: '.league-finder-miles' })[0].textContent).toMatch(/^1[12] mi$/);

    fireEvent.click(screen.getByRole('button', { name: 'Show A to Z' }));
    expect(names()).toEqual(['A Far League', "Oakdale Men's Softball", 'Unplaced League']);
  });

  it('explains what to do when location is refused, and the list still works', async () => {
    const getCurrentPosition = vi.fn((_ok: PositionCallback, fail: PositionErrorCallback) =>
      fail({ code: 1, message: 'denied' } as GeolocationPositionError),
    );
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } });
    renderFinder();
    await screen.findByRole('button', { name: /Oakdale Men's Softball/ });
    fireEvent.click(screen.getByRole('button', { name: 'Near me' }));
    expect(await screen.findByText(/Location is turned off/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Near me' })).toBeEnabled();
    expect(names()).toEqual(['A Far League', "Oakdale Men's Softball", 'Unplaced League']);
  });

  it('gives the map the person\'s position', async () => {
    const getCurrentPosition = vi.fn((ok: PositionCallback) =>
      ok({ coords: { latitude: 37.64, longitude: -120.99 } } as GeolocationPosition),
    );
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } });
    renderFinder();
    await screen.findByRole('button', { name: /Oakdale Men's Softball/ });
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    fireEvent.click(screen.getByRole('button', { name: 'Near me' }));
    await screen.findByRole('button', { name: 'Show A to Z' });
    expect(await screen.findByRole('region', { name: 'Map of leagues' })).toBeInTheDocument();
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
    const buttons = (await screen.findAllByRole('button')).filter((b) => !['List', 'Map'].includes(b.textContent ?? ''));
    // The round letter badge is decorative; the name is the first text after it.
    expect(buttons.map((b) => b.querySelector('.league-finder-result-text')?.firstChild?.textContent)).toEqual([
      'Alpha League',
      'Friday Night Slowpitch',
    ]);
    fireEvent.change(screen.getByLabelText(/Search leagues/i), {
      target: { value: 'fri' },
    });
    await waitFor(() =>
      expect(screen.getAllByRole('button').filter((b) => !['List', 'Map'].includes(b.textContent ?? ''))).toHaveLength(1),
    );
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

  it('says so when nothing matches', async () => {
    mockFetch((url) => {
      if (url === '/api/platform') return { body: { signupOpen: false } };
      return { body: [] };
    });
    render(<LeagueFinder />);
    fireEvent.change(screen.getByLabelText(/Search leagues/i), { target: { value: 'zzz' } });
    expect(await screen.findByText(/No league found/i)).toBeInTheDocument();
  });

  it('always offers Create a league, which opens the benefits page', async () => {
    mockFetch(() => ({ body: { signupOpen: false } }));
    render(<LeagueFinder />);
    expect(await screen.findByRole('link', { name: /Create a league/i })).toHaveAttribute('href', '/start-a-league');
  });

  it('shows the welcome message above the search, with no edit button for visitors', async () => {
    mockFetch(() => ({ body: { signupOpen: false, welcome: 'Welcome, ballplayers!', owner: false } }));
    render(<LeagueFinder />);
    expect(await screen.findByText('Welcome, ballplayers!')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit welcome/i })).not.toBeInTheDocument();
  });

  it('lets the platform owner edit and save the welcome message', async () => {
    const sent: unknown[] = [];
    mockFetch((url, init) => {
      if (url === '/api/platform/welcome' && init?.method === 'PUT') {
        sent.push(JSON.parse(String(init.body)));
        return { body: { welcome: 'New welcome' } };
      }
      if (url === '/api/platform') return { body: { signupOpen: false, welcome: 'Old welcome', owner: true } };
      return { body: [] };
    });
    render(<LeagueFinder />);
    fireEvent.click(await screen.findByRole('button', { name: /Edit welcome/i }));
    fireEvent.change(screen.getByLabelText(/Welcome message/i), { target: { value: 'New welcome' } });
    fireEvent.click(screen.getByRole('button', { name: /Save welcome/i }));
    await waitFor(() => expect(sent.length).toBe(1));
    expect(await screen.findByText('New welcome')).toBeInTheDocument();
    expect(sent).toEqual([{ text: 'New welcome' }]);
  });
});

describe('StartLeaguePage', () => {
  it('explains the benefits and links to the create form only when sign-up is open', async () => {
    mockFetch(() => ({ body: { signupOpen: true } }));
    const { unmount } = render(<StartLeaguePage />);
    expect(screen.getByRole('heading', { name: /Run your league on one app/i })).toBeInTheDocument();
    expect(screen.getByText(/Live scoring from the dugout/i)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Create your league/i })).toHaveAttribute('href', '/leagues');
    unmount();

    mockFetch(() => ({ body: { signupOpen: false } }));
    render(<StartLeaguePage />);
    expect(await screen.findByText(/not open yet/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Create your league/i })).not.toBeInTheDocument();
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

describe('LeagueFinder sign in', () => {
  function finderFetch() {
    mockFetch((url) => {
      if (url.includes('/api/platform')) return { body: { signupOpen: false, welcome: 'Hi', owner: false } };
      if (url.includes('/api/auth/me')) return { status: 401, body: { error: 'Not signed in' } };
      return { body: [] };
    });
  }

  it('has a Sign in button at the top that opens the Oakdale sign-in window', async () => {
    finderFetch();
    render(
      <AuthProvider>
        <LeagueFinder />
      </AuthProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/Signing in to/)).toBeTruthy();
    expect(screen.getByLabelText('Email')).toBeTruthy();
    // Sign-in only: new accounts are made inside a league, not from the front page.
    expect(screen.queryByRole('button', { name: 'Create account' })).toBeNull();
  });

  it('shows no sign-in button when rendered without an account provider', async () => {
    finderFetch();
    render(<LeagueFinder />);
    await screen.findByText('Find your league');
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  });
});
