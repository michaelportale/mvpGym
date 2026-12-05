// The set editor's state (S9 RIR chips, S11 Why? from the editor). Pure, so the rules are tested
// without rendering: typed values survive opening and closing Why?, RIR is written only when a
// chip was touched, and the chip row is hidden where RIR does not apply.
import {
  farFromFailure,
  type Load,
  type RirChip,
  type RuleId,
  rirChoice,
  type SetKind,
  stepLoad,
  stepReps,
  tapRirChip,
} from '@gym-next/core'
import { displayLoad, editedLoad } from './format.ts'
import { rirApplies } from './session-model.ts'

export interface EditorSet {
  kind: SetKind
  side: 'left' | 'right' | null
  load: Load | null
  reps: number | null
  rir: number | null
  draft: { load: Load | null; reps: number | null; rir?: number | null } | null
  /** The routine item's target RIR: shown as a hint, never as the selected chip. */
  targetRir?: number | null
}

export interface EditorState {
  /** The weight in the settings unit; null when empty or the typed text is not a number. */
  load: number | null
  /** The weight field's text, kept as typed. */
  typed: string
  typedError: string | null
  reps: number | null
  /** The stored or picked RIR (a number), null when none. */
  rir: number | null
  /** True once a chip was tapped: only then is RIR written (S9 "untouched writes nothing"). */
  rirTouched: boolean
  rirChip: RirChip | null
  rirShown: boolean
  /** The routine's target RIR, for the "target 2" hint; null when none. */
  rirTarget: number | null
  /** S9 effort note: "This looks far from failure". */
  farFromFailure: boolean
  /** The register entry whose Why? is open over the editor, or null. */
  why: RuleId | null
}

export type EditorAction =
  | { type: 'load'; value: number | null }
  | { type: 'step'; step: number; direction: 1 | -1 }
  | { type: 'typed'; text: string }
  | { type: 'reps'; value: number | null }
  | { type: 'stepReps'; direction: 1 | -1 }
  | { type: 'rir'; chip: RirChip }
  | { type: 'why'; id: RuleId }
  | { type: 'closeWhy' }

const TYPED_ERROR = 'Enter a weight like 60 or 62.5.'

function withRir(state: EditorState, kind: SetKind, rir: number | null): EditorState {
  return {
    ...state,
    rir,
    rirChip: rirChoice(rir),
    farFromFailure: farFromFailure({ kind, rir }),
  }
}

export function initialEditor(set: EditorSet, unit: 'kg' | 'lb'): EditorState {
  const start = set.draft ?? set
  const load = displayLoad(start.load, unit)?.value ?? null
  const base: EditorState = {
    load,
    typed: load === null ? '' : String(load),
    typedError: null,
    reps: start.reps,
    rir: null,
    rirTouched: false,
    rirChip: null,
    rirShown: rirApplies(set),
    rirTarget: rirApplies(set) ? (set.targetRir ?? null) : null,
    farFromFailure: false,
    why: null,
  }
  if (!base.rirShown) return base
  // A RIR picked before (kept in the draft) is a touched value: Done writes it.
  const drafted = set.draft?.rir
  if (drafted != null) return { ...withRir(base, set.kind, drafted), rirTouched: true }
  return withRir(base, set.kind, set.rir)
}

function parseTyped(text: string): number | null {
  const value = Number(text.trim().replace(',', '.'))
  return text.trim() === '' || !Number.isFinite(value) || value < 0 ? null : value
}

/** The reducer needs the set's kind for the effort note; it is fixed for an editor's life. */
export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'load':
      return {
        ...state,
        load: action.value,
        typed: action.value === null ? '' : String(action.value),
        typedError: null,
      }
    case 'step':
      return editorReducer(state, {
        type: 'load',
        value: stepLoad(state.load, action.step, action.direction),
      })
    case 'typed': {
      const load = parseTyped(action.text)
      return {
        ...state,
        typed: action.text,
        load,
        typedError: action.text.trim() !== '' && load === null ? TYPED_ERROR : null,
      }
    }
    case 'reps':
      return { ...state, reps: action.value }
    case 'stepReps':
      return { ...state, reps: stepReps(state.reps, action.direction) }
    case 'rir':
      if (!state.rirShown) return state
      // Only working sets show the row, so the note's kind is 'working' here.
      return { ...withRir(state, 'working', tapRirChip(state.rir, action.chip)), rirTouched: true }
    case 'why':
      return { ...state, why: action.id }
    case 'closeWhy':
      return { ...state, why: null }
  }
}

/** What Done or Save writes: load and reps, and RIR only when a chip was touched. */
export function editorEntry(
  state: EditorState,
  set: Pick<EditorSet, 'load' | 'reps' | 'draft'>,
  unit: 'kg' | 'lb',
): { load: Load | null; reps: number | null; rir?: number | null } {
  const start = set.draft ?? set
  const entry = { load: editedLoad(start.load, state.load, unit), reps: state.reps }
  return state.rirTouched ? { ...entry, rir: state.rir } : entry
}
