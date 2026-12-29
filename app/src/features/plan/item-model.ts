// The routine item sheet (plan-and-exercises §1 slots and rule picker, §2 pyramids, §7 station).
// A draft is edited by pure actions; saving writes one updateRoutineItem with only the changed
// fields, and nothing when nothing changed. The rules come from core (withRule, ruleChoices,
// tripleCeiling, pyramidOn/Off/FromPreset, recommendProgression).
import {
  assertValidRoutineItem,
  type Exercise,
  type Intensifier,
  type LoadMeans,
  MAX_ITEM_SETS,
  type ProgressionKind,
  type PyramidPresetId,
  pyramidFromPreset,
  pyramidOff,
  pyramidOn,
  type RoutineItem,
  type RoutineSlot,
  recommendNextTime,
  ruleChoices,
  ruleValue,
  type SyncEngine,
  tripleCeiling,
  type Unit,
  type Workout,
  withRule,
} from '@mvpgym/core'
import { displayLoad } from '../train/format.ts'

export interface ItemContext {
  exercise: Pick<Exercise, 'id' | 'primary' | 'loadKind'>
  unit: Unit
  /** History, for the rule picker (Triple needs a bodyweight lift logged with load). */
  workouts: readonly Workout[]
  /** The settings burst rest (D4) for a new rest-pause; absent or null uses the register's. */
  burstRestSeconds?: number | null
}

export interface ItemDraft {
  item: RoutineItem
  /** The step as typed; the item keeps the last valid step. */
  stepText: string
  /** The flat item before pyramid sets were switched on, so switching off gives it back. */
  flat: RoutineItem | null
  /** Each pyramid set's planned load as typed (one per set, '' when none); the field shows it. */
  loadTexts: string[]
}

export type ItemAction =
  | { type: 'sets'; delta: number }
  | { type: 'repsMin'; delta: number }
  | { type: 'repsMax'; delta: number }
  | { type: 'rir'; value: number | null }
  | { type: 'rest'; value: number | null }
  | { type: 'rule'; kind: ProgressionKind }
  | { type: 'step'; text: string }
  | { type: 'deload'; on: boolean }
  | { type: 'deloadMisses'; delta: number }
  | { type: 'deloadPercent'; delta: number }
  | { type: 'ceiling'; delta: number }
  | { type: 'pyramid'; on: boolean }
  | { type: 'preset'; id: PyramidPresetId }
  | { type: 'pyramidReps'; index: number; reps: number | null }
  | { type: 'pyramidRest'; index: number; restSeconds: number | null }
  /** The set's optional planned load as typed, in the user's unit; blank clears it. */
  | { type: 'pyramidLoad'; index: number; text: string }
  | { type: 'pyramidAdd' }
  | { type: 'pyramidRemove'; index: number }
  | { type: 'intensifier'; kind: 'none' | Intensifier['kind'] }
  | { type: 'dropCount'; delta: number }
  | { type: 'dropPercent'; delta: number }
  | { type: 'restPauseReps'; delta: number }
  | { type: 'station'; id: string | null }
  | { type: 'note'; text: string }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function stepTextOf(item: RoutineItem): string {
  return item.progression.kind === 'none' ? '' : String(item.progression.step.value)
}

/** The pyramid's planned loads as text, in `unit` when given (else each load's own unit). */
function loadTextsOf(item: RoutineItem, unit?: Unit): string[] {
  return (item.pyramid ?? []).map((set) => {
    if (set.load === null) return ''
    return String((unit === undefined ? set.load : displayLoad(set.load, unit))?.value ?? '')
  })
}

export function openDraft(item: RoutineItem, unit?: Unit): ItemDraft {
  return {
    item: normalized(item),
    stepText: stepTextOf(item),
    flat: null,
    loadTexts: loadTextsOf(item, unit),
  }
}

/** A typed planned load: null for blank, a number of 0 or more, or undefined when invalid. */
function parsedLoad(text: string): number | null | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const value = Number(trimmed)
  return Number.isFinite(value) && value >= 0 ? value : undefined
}

/** v2 fields absent on old rows read as null, so an untouched draft compares equal. */
function normalized(item: RoutineItem): RoutineItem {
  return {
    ...item,
    group: item.group ?? null,
    intensifier: item.intensifier ?? null,
    stationId: item.stationId ?? null,
    pyramid: item.pyramid ?? null,
  }
}

