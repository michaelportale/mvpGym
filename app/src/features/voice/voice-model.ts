// Voice logging on the phone (step 9b, 9c; Part A 8 [F 11]). The parser is core's (`voice.ts`).
// Voice never writes: what was heard fills the set editor, the editor is the confirm card, and
// Done is the only write. Fixes are taps on the editor's own fields. Only how each utterance
// ended is counted, for the kill criterion; the words themselves are never kept.
import {
  type Exercise,
  type Load,
  type LoadBasis,
  parseVoice,
  resolveVoice,
  VOICE_MAX_MANY_FIXES,
  VOICE_MIN_EXACT,
  VOICE_MIN_UTTERANCES,
  type VoiceContext,
  type VoiceFlag,
  type VoiceOutcome,
  type VoiceTally,
  voiceTally,
} from '@gym-next/core'
import type { SpeechStart } from '../../native/speech.ts'
import { displayLoad } from '../train/format.ts'

interface VoiceSet {
  id: string
  load: { value: number; unit: 'kg' | 'lb' } | null
  reps: number | null
  basis: LoadBasis | null
  done: boolean
  draft: { load: { value: number; unit: 'kg' | 'lb' } | null; reps: number | null } | null
}

/** What the parser needs to know about the open set: its numbers and the last set before it. */
export function voiceContext(
  set: VoiceSet,
  group: { sets: readonly VoiceSet[]; exercise: Pick<Exercise, 'loadKind'> | null },
  unit: 'kg' | 'lb',
): VoiceContext {
  const at = group.sets.findIndex((other) => other.id === set.id)
  const last = group.sets
    .slice(0, at === -1 ? group.sets.length : at)
    .filter((other) => other.done)
    .at(-1)
  const planned = set.draft ?? set
  // Loads as the editor shows them, so "plus 5" adds to the number on screen.
  return {
    unit,
    prescribed: { load: displayLoad(planned.load, unit), reps: planned.reps },
    last: last === undefined ? null : { load: displayLoad(last.load, unit), reps: last.reps },
    loadKind: group.exercise?.loadKind ?? 'external',
    // A stack or a setting number has no "each"; only a total or a per-side load does.
    loadMeans:
      set.basis === 'total'
        ? 'total'
        : set.basis === 'each' || set.basis === 'perSide'
          ? 'each'
          : null,
  }
}

export type VoiceFill =
  | {
      status: 'filled'
      /** The weight in the account's unit, as the editor holds it; null for none. */
      load: number | null
      /** The weight as it was said, when that was in the other unit: what Done saves. */
      said?: Load
      reps: number | null
      /** Set only when effort was said. */
      rir?: number
      /** What needs a look before Done. */
      notes: string[]
    }
  | { status: 'rejected'; message: string }

const REJECTED = {
  empty: 'Nothing was heard. Tap the microphone and say the set.',
  'bare-number': 'That was a number on its own. Say the weight and the reps, like “185 for 8”.',
  'no-match': 'That did not sound like a set. Try “185 for 8”, “same again” or “plus 5”.',
  'out-of-range': 'Those numbers are out of range for a set.',
  'no-last-set': 'There is no earlier set of this exercise to repeat.',
  'no-base-load': 'There is no weight to add to yet. Say the weight and the reps.',
  'below-zero': 'That would take the weight to zero or less.',
} as const

const NOTES: Readonly<Record<VoiceFlag, string>> = {
  'each-on-total':
    'You said “each”, and this exercise is logged as the total. The number is entered as you said it: check it.',
  'bodyweight-mismatch':
    'What you said does not fit how this exercise is loaded. Check the weight.',
  'reps-assumed': 'Reps were not said, so they come from the set.',
  'load-assumed': 'The weight was not said, so it comes from the set.',
}

const round2 = (value: number) => Math.round(value * 100) / 100

/** What was heard, as values for the set editor, or why it was not used. */
export function voiceFill(heard: string, ctx: VoiceContext, unit: 'kg' | 'lb'): VoiceFill {
  const parsed = parseVoice(heard)
  if (!parsed.ok) return { status: 'rejected', message: REJECTED[parsed.reason] }
  const resolved = resolveVoice(parsed.parse, ctx)
  if (!resolved.ok) return { status: 'rejected', message: REJECTED[resolved.reason] }
  const { load, reps, rir } = resolved.entry
  const converted = load !== null && load.unit !== unit
  // Only a unit that was spoken is kept: a load that comes from the set was not said.
  const spoke = parsed.parse.kind === 'set' ? parsed.parse.load : null
  const other = converted && spoke !== null && spoke !== 'bodyweight' && spoke.unit !== null
  const saidIn = load?.unit === 'kg' ? 'kilograms' : 'pounds'
  return {
    status: 'filled',
    // The editor holds every weight in the account's unit. One said in the other unit is shown
    // converted, like any stored load in that unit, and saved as said (`saidLoad`).
    load: load === null ? null : converted ? shownIn(load, unit) : round2(load.value),
    ...(other ? { said: load } : {}),
    reps,
    ...(rir === undefined ? {} : { rir }),
    notes: [
      ...(other ? [`Said in ${saidIn}: shown in your unit, saved in ${saidIn}.`] : []),
      ...resolved.flags.map((flag) => NOTES[flag]),
    ],
  }
}

