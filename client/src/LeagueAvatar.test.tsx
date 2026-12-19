import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import LeagueAvatar, { avatarColor, avatarLetter } from './LeagueAvatar';

describe('avatarLetter', () => {
  it('uses the first letter, capitalized', () => {
    expect(avatarLetter("Oakdale Men's Softball")).toBe('O');
    expect(avatarLetter('  monday night')).toBe('M');
    expect(avatarLetter('7th Street League')).toBe('7');
    expect(avatarLetter('Émile Co-ed')).toBe('É');
  });

  it('never returns an empty circle', () => {
    expect(avatarLetter('')).toBe('?');
    expect(avatarLetter('!!!')).toBe('?');
  });
});

describe('avatarColor', () => {
  it('is the same for the same name and ignores case', () => {
    expect(avatarColor('Oakdale')).toBe(avatarColor('oakdale'));
  });
});

describe('LeagueAvatar', () => {
  it('shows the letter when there is no logo', () => {
    const { container } = render(<LeagueAvatar name="Oakdale Men's Softball" logoUrl={null} />);
    expect(container.textContent).toBe('O');
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows the logo when there is one, and falls back to the letter if it will not load', () => {
    const { container } = render(<LeagueAvatar name="Oakdale" logoUrl="/api/leagues/oakdale/logo?v=1" />);
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('O');
  });
});