/** Keeps a Triple ceiling above the base sets (core tripleCeiling) after the sets change. */
function withCeiling(item: RoutineItem): RoutineItem {
  const rule = item.progression
  if (rule.kind !== 'triple') return item
  return {
    ...item,
    progression: { ...rule, maxSets: tripleCeiling(item.targetSets, rule.maxSets) },
  }
}

function onRule(
  item: RoutineItem,
  change: (
    rule: Exclude<RoutineItem['progression'], { kind: 'none' }>,
  ) => RoutineItem['progression'],
): RoutineItem {
  return item.progression.kind === 'none'
    ? item
    : { ...item, progression: change(item.progression) }
}

function onPyramid(
  item: RoutineItem,
  change: (pyramid: NonNullable<RoutineItem['pyramid']>) => NonNullable<RoutineItem['pyramid']>,
): RoutineItem {
  if (!item.pyramid) return item
  const pyramid = change(item.pyramid)
  return { ...item, pyramid, targetSets: pyramid.length }
}

function onIntensifier(
  item: RoutineItem,
  change: (value: Intensifier) => Intensifier,
): RoutineItem {
  return item.intensifier ? { ...item, intensifier: change(item.intensifier) } : item
}

function reduce(draft: ItemDraft, action: ItemAction, ctx: ItemContext): ItemDraft {
  const item = draft.item
  const set = (next: RoutineItem): ItemDraft => ({ ...draft, item: next })
  switch (action.type) {
    case 'sets':
      if (item.pyramid) return draft
      return set(
        withCeiling({
          ...item,
          targetSets: clamp(item.targetSets + action.delta, 1, MAX_ITEM_SETS),
        }),
      )
    case 'repsMin': {
      const min = Math.max(1, item.reps.min + action.delta)
      return set({ ...item, reps: { min, max: Math.max(min, item.reps.max) } })
    }
    case 'repsMax':
      return set({
        ...item,
        reps: { ...item.reps, max: Math.max(item.reps.min, item.reps.max + action.delta) },
      })
    case 'rir':
      return set({ ...item, targetRir: action.value === null ? null : Math.max(0, action.value) })
    case 'rest':
      return set({ ...item, restSeconds: action.value === null ? null : Math.max(0, action.value) })
    case 'rule': {
      const next = withRule(item, action.kind, ctx.exercise, ctx.unit)
      return { ...draft, item: next, stepText: stepTextOf(next) }
    }
    case 'step': {
      const value = Number(action.text.trim())
      const valid = action.text.trim() !== '' && Number.isFinite(value) && value > 0
      return {
        ...draft,
        stepText: action.text,
        item: valid ? onRule(item, (rule) => ({ ...rule, step: { ...rule.step, value } })) : item,
      }
    }
    case 'deload':
      return set(
        onRule(item, (rule) => ({
          ...rule,
          deload: action.on
            ? (rule.deload ??
              (rule.kind === 'greyskull'
                ? {
                    afterMisses: ruleValue('greyskull-progression', 'resetAfterMisses'),
                    factor: ruleValue('greyskull-progression', 'resetPercent') / 100,
                  }
                : {
                    afterMisses: ruleValue('deload-after-misses', 'reviewAfterMisses'),
                    factor: ruleValue('triple-progression', 'deloadPercent') / 100,
                  }))
            : null,
        })),
      )
    case 'deloadMisses':
      return set(
        onRule(item, (rule) =>
          rule.deload === null
            ? rule
            : {
                ...rule,
                deload: {
                  ...rule.deload,
                  afterMisses: clamp(rule.deload.afterMisses + action.delta, 1, 10),
                },
              },
        ),
      )
    case 'deloadPercent':
      return set(
        onRule(item, (rule) => {
          if (rule.deload === null) return rule
          const percent = clamp(Math.round(rule.deload.factor * 100) + action.delta, 50, 95)
          return { ...rule, deload: { ...rule.deload, factor: percent / 100 } }
        }),
      )
    case 'ceiling': {
      const rule = item.progression
      if (rule.kind !== 'triple' || rule.maxSets === null) return draft
      const maxSets = clamp(rule.maxSets + action.delta, item.targetSets + 1, MAX_ITEM_SETS)
      return set({ ...item, progression: { ...rule, maxSets } })
    }
    case 'pyramid':
      if (action.on) {
        if (item.pyramid) return draft
        return {
          ...draft,
          item: pyramidOn(item),
          flat: item,
          loadTexts: loadTextsOf(pyramidOn(item)),
        }
      }
      if (!item.pyramid) return draft
      // Switching straight back gives the flat item back as it was, rule included.
      if (draft.flat !== null && samePyramid(pyramidOn(draft.flat), item))
        return {
          ...draft,
          item: draft.flat,
          stepText: stepTextOf(draft.flat),
          flat: null,
          loadTexts: [],
        }
      return { ...draft, item: pyramidOff(item), stepText: '', flat: null, loadTexts: [] }
    case 'preset': {
      if (!item.pyramid) return draft
      // A preset starts every set without a planned load, so the typed weights go too.
      const next = pyramidFromPreset(item, action.id)
      return { ...draft, item: next, loadTexts: loadTextsOf(next) }
    }
    case 'pyramidReps':
      return set(
        onPyramid(item, (pyramid) =>
          pyramid.map((s, i) =>
            i === action.index
              ? { ...s, reps: action.reps === null ? null : Math.max(1, action.reps) }
              : s,
          ),
        ),
      )
    case 'pyramidRest':
      return set(
        onPyramid(item, (pyramid) =>
          pyramid.map((s, i) =>
            i === action.index ? { ...s, restSeconds: action.restSeconds } : s,
          ),
        ),
      )
    case 'pyramidLoad': {
      if (!item.pyramid) return draft
      const loadTexts = draft.loadTexts.map((t, i) => (i === action.index ? action.text : t))
      const value = parsedLoad(action.text)
      if (value === undefined) return { ...draft, loadTexts }
      const load = value === null ? null : { value, unit: ctx.unit }
      return {
        ...draft,
        loadTexts,
        item: onPyramid(item, (pyramid) =>
          pyramid.map((s, i) => (i === action.index ? { ...s, load } : s)),
        ),
      }
    }
    case 'pyramidAdd': {
      const pyramid = item.pyramid
      const last = pyramid?.[pyramid.length - 1]
      if (!pyramid || last === undefined || pyramid.length >= MAX_ITEM_SETS) return draft
      // The new set copies the last one, its typed weight included.
      return {
        ...draft,
        item: { ...item, pyramid: [...pyramid, { ...last }], targetSets: pyramid.length + 1 },
        loadTexts: [...draft.loadTexts, draft.loadTexts[pyramid.length - 1] ?? ''],
      }
    }
    case 'pyramidRemove': {
      const pyramid = item.pyramid
      if (!pyramid || pyramid.length <= 1) return draft
      return {
        ...draft,
        item: {
          ...item,
          pyramid: pyramid.filter((_, i) => i !== action.index),
          targetSets: pyramid.length - 1,
        },
        loadTexts: draft.loadTexts.filter((_, i) => i !== action.index),
      }
    }
    case 'intensifier':
      if (action.kind === 'none') return set({ ...item, intensifier: null })
      if (item.intensifier?.kind === action.kind) return draft
      return set({
        ...item,
        intensifier:
          action.kind === 'drop'
            ? { kind: 'drop', count: 1, percent: ruleValue('drop-defaults', 'dropPercent') }
            : {
                kind: 'restPause',
                totalReps: clamp(item.reps.max * 2, 2, 100),
                restSeconds: ctx.burstRestSeconds ?? ruleValue('rest-defaults', 'burstRestSeconds'),
              },
      })
    case 'dropCount':
      return set(
        onIntensifier(item, (v) =>
          v.kind === 'drop' ? { ...v, count: clamp(v.count + action.delta, 1, 5) } : v,
        ),
      )
    case 'dropPercent':
      return set(
        onIntensifier(item, (v) =>
          v.kind === 'drop' ? { ...v, percent: clamp(v.percent + action.delta, 5, 50) } : v,
        ),
      )
    case 'restPauseReps':
      return set(
        onIntensifier(item, (v) =>
          v.kind === 'restPause'
            ? { ...v, totalReps: clamp(v.totalReps + action.delta, 2, 100) }
            : v,
        ),
      )
    case 'station':
      return set({ ...item, stationId: action.id })
    case 'note': {
      const note = action.text.trim()
      return set({ ...item, note: note === '' ? null : note })
    }
  }
}

