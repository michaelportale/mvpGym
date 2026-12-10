import { describe, expect, it } from 'vitest'
import {
  fillTracker,
  fitFill,
  fixOutcome,
  saidLoad,
  voiceContext,
  voiceFill,
  voiceLogLines,
} from './voice-model.ts'

const lb = (value: number) => ({ value, unit: 'lb' as const })
const row = (id: string, load: number | null, reps: number | null, done: boolean, extra = {}) => ({
  id,
  load: load === null ? null : lb(load),
  reps,
  basis: 'total' as const,
  done,
  draft: null,
  ...extra,
})
const bench = { loadKind: 'external' as const }

describe('voice on the phone (step 9b)', () => {
  const open = row('c', 185, 8, false)
  const sets = [row('a', 185, 8, true), row('b', 185, 7, true), open]
  const ctx = voiceContext(open, { sets, exercise: bench }, 'lb')

  it('reads the open set, the last done set before it and how the load counts', () => {
    expect(ctx).toEqual({
      unit: 'lb',
      prescribed: { load: lb(185), reps: 8 },
      last: { load: lb(185), reps: 7 },
      loadKind: 'external',
      loadMeans: 'total',
    })
    // The first set has nothing before it; a draft is what the set currently reads.
    const first = { ...row('a', 185, 8, false), draft: { load: lb(190), reps: 6 } }
    expect(voiceContext(first, { sets: [first], exercise: null }, 'lb')).toMatchObject({
      prescribed: { load: lb(190), reps: 6 },
      last: null,
    })
    const dumbbell = row('d', 70, 10, false, { basis: 'each' as const })
    expect(voiceContext(dumbbell, { sets: [dumbbell], exercise: bench }, 'lb').loadMeans).toBe(
      'each',
    )
    const stack = row('e', 12, 10, false, { basis: 'stack' as const })
    expect(voiceContext(stack, { sets: [stack], exercise: bench }, 'lb').loadMeans).toBeNull()
  })

  it('fills the editor from what was heard and writes nothing itself', () => {
    expect(voiceFill('one ninety for six', ctx, 'lb')).toEqual({
      status: 'filled',
      load: 190,
      reps: 6,
      notes: [],
    })
    expect(voiceFill('190 for 6 two in reserve', ctx, 'lb')).toMatchObject({ rir: 2 })
    expect(voiceFill('same again', ctx, 'lb')).toMatchObject({ load: 185, reps: 7 })
    expect(voiceFill('plus 5', ctx, 'lb')).toMatchObject({
      load: 190,
      reps: 7,
      notes: ['Reps were not said, so they come from the set.'],
    })
  })

  it('shows a weight said in the other unit in the account unit, and keeps what was said', () => {
    const fill = voiceFill('80 kilos for 5', ctx, 'lb')
    expect(fill).toEqual({
      status: 'filled',
      load: 176.4,
      said: { value: 80, unit: 'kg' },
      reps: 5,
      notes: ['Said in kilograms: shown in your unit, saved in kilograms.'],
    })
    if (fill.status !== 'filled') throw new Error('not filled')
    const open = { load: 185, lockedLoad: false, rirShown: true }
    expect(fitFill(fill, open).said).toEqual({ value: 80, unit: 'kg' })
    // A weight fixed by the other side is not the said one.
    expect(fitFill(fill, { ...open, lockedLoad: true }).said).toBeUndefined()
    // Said in the account's own unit: nothing to keep.
    expect(voiceFill('185 pounds for 5', ctx, 'lb')).not.toHaveProperty('said')
    // A load that only comes from the set was not said in any unit, whatever unit it is in.
    const kilos = { ...ctx, last: { load: { value: 100, unit: 'kg' as const }, reps: 5 } }
    for (const phrase of ['same again', 'plus 5']) {
      const from = voiceFill(phrase, kilos, 'lb')
      expect(from).not.toHaveProperty('said')
      expect(from).toMatchObject({
        status: 'filled',
        notes: expect.not.arrayContaining([
          'Said in kilograms: shown in your unit, saved in kilograms.',
        ]),
      })
    }
    expect(voiceFill('same again', kilos, 'lb')).toMatchObject({ load: 220.5 })
  })

  it('saves the weight as said while the number on screen is still that weight', () => {
    const said = { value: 80, unit: 'kg' as const }
    expect(saidLoad(said, 176.4, 'lb')).toEqual(said)
    // Changed by hand afterwards: the number typed is what counts, in the account unit.
    expect(saidLoad(said, 180, 'lb')).toBeNull()
    expect(saidLoad(said, null, 'lb')).toBeNull()
    expect(saidLoad(undefined, 176.4, 'lb')).toBeNull()
  })

  it('keeps "each" as said on a total-load exercise and asks for a look', () => {
    const fill = voiceFill('70 each for 10', ctx, 'lb')
    expect(fill).toMatchObject({ status: 'filled', load: 70, reps: 10 })
    expect(fill.status === 'filled' && fill.notes[0]).toMatch(/logged as the total/)
  })

  it('reads loads in the unit on screen, so a step adds to the shown number', () => {
    const kilos = { ...row('k', null, 5, true), load: { value: 100, unit: 'kg' as const } }
    const open = { ...row('o', null, 5, false), load: { value: 100, unit: 'kg' as const } }
    const context = voiceContext(open, { sets: [kilos, open], exercise: bench }, 'lb')
    expect(context.last?.load).toEqual({ value: 220.5, unit: 'lb' })
    expect(voiceFill('plus 5', context, 'lb')).toMatchObject({ load: 225.5, reps: 5 })
  })

  it('fits a fill to the editor: a locked weight stays and unrecorded effort is dropped', () => {
    const fill = voiceFill('190 for 6 two in reserve', ctx, 'lb')
    if (fill.status !== 'filled') throw new Error('expected a fill')
    expect(fitFill(fill, { load: 185, lockedLoad: false, rirShown: true })).toEqual({
      values: { load: 190, reps: 6, rir: 2 },
      notes: [],
    })
    expect(fitFill(fill, { load: 185, lockedLoad: true, rirShown: false })).toEqual({
      values: { load: 185, reps: 6 },
      notes: [
        'The weight is fixed by the other side, so it was left as it is.',
        'Effort is not recorded on this set, so it was left out.',
      ],
    })
  })

  it('rejects what it cannot read, with what to say instead', () => {
    expect(voiceFill('185', ctx, 'lb')).toMatchObject({
      status: 'rejected',
      message: expect.stringContaining('185 for 8'),
    })
    expect(voiceFill('what is next', ctx, 'lb').status).toBe('rejected')
    expect(voiceFill('same again', { ...ctx, last: null }, 'lb')).toEqual({
      status: 'rejected',
      message: 'There is no earlier set of this exercise to repeat.',
    })
  })
})

