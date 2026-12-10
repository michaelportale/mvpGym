import { describe, expect, it } from 'vitest'
import { PASSWORD_RULE, SETUP_ERRORS, setupProblem } from './setup-form.ts'

const good = {
  login: 'bob',
  code: 'ABCDE-12345',
  password: 'fifteen chars!!',
  repeat: 'fifteen chars!!',
}

describe('setup form', () => {
  it('a complete form with a long enough, repeated password has no problem', () => {
    expect([...good.password]).toHaveLength(15)
    expect(setupProblem(good)).toBeNull()
  })

  it('names the first empty field, top to bottom', () => {
    const empty = { login: '', code: '', password: '', repeat: '' }
    expect(setupProblem(empty)).toBe('Enter your login.')
    expect(setupProblem({ ...empty, login: 'bob' })).toBe('Enter your setup code.')
    expect(setupProblem({ ...good, password: '', repeat: '' })).toBe('Choose a password.')
    expect(setupProblem({ ...good, repeat: '' })).toBe('Type the password again.')
    // A login or code of only spaces is empty; a password of spaces is a password.
    expect(setupProblem({ ...good, login: '   ' })).toBe('Enter your login.')
    expect(setupProblem({ ...good, code: ' \t' })).toBe('Enter your setup code.')
    const spaces = ' '.repeat(15)
    expect(setupProblem({ ...good, password: spaces, repeat: spaces })).toBeNull()
  })

  it('needs at least 15 characters, counted as the server counts them', () => {
    const short = 'fourteen chars'
    expect([...short]).toHaveLength(14)
    expect(setupProblem({ ...good, password: short, repeat: short })).toBe(
      'Use at least 15 characters for the password.',
    )
    // One emoji is one character, though it takes two UTF-16 units.
    const fourteen = '💪'.repeat(14)
    expect(fourteen.length).toBe(28)
    expect(setupProblem({ ...good, password: fourteen, repeat: fourteen })).toBe(
      'Use at least 15 characters for the password.',
    )
    const fifteen = '💪'.repeat(15)
    expect(setupProblem({ ...good, password: fifteen, repeat: fifteen })).toBeNull()
  })

  it('the two passwords must match exactly', () => {
    expect(setupProblem({ ...good, repeat: 'fifteen chars!?' })).toBe(
      'The two passwords do not match.',
    )
    expect(setupProblem({ ...good, repeat: `${good.password} ` })).toBe(
      'The two passwords do not match.',
    )
  })

  it('reports a short password before a mismatch: both fields are retyped either way', () => {
    expect(setupProblem({ ...good, password: 'short', repeat: 'different' })).toBe(
      'Use at least 15 characters for the password.',
    )
  })

  it('says what each refusal from the server means, without saying which part was wrong', () => {
    expect(SETUP_ERRORS).toEqual({
      bad_code: 'That code is not valid for this login. Check both, or ask for a new code.',
      bad_password: 'That password was not accepted. Use at least 15 characters.',
      too_many: 'Too many tries. Wait a minute and try again.',
      // The server has already set the password and spent the code by the time the phone refuses.
      other_account:
        'Your password is set, but this phone holds another account’s training. Sign in on it as that account.',
    })
  })

  it('states the rule shown under the password field', () => {
    expect(PASSWORD_RULE).toBe('At least 15 characters.')
  })
})