function samePyramid(a: RoutineItem, b: RoutineItem): boolean {
  return JSON.stringify(a.pyramid) === JSON.stringify(b.pyramid)
}

export function reduceItem(draft: ItemDraft, action: ItemAction, ctx: ItemContext): ItemDraft {
  return reduce(draft, action, ctx)
}

/** The rule picker's options; empty for a pyramid item (pyramids are never progressed). */
export function ruleOptions(draft: ItemDraft, ctx: ItemContext): ProgressionKind[] {
  if (draft.item.pyramid) return []
  return ruleChoices(ctx.exercise, draft.item.progression.kind, ctx.workouts)
}

export const PYRAMID_RULE_NOTE = 'Pyramid sets follow your last session, not a progression rule.'

export function itemErrors(draft: ItemDraft): { step?: string; load?: string; item?: string } {
  if (draft.item.pyramid && draft.loadTexts.some((text) => parsedLoad(text) === undefined))
    return { load: 'Enter a weight of 0 or more, or leave it empty.' }
  if (draft.item.progression.kind !== 'none') {
    const value = Number(draft.stepText.trim())
    if (draft.stepText.trim() === '' || !Number.isFinite(value) || value <= 0)
      return { step: 'Enter a step above 0.' }
  }
  try {
    assertValidRoutineItem(draft.item)
    return {}
  } catch (error) {
    return { item: error instanceof Error ? error.message : String(error) }
  }
}

