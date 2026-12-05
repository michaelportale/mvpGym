import { describe, expect, it } from 'vitest'
import { accountFrom, displayNameError } from './account.ts'

describe('account', () => {
  it('reads display name and unit from the synced settings row', () => {
    expect(accountFrom([])).toBeNull()
    expect(
      accountFrom([{ id: 'u1', displayName: 'Lifter', unit: 'lb', weekStart: 'monday' }]),
    ).toEqual({ id: 'u1', displayName: 'Lifter', unit: 'lb' })
  })

  it('a row without a display name reads as empty, not "undefined"', () => {
    expect(accountFrom([{ id: 'u1', unit: 'kg' }])?.displayName).toBe('')
  })

  it('refuses a blank display name before it reaches the mutation', () => {
    expect(displayNameError('  ')).toBe('Enter a display name.')
    expect(displayNameError('Lifter')).toBeNull()
  })
})
