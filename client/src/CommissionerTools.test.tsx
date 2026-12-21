import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from './auth';
import { FieldAddressPanel, LeagueLogoPanel, SetupChecklist, WhereWePlayCard, LeagueSetupPanel, NoticeComposer, NoticeFeed, ScheduleTools, WeekTurnoutCard } from './CommissionerTools';

vi.mock('./image', async (orig) => ({
  ...(await orig<typeof import('./image')>()),
  // jsdom cannot draw pictures, so the resize step is replaced by a fixed result.
  fileToLogoDataUrl: vi.fn(async () => 'data:image/jpeg;base64,AAAA'),
}));

type Call = { method: string; url: string; body: unknown };
type Handler = (call: Call) => { status?: number; body: unknown } | undefined;

function mockApi(user: object | null, handler: Handler) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call: Call = {
        method: init?.method ?? 'GET',
        url: String(url),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      };
      calls.push(call);
      let out = handler(call);
      if (!out && call.url.endsWith('/api/auth/me')) out = { body: { user } };
      const { status = 200, body } = out ?? { body: {} };
      return { ok: status < 400, status, json: async () => body } as Response;
    }),
  );
  return calls;
}

const admin = { id: 'a1', name: 'Boss', email: 'boss@example.com', role: 'admin', teamId: null };
const manager = { id: 'm1', name: 'Mo', email: 'mo@example.com', role: 'manager', teamId: 't1', onRoster: true };
const player = { id: 'p1', name: 'Pat', email: 'pat@example.com', role: 'player', teamId: 't1' };

const wrap = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);

afterEach(() => vi.unstubAllGlobals());

