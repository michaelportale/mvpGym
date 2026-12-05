import { MAX_ITEM_SETS, type PyramidSet, type RoutineItem } from './routine.ts'
import { REGISTER, type Register, ruleValue } from './science.ts'

/** Our four starting shapes, as rep targets (null = max). Loads and rests start empty. */
export const PYRAMID_PRESETS = [
  { id: 'ascending', reps: [12, 10, 8, 6] },
  { id: 'descending', reps: [6, 8, 10, 12] },
  { id: 'ascendingBackOff', reps: [12, 10, 8, null] },
  { id: 'flatThenMax', reps: [10, 10, 10, null] },
] as const satisfies readonly { id: string; reps: readonly (number | null)[] }[]

export type PyramidPresetId = (typeof PYRAMID_PRESETS)[number]['id']

const unprogressed = { kind: 'none' } as const

function withPyramid(item: RoutineItem, pyramid: PyramidSet[]): RoutineItem {
  return { ...item, targetSets: pyramid.length, progression: unprogressed, pyramid }
}

/** Turns pyramid sets on from the flat item: its set count (held to 1–10) at its lowest reps. */
export function pyramidOn(item: RoutineItem): RoutineItem {
  const count = Math.min(MAX_ITEM_SETS, Math.max(1, item.targetSets))
  const pyramid = Array.from({ length: count }, () => ({
    reps: item.reps.min,
    load: null,
    restSeconds: null,
  }))
  return withPyramid(item, pyramid)
}

/** Back to flat sets: the set count and the first numeric target (10 when every set is max). */
export function pyramidOff(item: RoutineItem, register: Register = REGISTER): RoutineItem {
  const pyramid = item.pyramid
  if (!pyramid) return item
  const first =
    pyramid.find((set) => set.reps !== null)?.reps ??
    ruleValue('item-defaults', 'pyramidFallbackReps', register)
  return {
    ...item,
    targetSets: pyramid.length,
    reps: { min: first, max: Math.max(first, item.reps.max) },
    pyramid: null,
  }
}

export function pyramidFromPreset(item: RoutineItem, id: PyramidPresetId): RoutineItem {
  const preset = PYRAMID_PRESETS.find((candidate) => candidate.id === id)
  if (preset === undefined) throw new RangeError(`unknown pyramid preset ${id}`)
  return withPyramid(
    item,
    preset.reps.map((reps) => ({ reps, load: null, restSeconds: null })),
  )
}

/** "12 · 10 · 8 · max" for a pyramid, else "4 × 8–12" (or "4 × 5" for a single target). */
export function pyramidLabel(item: RoutineItem): string {
  if (item.pyramid) {
    return item.pyramid.map((set) => (set.reps === null ? 'max' : String(set.reps))).join(' · ')
  }
  const { min, max } = item.reps
  return `${item.targetSets} × ${min === max ? min : `${min}–${max}`}`
}

/** The pyramid set at `index`; a set past the list copies the last one. Null for a flat item. */
export function pyramidTargetAt(item: RoutineItem, index: number): PyramidSet | null {
  const pyramid = item.pyramid
  if (!pyramid || pyramid.length === 0) return null
  return pyramid[Math.min(Math.max(0, index), pyramid.length - 1)] ?? null
}
