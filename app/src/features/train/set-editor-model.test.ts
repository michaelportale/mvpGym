import { describe, expect, it } from 'vitest'
import {
  editorActions,
  editorBlocker,
  editorEntry,
  editorReducer,
  initialEditor,
  loadLines,
  shownLoadText,
} from './set-editor-model.ts'

const set = {
  kind: 'working' as const,
  side: null,
  load: { value: 100, unit: 'kg' as const },
  reps: 5,
  rir: null,
  draft: null,
}

describe('set editor state (S9, S11)', () => {
  it('opening Why? from the keypad keeps typed values', () => {
    let state = initialEditor(set, 'kg')
    state = editorReducer(state, { type: 'openKeypad', field: 'load' })
    for (const key of ['1', '0', '2', '.', '5'] as const)
      state = editorReducer(state, { type: 'key', key })
    state = editorReducer(state, { type: 'reps', value: 4 })
    state = editorReducer(state, { type: 'rir', chip: 2 })
    const typed = editorEntry(state, set, 'kg')
    state = editorReducer(state, { type: 'why', id: 'effort-gate' })
    expect(state.why).toBe('effort-gate')
    state = editorReducer(state, { type: 'closeWhy' })
    expect(state.why).toBeNull()
    expect(shownLoadText(state)).toBe('102.5')
    expect(editorEntry(state, set, 'kg')).toEqual(typed)
    expect(typed).toEqual({ load: { value: 102.5, unit: 'kg' }, reps: 4, rir: 2 })
  })

  it('RIR untouched is left out; a chip writes it; the selected chip clears it to null', () => {
    let state = initialEditor({ ...set, rir: 3 }, 'kg')
    expect(state.rirChip).toBe(3)
    expect('rir' in editorEntry(state, set, 'kg')).toBe(false)
    state = editorReducer(state, { type: 'rir', chip: 3 })
    expect(state.rirChip).toBeNull()
    expect(editorEntry(state, set, 'kg')).toMatchObject({ rir: null })
    state = editorReducer(state, { type: 'rir', chip: '5+' })
    expect(editorEntry(state, set, 'kg')).toMatchObject({ rir: 5 })
    state = editorReducer(state, { type: 'rir', chip: 0 })
    expect(editorEntry(state, set, 'kg')).toMatchObject({ rir: 0 })
  })

  it('a stored 7 shows the 5+ chip, and the far-from-failure note shows from 4', () => {
    const state = initialEditor({ ...set, rir: 7 }, 'kg')
    expect(state.rirChip).toBe('5+')
    expect(state.farFromFailure).toBe(true)
    expect(editorReducer(state, { type: 'rir', chip: 3 }).farFromFailure).toBe(false)
  })

  it('no RIR row on a warm-up or on the first side of a pair', () => {
    expect(initialEditor({ ...set, kind: 'warmup' }, 'kg').rirShown).toBe(false)
    expect(initialEditor({ ...set, side: 'left' }, 'kg').rirShown).toBe(false)
    expect(initialEditor({ ...set, side: 'right' }, 'kg').rirShown).toBe(true)
  })
})