describe('LeagueSetupPanel', () => {
  const teams = [
    { id: 't1', name: 'Blue Jays' },
    { id: 't2', name: 'Red Sox' },
  ];

  it('shows progress toward the team count and signs up a team with its manager', async () => {
    const calls = mockApi(admin, (c) => {
      if (c.url.endsWith('/api/teams') && c.method === 'GET') return { body: teams };
      if (c.url.endsWith('/api/manager-emails')) {
        return { body: [{ email: 'mo@example.com', name: 'Mo', teamId: 't1', teamName: 'Blue Jays', status: 'pending' }] };
      }
      if (c.url.endsWith('/api/team-limit') && c.method === 'GET') return { body: { limit: 4, count: 2 } };
      if (c.url.endsWith('/api/team-signups')) {
        return { status: 201, body: { team: { id: 't3', name: 'Cubs' }, status: 'invited', email: 'cy@example.com' } };
      }
    });
    wrap(<LeagueSetupPanel />);
    expect(await screen.findByTestId('team-progress')).toHaveTextContent('2 of 4 teams signed up. 2 to go.');
    expect(await screen.findByText(/waiting for sign-up/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Cubs' } });
    fireEvent.change(screen.getByLabelText('Manager name'), { target: { value: 'Cy' } });
    fireEvent.change(screen.getByLabelText('Manager email'), { target: { value: 'cy@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add team and manager' }));

    await waitFor(() => expect(screen.getByText(/becomes the manager when they sign up with cy@example.com/)).toBeInTheDocument());
    const sent = calls.find((c) => c.url.endsWith('/api/team-signups'))!;
    expect(sent.body).toEqual({ teamName: 'Cubs', managerName: 'Cy', managerEmail: 'cy@example.com', onRoster: true });
  });

  it('hides the sign-up form once the league is full and saves a new count', async () => {
    const calls = mockApi(admin, (c) => {
      if (c.url.endsWith('/api/teams') && c.method === 'GET') return { body: teams };
      if (c.url.endsWith('/api/manager-emails')) return { body: [] };
      if (c.url.endsWith('/api/team-limit') && c.method === 'GET') return { body: { limit: 2, count: 2 } };
      if (c.url.endsWith('/api/team-limit') && c.method === 'PUT') return { body: { limit: 3, count: 2 } };
    });
    wrap(<LeagueSetupPanel />);
    expect(await screen.findByText(/Your league is full\. Raise/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Manager email')).toBeNull();
    fireEvent.change(screen.getByLabelText('Number of teams in the league'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(screen.getByText('Your league is set to 3 teams.')).toBeInTheDocument());
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ limit: 3 });
  });

  it('asks before deleting a team, and again when it has finished games', async () => {
    let deletes = 0;
    const calls = mockApi(admin, (c) => {
      if (c.url.endsWith('/api/teams') && c.method === 'GET') return { body: teams };
      if (c.url.endsWith('/api/manager-emails')) return { body: [] };
      if (c.url.endsWith('/api/team-limit') && c.method === 'GET') return { body: { limit: null, count: 2 } };
      if (c.url.endsWith('/api/teams/t1') && c.method === 'DELETE') {
        deletes += 1;
        return (c.body as { force: boolean }).force
          ? { body: { ok: true } }
          : { status: 409, body: { error: 'This team has 3 finished games that count in the standings.' } };
      }
    });
    wrap(<LeagueSetupPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Blue Jays' }));
    expect(deletes).toBe(0); // nothing is sent until they confirm
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete Blue Jays' }));
    expect(await screen.findByText(/3 finished games/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Blue Jays anyway' }));
    await waitFor(() => expect(screen.getByText('Team deleted.')).toBeInTheDocument());
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.body)).toEqual([{ force: false }, { force: true }]);
  });
});

describe('ScheduleTools', () => {
  const teams = [
    { id: 't1', name: 'Blue Jays' },
    { id: 't2', name: 'Red Sox' },
  ];
  const game = (over: object = {}) => ({
    id: 'g1',
    date: '2027-05-04',
    time: '6:00 PM',
    field: 'North',
    location: 'Park',
    week: 1,
    homeTeamId: 't1',
    awayTeamId: 't2',
    homeTeamName: 'Blue Jays',
    awayTeamName: 'Red Sox',
    homeScore: null,
    awayScore: null,
    played: false,
    ...over,
  });

  it('builds a schedule from the commissioner’s own settings', async () => {
    const calls = mockApi(admin, (c) => {
      if (c.url.endsWith('/api/teams')) return { body: teams };
      if (c.url.endsWith('/api/schedule') && c.method === 'GET') return { body: [] };
      if (c.url.endsWith('/api/team-limit')) return { body: { limit: 2, count: 2 } };
      if (c.url.endsWith('/api/schedule/generate')) return { status: 201, body: [game(), game({ id: 'g2' })] };
    });
    wrap(<ScheduleTools />);
    fireEvent.change(await screen.findByLabelText('First game date'), { target: { value: '2027-05-04' } });
    fireEvent.change(screen.getByLabelText('Weeks in the season'), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('Park or complex name'), { target: { value: 'Beard Brook' } });
    fireEvent.change(screen.getByLabelText('Fields'), { target: { value: 'North, South' } });
    fireEvent.click(screen.getByRole('button', { name: 'Build schedule' }));
    await waitFor(() => expect(screen.getByText('Built 2 games over 6 weeks.')).toBeInTheDocument());
    expect(calls.find((c) => c.url.endsWith('/api/schedule/generate'))!.body).toEqual({
      startDate: '2027-05-04',
      weeks: 6,
      location: 'Beard Brook',
      fields: ['North', 'South'],
      earlyTime: '6:00 PM',
      lateTime: '7:30 PM',
    });
  });

  it('will not replace a season with scores until the box is ticked', async () => {
    const calls = mockApi(admin, (c) => {
      if (c.url.endsWith('/api/teams')) return { body: teams };
      if (c.url.endsWith('/api/schedule') && c.method === 'GET') {
        return { body: [game({ played: true, homeScore: 5, awayScore: 3 })] };
      }
      if (c.url.endsWith('/api/team-limit')) return { body: { limit: null, count: 2 } };
      if (c.url.endsWith('/api/schedule/generate')) return { status: 201, body: [game()] };
    });
    wrap(<ScheduleTools />);
    fireEvent.change(await screen.findByLabelText('First game date'), { target: { value: '2027-06-01' } });
    await screen.findByText(/erases 1 finished game/);
    fireEvent.click(screen.getByRole('button', { name: 'Replace schedule' }));
    expect(await screen.findByText(/Tick the box/)).toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith('/api/schedule/generate'))).toBe(false);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Replace schedule' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/api/schedule/generate'))).toBe(true));
    expect((calls.find((c) => c.url.endsWith('/api/schedule/generate'))!.body as { confirmReplace: boolean }).confirmReplace).toBe(true);
  });

  it('edits and removes a single game', async () => {
    const calls = mockApi(admin, (c) => {
      if (c.url.endsWith('/api/teams')) return { body: teams };
      if (c.url.endsWith('/api/schedule') && c.method === 'GET') return { body: [game()] };
      if (c.url.endsWith('/api/team-limit')) return { body: { limit: null, count: 2 } };
      if (c.url.endsWith('/api/games/g1') && c.method === 'PUT') return { body: game({ time: '9:00 PM' }) };
      if (c.url.endsWith('/api/games/g1') && c.method === 'DELETE') return { body: { ok: true } };
    });
    wrap(<ScheduleTools />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Blue Jays vs Red Sox week 1' }));
    fireEvent.change(screen.getByLabelText('Time for Blue Jays vs Red Sox'), { target: { value: '9:00 PM' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save game' }));
    await waitFor(() => expect(screen.getByText('Game updated.')).toBeInTheDocument());
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ time: '9:00 PM', date: '2027-05-04', week: 1 });
    expect((calls.find((c) => c.method === 'PUT')!.body as object)).not.toHaveProperty('homeTeamId');

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Blue Jays vs Red Sox week 1' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove Blue Jays vs Red Sox week 1' }));
    await waitFor(() => expect(screen.getByText('Game removed.')).toBeInTheDocument());
  });
});

