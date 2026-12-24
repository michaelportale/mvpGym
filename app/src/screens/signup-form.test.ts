import { describe, expect, it } from 'vitest'
import { signupProblem } from './signup-form.ts'

const good = {
  displayName: 'Bea Example',
  login: 'bea.example-1',
  password: 'fifteen chars!!',
  repeat: 'fifteen chars!!',
}

describe('sign-up form', () => {
  it('a complete form has no problem, and spaces around the username are forgiven', () => {
    expect(signupProblem(good)).toBeNull()
    expect(signupProblem({ ...good, login: ' bea ' })).toBeNull()
  })

  it('names the first problem, top to bottom', () => {
    const empty = { displayName: ' ', login: ' ', password: '', repeat: '' }
    expect(signupProblem(empty)).toBe('Enter your name.')
    expect(signupProblem({ ...empty, displayName: 'Bea' })).toBe('Choose a username.')
    expect(signupProblem({ ...good, password: '' })).toBe('Choose a password.')
    expect(signupProblem({ ...good, repeat: 'something else!' })).toBe(
      'The two passwords do not match.',
    )
    expect(signupProblem({ ...good, password: 'fourteen chars' })).toMatch(/at least 15/)
  })

  it('catches a name or username the server would refuse', () => {
    expect(signupProblem({ ...good, displayName: 'x'.repeat(257) })).toBe('That name is too long.')
    expect(signupProblem({ ...good, login: 'x'.repeat(65) })).toBe('That username is too long.')
    for (const login of ['bea example', 'bea@example.test', '.bea', 'béa'])
      expect(signupProblem({ ...good, login }), login).toMatch(/^Use only letters/)
  })
})
