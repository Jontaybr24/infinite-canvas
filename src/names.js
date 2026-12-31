// Which account names are allowed. Sign-in only ever compares names that passed `plainName`, so an
// emoji, a look-alike letter, an empty name or a list can never match a real account.

const PLAIN = /^[A-Za-z0-9_-]{3,32}$/;
const RESERVED = new Set([
  'master', 'admin', 'administrator', 'mod', 'mods', 'moderator', 'moderators', 'owner', 'staff', 'system', 'root', 'support',
]);
// Control characters, zero-width characters and characters that flip the reading direction
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;

// Lower-case ASCII name, or null for anything that is not a plain name.
export const plainName = (raw) => (typeof raw === 'string' && PLAIN.test(raw) ? raw.toLowerCase() : null);

export const isReservedName = (name) => RESERVED.has(String(name).toLowerCase().replace(/[_-]/g, ''));

// A display name may hold any letters or emoji, but no hidden characters and nothing that reads as staff.
export function displayNameProblem(name) {
  if (name.length < 1 || name.length > 32) return 'Display name must be 1-32 characters.';
  if (INVISIBLE.test(name.replace(/\u200d|\ufe0f/g, '')) || !name.isWellFormed()) return 'Display name has characters that cannot be shown.';
  const reads = name.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');
  return isReservedName(reads) ? 'That display name is reserved.' : null;
}
