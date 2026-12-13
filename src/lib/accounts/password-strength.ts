// How strong a new password is: a hint shown while it is typed (the browser) and the rule a new
// password must pass (the server). No dictionary download: length, variety, and the passwords
// people pick most often.

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 200;

/** The passwords tried first by anyone guessing (lower case, compared without spaces). */
const COMMON = new Set([
  '12345678', '123456789', '1234567890', '12345678910', '87654321', '11111111', '00000000', '88888888', '12341234', '11223344',
  'password', 'password1', 'password12', 'password123', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'qwertyui', 'qwerty123', 'qwertyuiop',
  'asdfghjk', 'asdfasdf', 'zxcvbnm1', '1q2w3e4r', '1qaz2wsx', 'abc12345', 'abcd1234', 'iloveyou', 'sunshine', 'princess',
  'football', 'baseball', 'basketball', 'superman', 'trustno1', 'whatever', 'letmein1', 'welcome1', 'welcome123', 'changeme',
  'hockey12', 'hockey123', 'hockey1234', 'hockeyhockey', 'goalie123', 'icehockey', 'stanleycup', 'canadiens', 'mapleleafs', 'leafsnation',
  'oilers97', 'canucks1', 'bruins77', 'penguins', 'blackhawks', 'redwings', 'flames123', 'senators', 'hockeyweb', 'hockeyweb1',
  'sportnex', 'sportnex1', 'sportnex12', 'sportnex123',
]);

export interface Strength {
  /** 0 (too weak) to 4 (strong) */
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  /** what would make it better */
  tip: string | null;
}

function variety(pw: string): number {
  let n = 0;
  if (/[a-z]/.test(pw)) n++;
  if (/[A-Z]/.test(pw)) n++;
  if (/\d/.test(pw)) n++;
  if (/[^a-zA-Z0-9]/.test(pw)) n++;
  return n;
}

/** A pattern that makes a password easy to guess: "aaaaaaaa", "abcdefgh", "12345678". */
function predictable(pw: string): boolean {
  const s = pw.toLowerCase();
  if (/^(.)\1+$/.test(s)) return true;
  if (/^(.{1,4})\1+$/.test(s)) return true;
  let runs = 0;
  for (let i = 1; i < s.length; i++) if (Math.abs(s.charCodeAt(i) - s.charCodeAt(i - 1)) === 1) runs++;
  return runs >= s.length - 2;
}

export function passwordStrength(pw: string, context: { email?: string | null; name?: string | null } = {}): Strength {
  const p = String(pw || '');
  if (!p) return { score: 0, label: '', tip: null };
  const plain = p.toLowerCase().replace(/\s+/g, '');
  const local = String(context.email || '').toLowerCase().split('@')[0];
  if (p.length < MIN_PASSWORD) return { score: 0, label: 'Too short', tip: `Use at least ${MIN_PASSWORD} characters.` };
  if (COMMON.has(plain) || predictable(p)) return { score: 0, label: 'Too easy to guess', tip: 'This is one of the first passwords anyone would try.' };
  if (local.length >= 3 && plain.includes(local)) return { score: 1, label: 'Weak', tip: "Don't build it from your email address." };
  const nameBits = String(context.name || '').toLowerCase().split(/\s+/).filter(w => w.length >= 3);
  if (nameBits.some(w => plain.includes(w))) return { score: 1, label: 'Weak', tip: "Don't build it from your name." };
  const v = variety(p);
  const len = p.length;
  let score: Strength['score'];
  if (len >= 16 || (len >= 12 && v >= 3)) score = 4;
  else if (len >= 12 || (len >= 10 && v >= 3)) score = 3;
  else if (v >= 3 || len >= 10) score = 2;
  else score = 1;
  const labels = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong'] as const;
  const tip = score >= 4 ? null : score === 3 ? 'A few more characters make it strong.' : 'Longer is better: try a short phrase of three or four words.';
  return { score, label: labels[score], tip };
}

/** What is wrong with a new password, or null. */
export function newPasswordProblem(pw: string, context: { email?: string | null; name?: string | null } = {}): string | null {
  const p = String(pw || '');
  if (p.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters for your password.`;
  if (p.length > MAX_PASSWORD) return 'That password is too long.';
  if (context.email && p.trim().toLowerCase() === context.email.trim().toLowerCase()) return "Your password can't be your email address.";
  const s = passwordStrength(p, context);
  if (s.score === 0) return `${s.label}: ${s.tip}`;
  return null;
}
