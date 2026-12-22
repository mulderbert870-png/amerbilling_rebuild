import bcrypt from 'bcryptjs'

/** The current app checks the same bcrypt hashes, so a password works in both apps. */
const COST = 11
/** bcrypt ignores everything after 72 bytes, so longer passwords are refused rather than cut silently. */
export const MAX_PASSWORD_BYTES = 72
export const MIN_PASSWORD_LENGTH = 12

export const hashPassword = (password: string) => bcrypt.hash(password, COST)

/** Compared against when the email is unknown, so the reply takes as long as for a real account. */
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', COST)

export async function checkPassword(password: string, hash: string | null | undefined): Promise<boolean> {
  if (!hash) {
    await bcrypt.compare(password, DUMMY_HASH)
    return false
  }
  try {
    return await bcrypt.compare(password, hash)
  } catch {
    return false
  }
}

/**
 * Words that, with digits or symbols around them, make a guessable password: "Password2026!",
 * "Summer2025", "Matrix123!!". The letters are compared after dropping everything else.
 */
const COMMON_WORDS = new Set(
  `password passwrd passw pass word welcome letmein qwerty qwertyuiop qwertyuiopasdf asdf asdfgh asdfghjkl
  zxcvbn zxcvbnm qwe qaz qazwsx iloveyou admin administrator login user test tester guest default hello
  changeme secret monkey dragon sunshine princess football baseball soccer master superman batman trustno
  summer winter spring autumn fall january february march april june july august september october
  november december monday friday matrix amerbilling amer billing medical health healthbilling clinic
  doctor nurse patient abc abcd abcde abcdef abcdefg abcdefgh abcdefghijkl freedom whatever computer
  internet starwars pokemon blessed jesus love lovely family`.split(/\s+/),
)

/** Why the password is refused, or null if it meets the rules. The checks run on the server. */
export function passwordProblem(password: string, person: { email?: string | null; fullName?: string | null } = {}) {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) return 'Use at most 72 characters.'
  const lower = password.toLowerCase()
  if (new Set(lower).size < 5) return 'Use more different characters.'
  if (/^[0-9\W_]+$/.test(lower)) return 'Use letters, not only numbers and symbols.'
  const letters = lower.replace(/[^a-z]/g, '')
  if (COMMON_WORDS.has(letters)) return 'This password is too common. Choose a less predictable one.'
  const personal = [
    ...(person.email ?? '').toLowerCase().split('@')[0]!.split(/[^a-z0-9]+/),
    ...(person.fullName ?? '').toLowerCase().split(/\s+/),
  ].filter((part) => part.length >= 4)
  if (personal.some((part) => lower.includes(part))) return 'Do not use your name or email address in your password.'
  return null
}