describe('keypad and steppers (S16)', () => {
  const type = (field: 'load' | 'reps', keys: string[], from = initialEditor(set, 'kg')) => {
    let state = editorReducer(from, { type: 'openKeypad', field })
    for (const key of keys)
      state = editorReducer(state, { type: 'key', key: key as '0' | '.' | 'backspace' })
    return state
  }

  it('typing replaces first', () => {
    expect(type('load', ['8']).load).toBe(8)
    expect(type('reps', ['1', '2']).reps).toBe(12)
  })

  it('one decimal only', () => {
    expect(shownLoadText(type('load', ['6', '2', '.', '5', '.']))).toBe('62.5')
  })

  it('reps stay whole', () => {
    expect(type('reps', ['8', '.', '5']).reps).toBe(85)
  })

  it('6 character limit', () => {
    expect(shownLoadText(type('load', ['1', '2', '3', '.', '4', '5', '6']))).toBe('123.45')
  })

  it('backspace to empty leaves no load, and Complete waits for it', () => {
    const state = type('load', ['backspace'])
    expect(state.load).toBeNull()
    expect(editorBlocker(state, 'external')).toBe('load')
  })

  it('Complete is blocked until load then reps', () => {
    const empty = initialEditor({ ...set, load: null, reps: null }, 'kg')
    expect(editorBlocker(empty, 'external')).toBe('load')
    expect(editorBlocker(empty, 'bodyweight')).toBe('reps')
    const loaded = type('load', ['6', '0'], empty)
    expect(editorBlocker(loaded, 'external')).toBe('reps')
    expect(editorBlocker(type('reps', ['5'], loaded), 'external')).toBeNull()
  })

  it('chips step by one and two load steps without floating-point noise, then typing replaces', () => {
    let state = editorReducer(initialEditor({ ...set, load: { value: 0.1, unit: 'kg' } }, 'kg'), {
      type: 'openKeypad',
      field: 'load',
    })
    state = editorReducer(state, { type: 'chip', step: 0.2, steps: 1 })
    expect(state.load).toBe(0.3)
    state = editorReducer(state, { type: 'chip', step: 2.5, steps: -2 })
    expect(state.load).toBe(0)
    expect(editorReducer(state, { type: 'key', key: '7' }).load).toBe(7)
  })
})

describe('set editor actions', () => {
  it('in a session: a done set saves or is marked not done; an open one logs or keeps a draft', () => {
    expect(editorActions(true, 'session')).toEqual(['save', 'markNotDone'])
    expect(editorActions(false, 'session')).toEqual(['complete', 'keepDraft'])
  })

  it('in a finished workout only Save is offered, so a set never moves to today', () => {
    // Mark not done then Done would stamp completedAt now (coverage, load prefill, friend card),
    // and a draft has no session to live in.
    expect(editorActions(true, 'history')).toEqual(['save'])
    expect(editorActions(false, 'history')).toEqual(['save'])
  })
})

describe('voice fill (step 9)', () => {
  it('sets the weight and reps, closes the keypad and leaves RIR alone unless it was said', () => {
    let state = editorReducer(initialEditor(set, 'kg'), { type: 'openKeypad', field: 'load' })
    state = editorReducer(state, { type: 'fill', load: 82.5, reps: 6 })
    expect(state).toMatchObject({ load: 82.5, reps: 6, keypad: null, rirTouched: false })
    expect('rir' in editorEntry(state, set, 'kg')).toBe(false)
    state = editorReducer(state, { type: 'fill', load: 82.5, reps: 6, rir: 2 })
    expect(editorEntry(state, set, 'kg')).toMatchObject({ reps: 6, rir: 2 })
  })

  it('never writes RIR on a set that records none', () => {
    const warmup = initialEditor({ ...set, kind: 'warmup' }, 'kg')
    const state = editorReducer(warmup, { type: 'fill', load: 40, reps: 5, rir: 2 })
    expect(state).toMatchObject({ load: 40, reps: 5, rirTouched: false })
  })
})

describe('the lines under the weight (S15, S20)', () => {
  const hint = 'Last on Bench Press: 80 kg'
  const at = (over: Partial<Parameters<typeof loadLines>[0]>) =>
    loadLines({ typing: true, empty: true, takesPlates: true, plateLine: null, hint, ...over })

  it('the same lines are held from the first digit to the last, so the keypad never moves', () => {
    const before = at({})
    const after = at({ empty: false, plateLine: 'Bar only' })
    expect(before).toEqual({ plates: '', hint })
    expect(after).toEqual({ plates: 'Bar only', hint })
    expect(at({ empty: false })).toEqual(before)
    expect(at({ takesPlates: false })).toEqual(at({ takesPlates: false, empty: false }))
  })

  it('without the keypad only the lines that say something show', () => {
    expect(at({ typing: false })).toEqual({ plates: null, hint })
    expect(at({ typing: false, empty: false, plateLine: 'Bar only' })).toEqual({
      plates: 'Bar only',
      hint: null,
    })
  })
})