const shownIn = (load: Load, unit: 'kg' | 'lb'): number | null =>
  displayLoad(load, unit)?.value ?? null

/**
 * The load Done saves for a weight said in the other unit: the weight as said, for as long as
 * the editor still shows it. Null once the number was changed by hand, or when nothing was said
 * in the other unit: the editor's own number is saved then, in the account's unit.
 */
export function saidLoad(
  said: Load | undefined,
  shown: number | null,
  unit: 'kg' | 'lb',
): Load | null {
  return said !== undefined && shown !== null && shownIn(said, unit) === shown ? said : null
}

export interface FilledValues {
  load: number | null
  reps: number | null
  rir?: number
}

/**
 * A fill as this editor can take it: a weight locked to the other side of a pair stays, and
 * effort is dropped where the set records none. Each change is said in a note.
 */
export function fitFill(
  fill: Extract<VoiceFill, { status: 'filled' }>,
  editor: { load: number | null; lockedLoad: boolean; rirShown: boolean },
): { values: FilledValues; notes: string[]; said?: Load } {
  const locked = editor.lockedLoad && fill.load !== editor.load
  const noEffort = fill.rir !== undefined && !editor.rirShown
  return {
    values: {
      load: editor.lockedLoad ? editor.load : fill.load,
      reps: fill.reps,
      ...(fill.rir === undefined || noEffort ? {} : { rir: fill.rir }),
    },
    ...(fill.said === undefined || editor.lockedLoad ? {} : { said: fill.said }),
    notes: [
      ...fill.notes,
      ...(locked ? ['The weight is fixed by the other side, so it was left as it is.'] : []),
      ...(noEffort ? ['Effort is not recorded on this set, so it was left out.'] : []),
    ],
  }
}

/**
 * How one utterance ended: the fields changed by hand since the fill, plus one when it was
 * said again instead (`respoken`). RIR counts only when it was said, because an unsaid RIR was
 * never the parser's to get right.
 */
export function fixOutcome(
  filled: FilledValues,
  now: { load: number | null; reps: number | null; rir: number | null },
  respoken = false,
): VoiceOutcome {
  const fixes =
    (filled.load === now.load ? 0 : 1) +
    (filled.reps === now.reps ? 0 : 1) +
    (filled.rir === undefined || filled.rir === now.rir ? 0 : 1) +
    (respoken ? 1 : 0)
  return fixes === 0 ? 'exact' : fixes === 1 ? 'one-fix' : 'many-fixes'
}

type ShownValues = { load: number | null; reps: number | null; rir: number | null }

/**
 * Counts how each fill ended, once each. A fill is open until it is saved (Done), said again, or
 * dropped: the editor closed, the set skipped, kept as a draft or left, without Done. A dropped
 * fill is `rejected`; leaving it out would make voice look better than it is.
 */
export function fillTracker(onOutcome: (outcome: VoiceOutcome) => void) {
  let open: FilledValues | null = null
  const close = (outcome: VoiceOutcome) => {
    open = null
    onOutcome(outcome)
  }
  return {
    /** A new fill. `shown` is the editor before it: a fill still open was fixed by saying it again. */
    filled(values: FilledValues, shown: ShownValues) {
      if (open !== null) close(fixOutcome(open, shown, true))
      open = values
    },
    /** Done: the set is logged with what the editor shows now. */
    saved(shown: ShownValues) {
      if (open !== null) close(fixOutcome(open, shown))
    },
    /** The editor went away. */
    dropped() {
      if (open !== null) close('rejected')
    },
  }
}

export const STARTED: Readonly<Record<Exclude<SpeechStart, 'started'>, string>> = {
  unsupported:
    'This phone cannot recognise speech on the device, so voice is off. Nothing is sent to a server.',
  denied: 'Voice needs the microphone. Allow it in Settings, or type the set.',
  failed: 'Voice did not start. Type the set.',
}

/** The recogniser stopped on its own fault (unavailable, interrupted) before hearing anything. */
export const BROKE = 'Voice stopped before it heard anything. Try again, or type the set.'

const percent = (rate: number | null) => (rate === null ? '—' : `${Math.round(rate * 100)}%`)

/** The field test in words: the two rates and where the kill criterion stands. */
export function voiceLogLines(counts: Readonly<Record<VoiceOutcome, number>>): string[] {
  const tally: VoiceTally = voiceTally(counts)
  const verdict =
    tally.verdict === 'collecting'
      ? `The test needs ${VOICE_MIN_UTTERANCES} uses before it means anything.`
      : tally.verdict === 'keep'
        ? 'Voice passes the test so far.'
        : 'Voice fails the test: drop it.'
  return [
    `${tally.total} ${tally.total === 1 ? 'use' : 'uses'} · ${percent(tally.exactRate)} saved as heard · ${percent(tally.manyFixRate)} needed more than one fix`,
    verdict,
    `The bar: at least ${Math.round(VOICE_MIN_EXACT * 100)}% saved as heard and at most ${Math.round(VOICE_MAX_MANY_FIXES * 100)}% needing more than one fix.`,
  ]
}
