import { describe, expect, it } from 'vitest'
import { CATALOGUE } from './catalogue.ts'
import { type CustomDraft, checkCustomDraft, customUsage } from './custom-exercise.ts'
import type { Exercise } from './exercise.ts'

const MINE = '01900000-0000-7000-8000-000000000001'
const OTHER = '01900000-0000-7000-8000-000000000002'

function draft(overrides: Partial<CustomDraft> = {}): CustomDraft {
  return {
    name: 'Cable Hip Abduction',
    primary: ['abductors'],
    secondary: ['glutes'],
    ...overrides,
  }
}
const own: Exercise[] = [
  {
    id: MINE,
    name: 'My  Landmine Press',
    equipment: 'barbell',
    primary: ['shoulders'],
    secondary: [],
    mechanic: 'compound',
    loadKind: 'external',
    perSide: false,
    role: null,
    instructions: [],
    images: [],
    source: 'custom',
  },
]

describe('checkCustomDraft', () => {
  it('checkCustomDraft refuses blank, over 80 chars, no primary muscle', () => {
    const cases: [Partial<CustomDraft>, Record<string, string>][] = [
      [{ name: '   ' }, { name: 'blank' }],
      [{ name: 'x'.repeat(81) }, { name: 'too_long' }],
      [{ name: ` ${'x'.repeat(80)} ` }, {}],
      [{ primary: [] }, { primary: 'required' }],
      [
        { name: '', primary: [] },
        { name: 'blank', primary: 'required' },
      ],
    ]
    for (const [change, errors] of cases) {
      expect(checkCustomDraft(draft(change), CATALOGUE, own, null).errors).toEqual(errors)
    }
    expect(
      checkCustomDraft(draft({ name: '  Hip  Abduction ' }), CATALOGUE, own, null).draft.name,
    ).toBe('Hip  Abduction')
  })

  it('checkCustomDraft refuses a catalogue or own duplicate name case-insensitively', () => {
    expect(checkCustomDraft(draft({ name: 'barbell squat' }), CATALOGUE, own, null).errors).toEqual(
      {
        name: 'duplicate',
      },
    )
    expect(checkCustomDraft(draft({ name: 'BARBELLSQUAT' }), CATALOGUE, own, null).errors).toEqual({
      name: 'duplicate',
    })
    expect(
      checkCustomDraft(draft({ name: 'my landmine press' }), CATALOGUE, own, null).errors,
    ).toEqual({ name: 'duplicate' })
    expect(
      checkCustomDraft(draft({ name: 'my landmine press' }), CATALOGUE, own, OTHER).errors,
    ).toEqual({ name: 'duplicate' })
  })

  it('editing keeps its own name', () => {
    expect(
      checkCustomDraft(draft({ name: 'My Landmine Press' }), CATALOGUE, own, MINE).errors,
    ).toEqual({})
  })

  it('a muscle in both lists is dropped from secondary', () => {
    const result = checkCustomDraft(
      draft({ primary: ['chest', 'triceps'], secondary: ['triceps', 'shoulders', 'shoulders'] }),
      CATALOGUE,
      own,
      null,
    )
    expect(result.draft.primary).toEqual(['chest', 'triceps'])
    expect(result.draft.secondary).toEqual(['shoulders'])
  })
})

describe('customUsage', () => {
  it('counts live routines that use an exercise and names them once each', () => {
    const routines = [
      { name: 'Push', items: [{ exerciseId: MINE }, { exerciseId: MINE }] },
      { name: 'Pull', items: [{ exerciseId: 'Barbell_Squat' }] },
      { name: 'Legs', items: [{ exerciseId: MINE }] },
    ]
    expect(customUsage(MINE, routines)).toEqual({ count: 2, names: ['Push', 'Legs'] })
    expect(customUsage(OTHER, routines)).toEqual({ count: 0, names: [] })
    expect(customUsage(MINE, [])).toEqual({ count: 0, names: [] })
  })
})
