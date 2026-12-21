import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LeagueRulesBook, splitRuleLabel } from './LeagueRulesBook';

type Call = { method: string; url: string; body: unknown };
type Reply = { status?: number; body: unknown };

const FIELDS = [
  { key: 'starting_count', label: 'Starting count', type: 'enum', options: ['0-0', '1-1'] },
  { key: 'division_class', label: "Class/division (e.g. Men's C, Coed Rec)", type: 'text' },
  { key: 'run_rule', label: 'Run rule / mercy', type: 'text' },
];

const RESULTS = [
  { id: 'usas', name: 'USA Softball 2026 - Adult Slow Pitch', aliases: ['ASA'], edition: '2026', region: ['US nationwide'], tags: [], notes: 'Key values re-read.' },
  { id: 'usssa', name: 'USSSA 2026 - Slow Pitch', aliases: [], edition: '2026', region: ['South'], tags: [], notes: '' },
  { id: 'custom_blank', name: "My league's own rules (blank start)", aliases: [], edition: null, region: ['any'], tags: [], notes: '' },
];

function ruleSet(over: Partial<{ edited: boolean; doc: string | null }> = {}) {
  return {
    baseId: 'usssa',
    baseName: 'USSSA 2026 - Slow Pitch',
    fields: {
      starting_count: { value: over.edited ? '1-1' : '0-0', edited: Boolean(over.edited) },
      division_class: { value: null, edited: false },
      run_rule: { value: '25 after 3', edited: false },
    },
    documentUrl: over.doc ?? null,
    updatedAt: '2026-12-21T10:00:00.000Z',
  };
}

