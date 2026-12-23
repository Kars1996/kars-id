export type KarsUser = {
  id: string;
  name: string;
  username: string | null;
  email: string;
  emailVerified: boolean;
  picture: string | null;
  teams: string[];
};

function text(value: unknown) {
  return typeof value === 'string' && value ? value : null;
}

export function toKarsUser(claims: Record<string, unknown>): KarsUser {
  const id = text(claims.sub);
  if (!id) throw new Error('KARS ID sent a profile with no id.');
  const email = text(claims.email) ?? '';
  const username = text(claims.preferred_username);
  return {
    id,
    name: text(claims.name) ?? username ?? email,
    username,
    email,
    emailVerified: claims.email_verified === true,
    picture: text(claims.picture),
    teams: Array.isArray(claims.teams) ? claims.teams.filter((team) => typeof team === 'string') : []
  };
}