describe('Messages', () => {
  const notices = [
    { id: 'n1', scope: 'league', teamId: null, authorId: 'a1', authorName: 'Boss', text: 'Rainout Tuesday', createdAt: '2027-05-04T18:00:00Z' },
    { id: 'n2', scope: 'team', teamId: 't1', authorId: 'm1', authorName: 'Mo', text: 'Wear white', createdAt: '2027-05-04T19:00:00Z' },
  ];

  it('shows league and team messages and keeps them visible when alerts are turned off', async () => {
    let muted = false;
    const calls = mockApi(player, (c) => {
      if (c.url.endsWith('/api/notices') && c.method === 'GET') return { body: { notices, muted } };
      if (c.url.endsWith('/api/teams')) return { body: [{ id: 't1', name: 'Blue Jays' }] };
      if (c.url.endsWith('/api/notices/preferences')) {
        muted = (c.body as { muted: boolean }).muted;
        return { body: { muted } };
      }
    });
    wrap(<NoticeFeed />);
    expect(await screen.findByText('Rainout Tuesday')).toBeInTheDocument();
    expect(screen.getByText('Wear white')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove message/ })).toBeNull(); // players cannot remove
    expect(screen.queryByRole('form', { name: 'Send a message' })).toBeNull(); // or send

    fireEvent.click(screen.getByLabelText('Turn off alerts'));
    await waitFor(() => expect(screen.getByText('Alerts are off. Messages still show here.')).toBeInTheDocument());
    expect(screen.getByText('Rainout Tuesday')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ muted: true });
  });

  it('lets a manager message only their team', async () => {
    const calls = mockApi(manager, (c) => {
      if (c.url.endsWith('/api/notices') && c.method === 'GET') return { body: { notices: [], muted: false } };
      if (c.url.endsWith('/api/teams')) return { body: [{ id: 't1', name: 'Blue Jays' }] };
      if (c.url.endsWith('/api/notices') && c.method === 'POST') return { status: 201, body: notices[1] };
    });
    wrap(<NoticeFeed />);
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Practice Sunday' } });
    expect(screen.queryByLabelText('Send to')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(screen.getByText(/Sent\./)).toBeInTheDocument());
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ scope: 'team', text: 'Practice Sunday' });
  });

  it('lets the commissioner choose the whole league or one team', async () => {
    const calls = mockApi(admin, (c) => {
      if (c.url.endsWith('/api/teams')) return { body: [{ id: 't1', name: 'Blue Jays' }] };
      if (c.url.endsWith('/api/notices') && c.method === 'POST') return { status: 201, body: notices[0] };
    });
    wrap(<NoticeComposer />);
    const send = await screen.findByLabelText('Send to');
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Season starts May 4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ scope: 'league', text: 'Season starts May 4' });
    await waitFor(() => expect(screen.getByRole('option', { name: 'Team: Blue Jays' })).toBeInTheDocument());
    fireEvent.change(send, { target: { value: 't1' } });
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Jays only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2));
    expect(calls.filter((c) => c.method === 'POST')[1].body).toEqual({ scope: 'team', teamId: 't1', text: 'Jays only' });
  });

  it('shows nothing to a player in the composer', async () => {
    const calls = mockApi(player, () => undefined);
    const { container } = wrap(<NoticeComposer />);
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/api/auth/me'))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector('form')).toBeNull();
  });
});

