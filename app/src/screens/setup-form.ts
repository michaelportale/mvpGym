// The "I have a setup code" form on the sign-in screen: what is wrong with it, in plain words,
// before anything is sent. The server checks all of it again.

/** The server's minimum (auth.ts MIN_PASSWORD_CODE_POINTS), counted in code points as it counts. */
const MIN_PASSWORD_CHARACTERS = 15

/** Shown under the new password field before any error. */
export const PASSWORD_RULE = `At least ${MIN_PASSWORD_CHARACTERS} characters.`

export interface SetupForm {
  login: string
  code: string
  password: string
  repeat: string
}

/**
 * The first problem with the form, top to bottom, or null when it can be sent. A short password
 * is reported before a mismatch: both fields are typed again either way.
 */
export function setupProblem({ login, code, password, repeat }: SetupForm): string | null {
  if (login.trim() === '') return 'Enter your login.'
  if (code.trim() === '') return 'Enter your setup code.'
  if (password === '') return 'Choose a password.'
  if ([...password].length < MIN_PASSWORD_CHARACTERS)
    return `Use at least ${MIN_PASSWORD_CHARACTERS} characters for the password.`
  if (repeat === '') return 'Type the password again.'
  return password === repeat ? null : 'The two passwords do not match.'
}

/**
 * What a refused setup means, in plain words. The server never says whether the code or the
 * login was wrong, so neither does `bad_code`. `other_account` comes after the server accepted
 * the code: the password is set and the code is spent, and only this phone refused the session.
 * An unreachable server uses the sign-in form's own sentence.
 */
export const SETUP_ERRORS = {
  bad_code: 'That code is not valid for this login. Check both, or ask for a new code.',
  bad_password: `That password was not accepted. Use at least ${MIN_PASSWORD_CHARACTERS} characters.`,
  too_many: 'Too many tries. Wait a minute and try again.',
  other_account:
    'Your password is set, but this phone holds another account’s training. Sign in on it as that account.',
} as const
