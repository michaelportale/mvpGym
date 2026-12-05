import { describe, expect, it } from 'vitest'
import { editorEntry, editorReducer, initialEditor } from './set-editor-model.ts'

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
    state = editorReducer(state, { type: 'typed', text: '102.5' })
    state = editorReducer(state, { type: 'reps', value: 4 })
    state = editorReducer(state, { type: 'rir', chip: 2 })
    const typed = editorEntry(state, set, 'kg')
    state = editorReducer(state, { type: 'why', id: 'effort-gate' })
    expect(state.why).toBe('effort-gate')
    state = editorReducer(state, { type: 'closeWhy' })
    expect(state.why).toBeNull()
    expect(state.typed).toBe('102.5')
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

  it('a bad typed weight is an error and leaves the load empty', () => {
    const state = editorReducer(initialEditor(set, 'kg'), { type: 'typed', text: '6x' })
    expect(state.load).toBeNull()
    expect(state.typedError).toMatch(/Enter a weight/)
  })
})