describe('LeagueLogoPanel', () => {
  it('shows the letter until a logo is uploaded, then lets the commissioner remove it', async () => {
    let logoUrl: string | null = null;
    const calls = mockApi(admin, (c) => {
      if (c.url === '/api/leagues/oakdale') return { body: { slug: 'oakdale', name: "Oakdale Men's Softball", logoUrl } };
      if (c.url.endsWith('/api/logo') && c.method === 'PUT') {
        logoUrl = (c.body as { logo: string | null }).logo ? '/api/leagues/oakdale/logo?v=1' : null;
        return { body: { ok: true } };
      }
      return undefined;
    });
    const { container } = wrap(<LeagueLogoPanel />);
    await waitFor(() => expect(container.querySelector('.league-avatar-letter')?.textContent).toBe('O'));
    expect(screen.getByText(/Optional/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove logo' })).toBeNull();

    const file = new File(['x'], 'logo.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Choose league logo'), { target: { files: [file] } });
    expect(await screen.findByText('Logo saved.')).toBeInTheDocument();
    const put = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/api/logo'))!;
    expect(put.body).toEqual({ logo: 'data:image/jpeg;base64,AAAA' });
    await waitFor(() => expect(container.querySelector('img.league-avatar')).not.toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Remove logo' }));
    expect(await screen.findByText(/shows its letter again/)).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'PUT').at(-1)!.body).toEqual({ logo: null });
    await waitFor(() => expect(container.querySelector('.league-avatar-letter')).not.toBeNull());
  });

  it('refuses a file that is not a picture without calling the server', async () => {
    const calls = mockApi(admin, (c) => {
      if (c.url === '/api/leagues/oakdale') return { body: { slug: 'oakdale', name: 'Oakdale', logoUrl: null } };
      return undefined;
    });
    wrap(<LeagueLogoPanel />);
    await screen.findByLabelText('Choose league logo');
    const file = new File(['x'], 'notes.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('Choose league logo'), { target: { files: [file] } });
    expect(await screen.findByText(/Pick a picture file/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });
});

describe('Field address', () => {
  const onTeamPlayer = { ...player, teamId: 't1' };
  const freeAgent = { ...player, teamId: null };

  it('warns the commissioner while it is missing, then saves it', async () => {
    let address: string | null = null;
    const calls = mockApi(admin, (c) => {
      if (c.url.endsWith('/api/field-address') && c.method === 'GET') return { body: { fieldAddress: address } };
      if (c.url.endsWith('/api/field-address') && c.method === 'PUT') {
        address = (c.body as { fieldAddress: string }).fieldAddress;
        return { body: { ok: true } };
      }
      return undefined;
    });
    wrap(<FieldAddressPanel />);
    expect(await screen.findByText(/does not have a field address yet/)).toBeInTheDocument();
    expect(screen.getByText(/Only people on a team/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Address of the field or park'), {
      target: { value: 'Beard Brook Park, 1 Park Rd, Oakdale, CA' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save address' }));
    expect(await screen.findByText('Field address saved.')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ fieldAddress: 'Beard Brook Park, 1 Park Rd, Oakdale, CA' });
    expect(screen.queryByText(/does not have a field address yet/)).toBeNull();
  });

  it('shows the address and a safe directions link to a player placed on a team', async () => {
    mockApi(onTeamPlayer, (c) =>
      c.url.endsWith('/api/field-address') ? { body: { fieldAddress: 'Beard Brook Park, Oakdale, CA' } } : undefined,
    );
    wrap(<WhereWePlayCard />);
    expect(await screen.findByText('Beard Brook Park, Oakdale, CA')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Directions' });
    expect(link.getAttribute('href')).toBe(
      'https://www.google.com/maps/search/?api=1&query=Beard%20Brook%20Park%2C%20Oakdale%2C%20CA',
    );
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('never asks for the address, or shows it, for a visitor or a player with no team', async () => {
    for (const who of [null, freeAgent]) {
      const calls = mockApi(who, () => undefined);
      const { container, unmount } = wrap(<WhereWePlayCard />);
      expect(await screen.findByText(/shared with team members once a manager approves you/)).toBeInTheDocument();
      expect(container.querySelector('.where-we-play-address')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Directions' })).toBeNull();
      await new Promise((r) => setTimeout(r, 30));
      expect(calls.some((c) => c.url.endsWith('/api/field-address'))).toBe(false);
      unmount();
      vi.unstubAllGlobals();
    }
  });

  it('reminds the commissioner when it is missing', async () => {
    mockApi(admin, (c) => (c.url.endsWith('/api/field-address') ? { body: { fieldAddress: null } } : undefined));
    wrap(<WhereWePlayCard />);
    expect(await screen.findByText(/Add your league's field address in Admin/)).toBeInTheDocument();
  });
});

describe('SetupChecklist', () => {
  const STARTER_RULES = 'TUESDAY — LEAGUE RULES\n\nThe league commissioner can edit these rules from the Admin tab.';
  const STARTER_WELCOME = 'Welcome! The commissioner can change this message from the Admin tab.';

  function mockLeague(state: {
    address: string | null;
    limit: number | null;
    count: number;
    games: number;
    rules: string;
    welcome: string;
    logoUrl: string | null;
  }) {
    mockApi(admin, (c) => {
      if (c.url.endsWith('/api/field-address')) return { body: { fieldAddress: state.address } };
      if (c.url.endsWith('/api/team-limit')) return { body: { limit: state.limit, count: state.count } };
      if (c.url.endsWith('/api/schedule')) return { body: Array.from({ length: state.games }, (_, i) => ({ id: `g${i}` })) };
      if (c.url.endsWith('/api/rules')) return { body: { rules: state.rules } };
      if (c.url.endsWith('/api/landing')) return { body: { headline: 'H', body: state.welcome } };
      if (c.url === '/api/leagues/oakdale') return { body: { slug: 'oakdale', name: 'Oakdale', logoUrl: state.logoUrl } };
      return undefined;
    });
  }

  it('lists what a brand-new league still needs, with the logo marked optional', async () => {
    mockLeague({ address: null, limit: null, count: 0, games: 0, rules: STARTER_RULES, welcome: STARTER_WELCOME, logoUrl: null });
    wrap(<SetupChecklist />);
    expect(await screen.findByText('0 of 6 required steps done.')).toBeInTheDocument();
    for (const label of [
      'Add your field address',
      'Set how many teams you will have',
      'Sign up your teams and managers',
      'Build your schedule',
      'Write your league rules',
      'Write your welcome message',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByText(/Add a league logo/)).toBeInTheDocument();
    expect(screen.getByText(/\(optional\)/)).toBeInTheDocument();
  });

  it('ticks steps off from the league\'s real data', async () => {
    mockLeague({
      address: '1 Park Way, Modesto',
      limit: 4,
      count: 2,
      games: 0,
      rules: 'My own rules',
      welcome: 'Come play!',
      logoUrl: null,
    });
    wrap(<SetupChecklist />);
    expect(await screen.findByText('4 of 6 required steps done.')).toBeInTheDocument();
    expect(screen.getByText('2 of 4 signed up.')).toBeInTheDocument();
    // Open steps are buttons that jump to the right panel; done steps are plain text.
    expect(screen.getByRole('button', { name: 'Build your schedule' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign up your teams and managers' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add your field address' })).toBeNull();
  });

  it('collapses to a short note once every required step is done', async () => {
    mockLeague({
      address: '1 Park Way, Modesto',
      limit: 2,
      count: 2,
      games: 6,
      rules: 'My own rules',
      welcome: 'Come play!',
      logoUrl: null,
    });
    wrap(<SetupChecklist />);
    expect(await screen.findByText(/Your league is set up/)).toBeInTheDocument();
    expect(screen.queryByText(/required steps done/)).toBeNull();
  });
});

describe('WeekTurnoutCard', () => {
  const rosterFor = (id: string) => ({
    team: { id, name: id === 't1' ? 'Blue Jays' : 'Red Sox' },
    members:
      id === 't1'
        ? [
            { id: 'p1', name: 'Pat', number: 1, checkIn: 'in' },
            { id: 'p2', name: 'Quinn', number: 2, checkIn: 'out' },
            { id: 'p3', name: 'Sam', number: 3, checkIn: null },
          ]
        : [{ id: 'p4', name: 'Rae', number: 4, checkIn: null }],
    currentWeek: { week: 7, date: '2031-06-04' },
  });

  it('shows each team\'s turnout and opens names on request', async () => {
    mockApi(admin, (c) => {
      if (c.url.endsWith('/api/teams')) return { body: [{ id: 't1', name: 'Blue Jays' }, { id: 't2', name: 'Red Sox' }] };
      const m = c.url.match(/\/api\/teams\/(t\d)\/roster/);
      if (m) return { body: rosterFor(m[1]) };
    });
    render(<WeekTurnoutCard />);
    expect(await screen.findByText(/Week 7/)).toBeInTheDocument();
    const jays = screen.getByRole('button', { name: /Blue Jays/ });
    expect(jays).toHaveTextContent('🥎 1 · 🚫 1 · — 1');
    expect(screen.queryByText('Pat')).toBeNull();
    fireEvent.click(jays);
    const list = screen.getByRole('list', { name: 'Blue Jays turnout' });
    expect(list).toHaveTextContent('Pat');
    expect(list).toHaveTextContent('no answer yet');
    expect(list.textContent!.indexOf('Pat')).toBeLessThan(list.textContent!.indexOf('Quinn'));
    expect(list.textContent!.indexOf('Quinn')).toBeLessThan(list.textContent!.indexOf('Sam'));
  });

  it('stays out of the way when there is nothing to show', async () => {
    mockApi(admin, (c) => {
      if (c.url.endsWith('/api/teams')) return { body: [] };
    });
    const { container } = render(<WeekTurnoutCard />);
    await new Promise((r) => setTimeout(r, 30));
    expect(container.textContent).toBe('');
  });
});
