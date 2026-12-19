import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LeaguesPage, { suggestSlug } from './LeaguesPage';

function mockFetch(handler: (url: string, init?: RequestInit) => { status?: number; body: unknown }) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const { status = 200, body } = handler(String(url), init);
      return { ok: status < 400, status, json: async () => body } as Response;
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('suggestSlug', () => {
  it('turns a league name into a web address', () => {
    expect(suggestSlug("Friday Night's Slowpitch!")).toBe('friday-night-s-slowpitch');
    expect(suggestSlug('  A  ')).toBe('a');
  });
});

describe('LeaguesPage', () => {
  it('explains that sign-up is not open when the server says so', async () => {
    mockFetch(() => ({ body: { signupOpen: false } }));
    render(<LeaguesPage />);
    expect(await screen.findByText(/not open yet/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/League name/i)).not.toBeInTheDocument();
  });

  it('creates a league and offers a link to it', async () => {
    const sent: unknown[] = [];
    mockFetch((url, init) => {
      if (url === '/api/platform') return { body: { signupOpen: true } };
      if (url === '/api/leagues' && init?.method === 'POST') {
        sent.push(JSON.parse(String(init.body)));
        return { status: 201, body: { slug: 'friday-night', name: 'Friday Night' } };
      }
      return { status: 404, body: { error: 'nope' } };
    });
    render(<LeaguesPage />);
    fireEvent.change(await screen.findByLabelText(/League name/i), { target: { value: 'Friday Night' } });
    expect(screen.getByLabelText(/Choose a web address/i)).toHaveValue('friday-night');
    fireEvent.change(screen.getByLabelText(/^City/i), { target: { value: 'Modesto' } });
    fireEvent.change(screen.getByLabelText(/^Field address/i), { target: { value: '100 Park Rd, Modesto' } });
    fireEvent.change(screen.getByLabelText(/^State/i), { target: { value: 'CA' } });
    fireEvent.change(screen.getByLabelText(/Your name/i), { target: { value: 'Sam Boss' } });
    fireEvent.change(screen.getByLabelText(/Your email/i), { target: { value: 'sam@example.com' } });
    fireEvent.change(screen.getByLabelText(/Password/i), { target: { value: 'a-long-password' } });
    fireEvent.click(screen.getByRole('button', { name: /Create league/i }));
    const link = await screen.findByRole('link', { name: /Open Friday Night/i });
    expect(link).toHaveAttribute('href', '/l/friday-night');
    expect(sent).toEqual([
      {
        name: 'Friday Night',
        slug: 'friday-night',
        adminName: 'Sam Boss',
        adminEmail: 'sam@example.com',
        adminPassword: 'a-long-password',
        city: 'Modesto',
        state: 'CA',
        fieldAddress: '100 Park Rd, Modesto',
      },
    ]);
  });

  it('shows the server message when a web address is taken', async () => {
    mockFetch((url, init) => {
      if (url === '/api/platform') return { body: { signupOpen: true } };
      if (init?.method === 'POST') return { status: 409, body: { error: 'That web address is already taken' } };
      return { status: 404, body: {} };
    });
    render(<LeaguesPage />);
    fireEvent.change(await screen.findByLabelText(/League name/i), { target: { value: 'Taken League' } });
    fireEvent.change(screen.getByLabelText(/^City/i), { target: { value: 'Modesto' } });
    fireEvent.change(screen.getByLabelText(/^Field address/i), { target: { value: '100 Park Rd, Modesto' } });
    fireEvent.change(screen.getByLabelText(/^State/i), { target: { value: 'CA' } });
    fireEvent.change(screen.getByLabelText(/Your name/i), { target: { value: 'Sam' } });
    fireEvent.change(screen.getByLabelText(/Your email/i), { target: { value: 'sam@example.com' } });
    fireEvent.change(screen.getByLabelText(/Password/i), { target: { value: 'a-long-password' } });
    fireEvent.click(screen.getByRole('button', { name: /Create league/i }));
    expect(await screen.findByText(/already taken/i)).toBeInTheDocument();
  });

  it('says so when no league exists at an address', async () => {
    mockFetch((url) => {
      if (url === '/api/platform') return { body: { signupOpen: false } };
      return { status: 404, body: { error: 'League not found' } };
    });
    render(<LeaguesPage />);
    fireEvent.change(await screen.findByLabelText(/League web address/i), { target: { value: 'nothing-here' } });
    fireEvent.click(screen.getByRole('button', { name: /Go to league/i }));
    await waitFor(() => expect(screen.getByText(/No league found/i)).toBeInTheDocument());
  });
});