function mockApi(state: { current: ReturnType<typeof ruleSet> | null }, extra?: (c: Call) => Reply | undefined) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call: Call = { method: init?.method ?? 'GET', url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      let out = extra?.(call);
      if (!out) {
        if (call.url.includes('/api/rules-catalog')) out = { body: { asOf: '2026-12-21', fields: FIELDS, ruleSets: RESULTS } };
        else if (call.url.endsWith('/api/rule-set') && call.method === 'GET') out = { body: { ruleSet: state.current, fields: FIELDS } };
        else if (call.url.endsWith('/api/rule-set/base')) {
          state.current = ruleSet();
          out = { body: { ruleSet: state.current, fields: FIELDS } };
        } else if (call.url.endsWith('/api/rule-set/fields')) {
          const b = call.body as { fields: Record<string, string | null>; documentUrl?: string | null };
          const next = ruleSet({ edited: true, doc: b.documentUrl ?? null });
          state.current = next;
          out = { body: { ruleSet: next, fields: FIELDS } };
        } else if (call.url.endsWith('/api/rule-set/reset')) {
          state.current = ruleSet();
          out = { body: { ruleSet: state.current, fields: FIELDS } };
        }
      }
      const { status = 200, body } = out ?? { body: {} };
      return { ok: status < 400, status, json: async () => body } as Response;
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('splitRuleLabel', () => {
  it('separates a hint in parentheses', () => {
    expect(splitRuleLabel("Class/division (e.g. Men's C, Coed Rec)")).toEqual({ title: 'Class/division', hint: "e.g. Men's C, Coed Rec" });
    expect(splitRuleLabel('Starting count')).toEqual({ title: 'Starting count', hint: null });
  });
});

describe('LeagueRulesBook for players and visitors', () => {
  it('shows nothing until the commissioner picks a rule set', async () => {
    mockApi({ current: null });
    const { container } = render(<LeagueRulesBook canEdit={false} />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('shows filled-in rules read-only, with the league rulebook link', async () => {
    mockApi({ current: ruleSet({ doc: 'https://example.com/rules.pdf' }) });
    render(<LeagueRulesBook canEdit={false} />);
    const book = await screen.findByTestId('rulebook-readonly');
    expect(within(book).getByText('Starting count')).toBeInTheDocument();
    expect(within(book).getByText('0-0')).toBeInTheDocument();
    expect(within(book).queryByText('Class/division')).not.toBeInTheDocument(); // empty rules are hidden
    expect(within(book).getByRole('link', { name: /full rulebook/ })).toHaveAttribute('href', 'https://example.com/rules.pdf');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('LeagueRulesBook for the commissioner', () => {
  it('opens the search, filters it, and copies the chosen rule set', async () => {
    const state = { current: null as ReturnType<typeof ruleSet> | null };
    const calls = mockApi(state);
    render(<LeagueRulesBook canEdit />);
    expect(await screen.findByText(/USA Softball 2026 - Adult Slow Pitch/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search rule sets'), { target: { value: 'usssa' } });
    await waitFor(() => expect(calls.some((c) => c.url.includes('q=usssa'))).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: 'Use USSSA 2026 - Slow Pitch' }));
    expect(await screen.findByText(/Your league now starts from USSSA 2026/)).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/api/rule-set/base'))!.body).toEqual({ baseId: 'usssa', replaceEdits: false });
    expect(screen.getByLabelText('Starting count')).toHaveValue('0-0');
    expect(screen.getByLabelText('Class/division')).toHaveValue('');
    expect(screen.getByLabelText('Class/division')).toHaveAttribute('placeholder', "Not specified, e.g. Men's C, Coed Rec");
  });

  it('saves only what changed, and marks it as changed with a reset', async () => {
    const state = { current: ruleSet() as ReturnType<typeof ruleSet> | null };
    const calls = mockApi(state);
    render(<LeagueRulesBook canEdit />);
    const count = await screen.findByLabelText('Starting count');
    expect(screen.getByRole('button', { name: 'Save rules' })).toBeDisabled();

    fireEvent.change(count, { target: { value: '1-1' } });
    fireEvent.change(screen.getByLabelText("Link to your league's own rulebook"), { target: { value: 'https://example.com/ours.pdf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));

    expect(await screen.findByText('Rules saved.')).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/api/rule-set/fields'))!.body).toEqual({
      fields: { starting_count: '1-1' },
      documentUrl: 'https://example.com/ours.pdf',
    });
    expect(screen.getByText(/changed by you/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset Starting count to the base value' }));
    expect(await screen.findByText('Put back to the base value.')).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/api/rule-set/reset'))!.body).toEqual({ fieldKey: 'starting_count' });
  });

  it('turns an emptied box into not specified', async () => {
    const calls = mockApi({ current: ruleSet() });
    render(<LeagueRulesBook canEdit />);
    fireEvent.change(await screen.findByLabelText('Run rule / mercy'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    await screen.findByText('Rules saved.');
    expect(calls.find((c) => c.url.endsWith('/api/rule-set/fields'))!.body).toEqual({ fields: { run_rule: null } });
  });

  it('asks before replacing edited rules when changing the rule set', async () => {
    const calls = mockApi({ current: ruleSet({ edited: true }) });
    render(<LeagueRulesBook canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Change rule set' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use USA Softball 2026 - Adult Slow Pitch' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(/replaces them/);
    expect(calls.some((c) => c.url.endsWith('/api/rule-set/base'))).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace my edits' }));
    await screen.findByText(/Your league now starts from/);
    expect(calls.find((c) => c.url.endsWith('/api/rule-set/base'))!.body).toEqual({ baseId: 'usas', replaceEdits: true });
  });

  it('shows the server message when a save is refused', async () => {
    mockApi({ current: ruleSet() }, (c) =>
      c.url.endsWith('/api/rule-set/fields') ? { status: 400, body: { error: 'The rulebook link must be a web address starting with http:// or https://' } } : undefined,
    );
    render(<LeagueRulesBook canEdit />);
    fireEvent.change(await screen.findByLabelText("Link to your league's own rulebook"), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rules' }));
    expect(await screen.findByText(/must be a web address/)).toBeInTheDocument();
  });
});
