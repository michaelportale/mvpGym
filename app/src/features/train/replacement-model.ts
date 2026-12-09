// C2 explained replacements: the ranked list (core rankReplacements) in plain words. Reasons are
// structured codes in core; the wording lives here. Excluded stations are for this sheet only.
import {
  CATALOGUE,
  type MovementRole,
  type RankedReplacement,
  type ReplacementReason,
  type RowReader,
  rankReplacements,
} from '@gym-next/core'
import { ownExercises, words } from '../plan/custom-exercise-model.ts'
import { stationName, stationsHere, stationsOf } from '../plan/stations-model.ts'
import { lookupOf, workoutsOf } from './session-model.ts'

export interface ReplacementRow {
  exerciseId: string
  name: string
  tier: RankedReplacement['tier']
  /** Tier 3: a different movement, never offered as like-for-like. */
  warning: boolean
  /** One plain sentence per reason, in order. */
  reasons: string[]
  /** "At Hammer incline press #2" when it is reached through a station; else null. */
  station: string | null
  stationId: string | null
}

const role = (r: MovementRole) => words(r).toLowerCase()

function sentence(reason: ReplacementReason, related: boolean): string | null {
  switch (reason.code) {
    case 'same_role':
      return `Same movement (${role(reason.role)}).`
    case 'related_role':
      return `Related movement: ${role(reason.to)}, not a like-for-like swap for ${role(reason.from)}.`
    case 'different_movement':
      return related
        ? null
        : `Different movement: ${role(reason.to)} is not a like-for-like swap for ${role(reason.from)}.`
    case 'role_unknown':
      return 'Movement not classified.'
    case 'same_primary':
      return `Same main muscle (${reason.muscles.map((m) => words(m).toLowerCase()).join(', ')}).`
    case 'used':
      return `Used in ${reason.sessions} ${reason.sessions === 1 ? 'session' : 'sessions'}.`
  }
}

/** The plain sentences for one ranked replacement, in core's order. */
export function reasonLines(ranked: Pick<RankedReplacement, 'reasons'>): string[] {
  const related = ranked.reasons.some((r) => r.code === 'related_role')
  return ranked.reasons.flatMap((reason) => {
    const line = sentence(reason, related)
    return line === null ? [] : [line]
  })
}

/** Candidates sharing a main muscle with the source, best first; empty if it is unknown. */
export function replacementRows(
  view: RowReader,
  sourceExerciseId: string,
  excludedStationIds: readonly string[],
): ReplacementRow[] {
  const lookup = lookupOf(view)
  const source = lookup(sourceExerciseId)
  if (source === undefined) return []
  const own = ownExercises(view)
  const ownIds = new Set(own.map((e) => e.id))
  const candidates = [...own, ...CATALOGUE.filter((e) => !ownIds.has(e.id))]
  // Step 3b: a station at another gym is not here, so it counts as taken: a machine found only
  // there is not offered, and free-weight work that also lists it stays without a station.
  const here = new Set(stationsHere(view).map((station) => station.id))
  const stations = stationsOf(view)
  const ranked = rankReplacements(source, candidates, {
    workouts: workoutsOf(view),
    stations,
    excludedStationIds: [
      ...excludedStationIds,
      ...stations.filter((station) => !here.has(station.id)).map((station) => station.id),
    ],
  })
  return ranked.map((r) => {
    const station = stationName(view, r.viaStationId)
    return {
      exerciseId: r.exerciseId,
      name: lookup(r.exerciseId)?.name ?? 'Unknown exercise',
      tier: r.tier,
      warning: r.tier === 3,
      reasons: reasonLines(r),
      station: station === null ? null : `At ${station}`,
      stationId: r.viaStationId,
    }
  })
}

/** Stations you can tick to exclude for this workout (not saved). */
export function excludableStations(view: RowReader): { id: string; name: string }[] {
  return stationsHere(view).map((s) => ({ id: s.id, name: s.name }))
}

/** Toggles a station in the excluded list. */
export function toggleExcluded(excluded: readonly string[], id: string): string[] {
  return excluded.includes(id) ? excluded.filter((x) => x !== id) : [...excluded, id]
}
