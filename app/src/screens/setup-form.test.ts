import { describe, expect, it } from 'vitest'
import { compactCode, PASSWORD_RULE, SETUP_ERRORS, setupProblem } from './setup-form.ts'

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
    expect(setupProblem(empty)).toBe('Enter your username.')
    expect(setupProblem({ ...empty, login: 'bob' })).toBe('Enter your setup code.')
    expect(setupProblem({ ...good, password: '', repeat: '' })).toBe('Choose a password.')
    expect(setupProblem({ ...good, repeat: '' })).toBe('Type the password again.')
    // A login or code of only spaces is empty; a password of spaces is a password.
    expect(setupProblem({ ...good, login: '   ' })).toBe('Enter your username.')
    expect(setupProblem({ ...good, code: ' \t' })).toBe('Enter your setup code.')
    const spaces = ' '.repeat(15)
    expect(setupProblem({ ...good, password: spaces, repeat: spaces })).toBeNull()
  })

  it('a setup code has 10 characters however it is typed, and is sent without spaces or dashes', () => {
    const help = 'A setup code has 10 characters, like ABCDE-12345.'
    for (const typed of ['ABCDE-12345', 'abcde12345', ' abc de - 123 45 ', 'ABCDE - 12345']) {
      expect(setupProblem({ ...good, code: typed }), typed).toBeNull()
      expect(compactCode(typed), typed).toMatch(/^[A-Za-z0-9]{10}$/)
    }
    for (const typed of [
      'ABCDE-1234',
      'ABCDE-123456',
      'ABCDE-1234!',
      `code: ABCDE-12345 ${'x'.repeat(40)}`,
    ])
      expect(setupProblem({ ...good, code: typed }), typed).toBe(help)
    // The server takes at most 32 characters; a code padded with spaces is still sent as 10.
    expect(compactCode(`A B C D E ${' '.repeat(40)}- 1 2 3 4 5`)).toBe('ABCDE12345')
  })

  it('a login longer than the server takes is caught before it is sent', () => {
    expect(setupProblem({ ...good, login: 'b'.repeat(64) })).toBeNull()
    expect(setupProblem({ ...good, login: ` ${'b'.repeat(64)} ` })).toBeNull()
    expect(setupProblem({ ...good, login: 'b'.repeat(65) })).toBe(
      'That username is too long. Check it.',
    )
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

  it('a password over the 1,024 bytes the server stores is too long, counted in UTF-8 as it counts', () => {
    const tooLong = 'That password is too long. Use a shorter one.'
    const check = (password: string) => setupProblem({ ...good, password, repeat: password })
    expect(check('a'.repeat(1024))).toBeNull()
    expect(check('a'.repeat(1025))).toBe(tooLong)
    // Two bytes each, three bytes each, four bytes each: fewer characters reach the limit.
    expect(check('é'.repeat(512))).toBeNull()
    expect(check('é'.repeat(513))).toBe(tooLong)
    expect(check('€'.repeat(341))).toBeNull()
    expect(check('€'.repeat(342))).toBe(tooLong)
    expect(check('💪'.repeat(256))).toBeNull()
    expect(check('💪'.repeat(257))).toBe(tooLong)
    // Said before the repeat is looked at: typing it again would not help.
    expect(setupProblem({ ...good, password: 'a'.repeat(1025), repeat: '' })).toBe(tooLong)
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
      // Also what a second try gets when the first one worked but its answer was lost.
      bad_code:
        'That code is not valid for this username. Check both, or ask for a new code. If you already created your password, go back and sign in with it.',
      bad_password: 'That password was not accepted. Use at least 15 characters.',
      too_many: 'Too many tries. Wait a minute and try again.',
      busy: 'The server is busy. Wait a moment and try again.',
      // The server has already set the password and spent the code by the time the phone refuses.
      other_account:
        'Your password is set, but this phone holds another account’s training. Sign in on it as that account.',
      // Likewise set and spent, and nothing kept on the phone: signing in is the way on.
      not_saved:
        'Your password is set, but this phone could not save the sign-in. Go back and sign in with it.',
    })
  })

  it('states the rule shown under the password field', () => {
    expect(PASSWORD_RULE).toBe('At least 15 characters.')
  })
})