describe('voice kill-criterion log (step 9c)', () => {
  it('scores a saved set by the fields fixed by hand after the fill', () => {
    const filled = { load: 185, reps: 8 }
    expect(fixOutcome(filled, { load: 185, reps: 8, rir: null })).toBe('exact')
    // RIR picked by hand after a fill that carried none is not a fix.
    expect(fixOutcome(filled, { load: 185, reps: 8, rir: 2 })).toBe('exact')
    expect(fixOutcome(filled, { load: 185, reps: 7, rir: null })).toBe('one-fix')
    expect(fixOutcome(filled, { load: 190, reps: 7, rir: null })).toBe('many-fixes')
    expect(fixOutcome({ ...filled, rir: 2 }, { load: 185, reps: 8, rir: 1 })).toBe('one-fix')
    // Saying it again is itself a fix.
    expect(fixOutcome(filled, { load: 185, reps: 8, rir: null }, true)).toBe('one-fix')
    expect(fixOutcome(filled, { load: 185, reps: 7, rir: null }, true)).toBe('many-fixes')
  })

  it('counts every fill once: saved, said again, or dropped without saving', () => {
    const outcomes: string[] = []
    const tracker = fillTracker((outcome) => outcomes.push(outcome))
    const shown = { load: 185, reps: 8, rir: null }
    // Nothing was heard: closing the editor counts nothing.
    tracker.dropped()
    expect(outcomes).toEqual([])
    // Heard, then the editor is closed, skipped or left without Done: thrown away.
    tracker.filled({ load: 185, reps: 8 }, shown)
    tracker.dropped()
    expect(outcomes).toEqual(['rejected'])
    // Heard and saved as heard; the editor closing afterwards adds nothing.
    tracker.filled({ load: 185, reps: 8 }, shown)
    tracker.saved(shown)
    tracker.dropped()
    expect(outcomes).toEqual(['rejected', 'exact'])
    // Said again closes the first fill as a fix; the second is then scored on its own.
    tracker.filled({ load: 185, reps: 8 }, shown)
    tracker.filled({ load: 190, reps: 8 }, shown)
    tracker.saved({ load: 190, reps: 7, rir: null })
    expect(outcomes).toEqual(['rejected', 'exact', 'one-fix', 'one-fix'])
  })

  it('words the test, and says nothing is decided before 100 uses', () => {
    const none = { exact: 0, 'one-fix': 0, 'many-fixes': 0, rejected: 0 }
    expect(voiceLogLines(none)[0]).toBe('0 uses · — saved as heard · — needed more than one fix')
    expect(voiceLogLines(none)[1]).toMatch(/needs 100 uses/)
    expect(voiceLogLines({ ...none, exact: 95, 'one-fix': 5 })).toEqual([
      '100 uses · 95% saved as heard · 0% needed more than one fix',
      'Voice passes the test so far.',
      'The bar: at least 90% saved as heard and at most 5% needing more than one fix.',
    ])
    expect(voiceLogLines({ ...none, exact: 80, rejected: 20 })[1]).toBe(
      'Voice fails the test: drop it.',
    )
  })
})