export function canSave(draft: ItemDraft): boolean {
  return Object.keys(itemErrors(draft)).length === 0
}

const FIELDS = [
  'targetSets',
  'reps',
  'targetRir',
  'restSeconds',
  'progression',
  'note',
  'intensifier',
  'stationId',
  'pyramid',
] as const

/** The changed fields only; empty when the draft matches the stored item. */
export function itemPatch(original: RoutineItem, draft: ItemDraft): Partial<RoutineItem> {
  const before = normalized(original)
  const patch: Record<string, unknown> = {}
  for (const field of FIELDS)
    if (JSON.stringify(before[field]) !== JSON.stringify(draft.item[field]))
      patch[field] = draft.item[field]
  return patch as Partial<RoutineItem>
}

/**
 * Whether leaving now would lose something: a changed field, or text not (yet) a valid number,
 * which the item itself never holds. A row that was invalid when opened does not count.
 */
export function isEdited(original: RoutineItem, draft: ItemDraft, unit: Unit): boolean {
  return (
    Object.keys(itemPatch(original, draft)).length > 0 ||
    (!canSave(draft) && canSave(openDraft(original, unit)))
  )
}

export function saveItem(
  engine: SyncEngine,
  original: RoutineItem,
  draft: ItemDraft,
):
  | { status: 'saved' }
  | { status: 'unchanged' }
  | { status: 'invalid' }
  | { status: 'failed'; error: unknown } {
  if (!canSave(draft)) return { status: 'invalid' }
  const patch = itemPatch(original, draft)
  if (Object.keys(patch).length === 0) return { status: 'unchanged' }
  try {
    engine.mutate('updateRoutineItem', { id: original.id, patch })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

/**
 * The per-set targets the next session opens at, e.g. "8 · 8 · max" (a max set is as many as
 * possible). Pyramids show their own targets; other rules ask core's recommendation.
 */
export function itemTargets(
  item: RoutineItem,
  exercise: Exercise,
  workouts: readonly Workout[],
  context?: { slot: RoutineSlot; now: string; loadMeans: LoadMeans | undefined },
): { text: string; spoken: string } {
  let reps: (number | null)[]
  if (item.pyramid) reps = item.pyramid.map((s) => s.reps)
  else {
    try {
      reps = recommendNextTime(
        item,
        exercise,
        workouts,
        undefined,
        context?.loadMeans,
        context,
      ).setReps
    } catch {
      reps = Array.from({ length: item.targetSets }, () => item.reps.min)
    }
  }
  return {
    text: reps.map((r) => (r === null ? 'max' : String(r))).join(' · '),
    spoken: reps.map((r) => (r === null ? 'as many as possible' : String(r))).join(', '),
  }
}

export const RULE_NAMES: Readonly<Record<ProgressionKind, string>> = {
  none: 'None',
  linear: 'Linear',
  double: 'Double',
  triple: 'Triple',
  greyskull: 'Greyskull',
}
