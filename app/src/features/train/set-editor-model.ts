// The set editor's state (S9 RIR chips, S11 Why? from the editor, S16 keypad and steppers). Pure,
// so the rules are tested without rendering: typed values survive opening and closing Why?, RIR
// is written only when a chip was touched, and the chip row is hidden where RIR does not apply.
import {
  type CompleteBlocker,
  completeBlocker,
  farFromFailure,
  type KeypadKey,
  type KeypadState,
  keypadValue,
  type Load,
  type LoadKind,
  openKeypad,
  pressKey,
  type RirChip,
  type RuleId,
  rirChoice,
  type SetKind,
  stepLoad,
  stepReps,
  tapRirChip,
} from '@mvpgym/core'
import { displayLoad, editedLoad } from './format.ts'
import { rirApplies } from './session-model.ts'

export interface EditorSet {
  kind: SetKind
  side: 'left' | 'right' | null
  load: Load | null
  reps: number | null
  rir: number | null
  draft: { load: Load | null; reps: number | null; rir?: number | null } | null
  /** A logged set: its draft is a correction, where no RIR means it was cleared. */
  done?: boolean
  /** The routine item's target RIR: shown as a hint, never as the selected chip. */
  targetRir?: number | null
}

export interface EditorState {
  /** The weight in the settings unit; null when empty. */
  load: number | null
  reps: number | null
  /** S16: the open keypad and the field it types into; null when closed. */
  keypad: { field: 'load' | 'reps'; pad: KeypadState } | null
  /** The stored or picked RIR (a number), null when none. */
  rir: number | null
  /** True once a chip was tapped: only then is RIR written (S9 "untouched writes nothing"). */
  rirTouched: boolean
  rirChip: RirChip | null
  rirShown: boolean
  /** The routine's target RIR, for the "target 2" hint; null when none. */
  rirTarget: number | null
  /** S9 effort note: an informational "far from failure" line (never on warm-ups). */
  farFromFailure: boolean
  /** The register entry whose Why? is open over the editor, or null. */
  why: RuleId | null
}

export type EditorAction =
  | { type: 'load'; value: number | null }
  | { type: 'step'; step: number; direction: 1 | -1 }
  | { type: 'reps'; value: number | null }
  | { type: 'openKeypad'; field: 'load' | 'reps' }
  | { type: 'key'; key: KeypadKey }
  /** S16 chips: ±1 and ±2 load steps. */
  | { type: 'chip'; step: number; steps: number }
  | { type: 'closeKeypad' }
  | { type: 'stepReps'; direction: 1 | -1 }
  | { type: 'rir'; chip: RirChip }
  /** Step 9: values heard by voice. Nothing is written until Done; RIR only when it was said. */
  | { type: 'fill'; load: number | null; reps: number | null; rir?: number }
  | { type: 'why'; id: RuleId }
  | { type: 'closeWhy' }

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
    reps: start.reps,
    keypad: null,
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
  if (drafted != null || (set.draft !== null && set.done === true && set.rir !== null))
    return { ...withRir(base, set.kind, drafted ?? null), rirTouched: true }
  return withRir(base, set.kind, set.rir)
}

/** A field's value changed by a stepper or chip: an open keypad on it starts fresh again. */
function refreshPad(state: EditorState, field: 'load' | 'reps'): EditorState {
  if (state.keypad?.field !== field) return state
  return { ...state, keypad: { field, pad: openKeypad(state[field]) } }
}

/** The reducer needs the set's kind for the effort note; it is fixed for an editor's life. */
export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'load':
      return refreshPad({ ...state, load: action.value }, 'load')
    case 'step':
      return editorReducer(state, {
        type: 'load',
        value: stepLoad(state.load, action.step, action.direction),
      })
    case 'chip':
      return editorReducer(state, {
        type: 'load',
        value: stepLoad(state.load, action.step, action.steps),
      })
    case 'reps':
      return refreshPad({ ...state, reps: action.value }, 'reps')
    case 'stepReps':
      return editorReducer(state, { type: 'reps', value: stepReps(state.reps, action.direction) })
    case 'openKeypad':
      return { ...state, keypad: { field: action.field, pad: openKeypad(state[action.field]) } }
    case 'key': {
      if (state.keypad === null) return state
      const { field } = state.keypad
      const pad = pressKey(state.keypad.pad, action.key, field)
      return { ...state, [field]: keypadValue(pad), keypad: { field, pad } }
    }
    case 'closeKeypad':
      return { ...state, keypad: null }
    case 'rir':
      if (!state.rirShown) return state
      // Only working sets show the row, so the note's kind is 'working' here.
      return { ...withRir(state, 'working', tapRirChip(state.rir, action.chip)), rirTouched: true }
    case 'fill': {
      const filled = { ...state, load: action.load, reps: action.reps, keypad: null }
      if (action.rir === undefined || !state.rirShown) return filled
      return { ...withRir(filled, 'working', action.rir), rirTouched: true }
    }
    case 'why':
      return { ...state, why: action.id }
    case 'closeWhy':
      return { ...state, why: null }
  }
}

/** The weight as shown: the keypad's text while typing into it, else the value. */
export function shownLoadText(state: EditorState): string {
  if (state.keypad?.field === 'load') return state.keypad.pad.text
  return state.load === null ? '' : String(state.load)
}

/**
 * The plate line (S15) and the load hint (S20) around the weight. While a weight is typed both keep
 * their room, whatever is typed: a line that came or went would move the keypad under the finger.
 */
export function loadLines({
  typing,
  empty,
  takesPlates,
  plateLine,
  hint,
}: {
  /** The keypad is open on the weight. */
  typing: boolean
  empty: boolean
  /** Whether any weight here gets a plate line. */
  takesPlates: boolean
  plateLine: string | null
  hint: string | null
}): { plates: string | null; hint: string | null } {
  return {
    plates: plateLine ?? (typing && takesPlates ? '' : null),
    hint: typing || empty ? hint : null,
  }
}

/** S16, S20: what still blocks Done in the editor, load first (core completeBlocker). */
export function editorBlocker(state: EditorState, loadKind: LoadKind): CompleteBlocker | null {
  return completeBlocker(
    { load: state.load === null ? null : { value: state.load, unit: 'kg' }, reps: state.reps },
    { loadKind },
  )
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

export type EditorButton = 'save' | 'markNotDone' | 'complete' | 'keepDraft'

/**
 * The editor's main buttons (Delete set is always there). `history`: a set of a finished workout
 * (Progress) is only corrected or deleted. Mark not done then Done would date it today, and a
 * draft has no session to live in.
 */
export function editorActions(done: boolean, mode: 'session' | 'history'): EditorButton[] {
  if (mode === 'history') return ['save']
  return done ? ['save', 'markNotDone'] : ['complete', 'keepDraft']
}
