// The "I have a setup code" form on the sign-in screen: what is wrong with it, in plain words,
// before anything is sent. The server checks all of it again.

/** The server's minimum (auth.ts MIN_PASSWORD_CODE_POINTS), counted in code points as it counts. */
const MIN_PASSWORD_CHARACTERS = 15

/** The longest password the server stores (secrets.ts MAX_PASSWORD_BYTES), in UTF-8 bytes. */
const MAX_PASSWORD_BYTES = 1024

/** The UTF-8 length of `text`, as the server measures a password. */
function utf8Bytes(text: string): number {
  let bytes = 0
  for (const character of text) {
    const point = character.codePointAt(0) ?? 0
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4
  }
  return bytes
}

/** The longest login the server reads (wire.ts loginBody), in the units it counts. */
export const MAX_LOGIN_LENGTH = 64

/** A setup code is ten letters and digits, shown in two groups of five. */
const CODE_SHAPE = /^[A-Za-z0-9]{10}$/

/** Shown under the new password field before any error. */
export const PASSWORD_RULE = `At least ${MIN_PASSWORD_CHARACTERS} characters.`

export interface SetupForm {
  login: string
  code: string
  password: string
  repeat: string
}

/**
 * The code as it is sent: without the spaces and dashes it was shown, pasted or typed with. The
 * server ignores them too, but only reads 32 characters, so they are dropped here.
 */
export function compactCode(code: string): string {
  return code.replace(/[\s-]/g, '')
}

/**
 * The first problem with the form, top to bottom, or null when it can be sent. A short password
 * is reported before a mismatch: both fields are typed again either way. A login or code the
 * server would not even read is caught here, where it can be named: the server's answer to one
 * is the same 400 it gives a password it will not take.
 */
export function setupProblem({ login, code, password, repeat }: SetupForm): string | null {
  if (login.trim() === '') return 'Enter your username.'
  if (login.trim().length > MAX_LOGIN_LENGTH) return 'That username is too long. Check it.'
  if (code.trim() === '') return 'Enter your setup code.'
  if (!CODE_SHAPE.test(compactCode(code)))
    return 'A setup code has 10 characters, like ABCDE-12345.'
  return passwordProblem(password, repeat)
}

/** The first problem with a new password typed twice, or null when the server would take it. */
export function passwordProblem(password: string, repeat: string): string | null {
  if (password === '') return 'Choose a password.'
  if ([...password].length < MIN_PASSWORD_CHARACTERS)
    return `Use at least ${MIN_PASSWORD_CHARACTERS} characters for the password.`
  if (utf8Bytes(password) > MAX_PASSWORD_BYTES)
    return 'That password is too long. Use a shorter one.'
  if (repeat === '') return 'Type the password again.'
  return password === repeat ? null : 'The two passwords do not match.'
}

/**
 * What a refused setup means, in plain words. The server never says whether the code or the
 * login was wrong, so neither does `bad_code`. It is also what a second try gets when the first
 * one worked and only its answer was lost: the password is set and the code is spent, so the
 * sentence says where to go then. `other_account` and `not_saved` come after the server
 * accepted the code: the password is set and the code is spent, and only this phone has no
 * session (it holds another account's data, or could not store the session).
 * An unreachable server uses the sign-in form's own sentence.
 */
export const SETUP_ERRORS = {
  bad_code:
    'That code is not valid for this username. Check both, or ask for a new code. If you already created your password, go back and sign in with it.',
  bad_password: `That password was not accepted. Use at least ${MIN_PASSWORD_CHARACTERS} characters.`,
  too_many: 'Too many tries. Wait a minute and try again.',
  busy: 'The server is busy. Wait a moment and try again.',
  other_account:
    'Your password is set, but this phone holds another account’s training. Sign in on it as that account.',
  not_saved:
    'Your password is set, but this phone could not save the sign-in. Go back and sign in with it.',
} as const
