import { describe, expect, it } from 'vitest'
import { onDb, withSettings } from '../train/train-fixtures.ts'
import { accountFrom, displayNameError, goalWeightOf, saveGoalWeight } from './account.ts'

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

  it('goal weight is saved in the settings unit, cleared when blank, refused when impossible', () => {
    const { engine } = withSettings(onDb(), {})
    const id = engine.view().list('settings')[0]?.id as string
    expect(goalWeightOf(engine.view().list('settings'), 'kg')).toBe('')
    expect(saveGoalWeight(engine, id, ' 78 ', 'kg')).toEqual({ status: 'saved' })
    expect(engine.view().list('settings')[0]?.goalWeight).toEqual({ value: 78, unit: 'kg' })
    expect(goalWeightOf(engine.view().list('settings'), 'lb')).toBe('172')
    for (const typed of ['0', 'abc', '1200'])
      expect(saveGoalWeight(engine, id, typed, 'lb')).toEqual({
        status: 'refused',
        reason: 'Enter a goal weight up to 1000 lb, or leave it blank for none.',
      })
    expect(saveGoalWeight(engine, id, '', 'kg')).toEqual({ status: 'saved' })
    expect(engine.view().list('settings')[0]?.goalWeight).toBeNull()
  })
})
