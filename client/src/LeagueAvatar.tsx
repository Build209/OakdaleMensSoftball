import { useEffect, useState } from 'react';

/** Dark enough that white letters stay readable. */
const AVATAR_COLORS = ['#1d5c36', '#1d3557', '#7a2e2e', '#5b3a82', '#8a4b08', '#0f5f6b', '#3d4a1f', '#6b2d5c'];

/** The first letter or digit of the league name, capitalized ("Oakdale Men's Softball" gives "O"). */
export function avatarLetter(name: string): string {
  const m = /[\p{L}\p{N}]/u.exec(name.trim());
  return m ? m[0].toLocaleUpperCase() : '?';
}

/** The same league always gets the same color, so its letter is familiar at a glance. */
export function avatarColor(name: string): string {
  let hash = 0;
  for (const ch of name.trim().toLowerCase()) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

/** A league's logo, or its first letter on a colored circle when it has not uploaded one. */
export default function LeagueAvatar({
  name,
  logoUrl,
  size = 40,
}: {
  name: string;
  logoUrl?: string | null;
  size?: number;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [logoUrl]);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.5) };
  if (logoUrl && !broken) {
    return <img className="league-avatar" src={logoUrl} alt="" style={style} onError={() => setBroken(true)} />;
  }
  return (
    <span className="league-avatar league-avatar-letter" aria-hidden="true" style={{ ...style, background: avatarColor(name) }}>
      {avatarLetter(name)}
    </span>
  );
}
