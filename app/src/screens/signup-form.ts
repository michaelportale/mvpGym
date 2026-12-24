// The "Create account" form on the sign-in screen: what is wrong with it, in plain words, before
// anything is sent. The server checks all of it again.
import { displayNameSchema } from '@mvpgym/core'
import { MAX_LOGIN_LENGTH, passwordProblem, SETUP_ERRORS } from './setup-form.ts'

export interface SignupForm {
  displayName: string
  login: string
  password: string
  repeat: string
}

/** The logins the server accepts (auth.ts canonicalLogin), but for the length, named on its own. */
const LOGIN_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** The first problem with the form, top to bottom, or null when it can be sent. */
export function signupProblem({ displayName, login, password, repeat }: SignupForm): string | null {
  if (displayName.trim() === '') return 'Enter your name.'
  if (!displayNameSchema.safeParse(displayName).success) return 'That name is too long.'
  const name = login.trim()
  if (name === '') return 'Choose a username.'
  if (name.length > MAX_LOGIN_LENGTH) return 'That username is too long.'
  if (!LOGIN_SHAPE.test(name))
    return 'Use only letters, numbers, dots, dashes and underscores in the username, and start with a letter or number.'
  return passwordProblem(password, repeat)
}

/**
 * What a refused sign-up means, in plain words. `closed` and `login_taken` are also what a second
 * try gets when the first one worked and only its answer was lost, so both say to sign in then.
 * After `other_account` and `not_saved` the account exists and only this phone has no session.
 */
export const SIGNUP_ERRORS = {
  closed:
    'This server is not taking new accounts. If you already created yours, go back and sign in.',
  login_taken:
    'That username is taken. Choose another, or go back and sign in if you already created your account.',
  bad_details: 'Those details were not accepted. Check them and try again.',
  phone_in_use:
    'This phone already holds an account’s training. Go back and sign in as that account.',
  too_many: SETUP_ERRORS.too_many,
  busy: SETUP_ERRORS.busy,
  other_account:
    'Your account is created, but this phone holds another account’s training. Sign in on it as that account.',
  not_saved:
    'Your account is created, but this phone could not save the sign-in. Go back and sign in.',
} as const
