// Explained replacements: candidates that share a main muscle with the source, ranked by how
// closely their movement matches, with structured reasons. The app owns the wording.

import type { Equipment, Exercise, MovementRole, Muscle } from './exercise.ts'
import { roleOf as curatedRoleOf, type StationLike, stationsFor } from './roles.ts'

/**
 * Movements that are related but not like-for-like, written by hand. Symmetric: each pair is
 * listed both ways.
 */
export const RELATED_ROLES: Readonly<Partial<Record<MovementRole, readonly MovementRole[]>>> = {
  horizontal_push: ['chest_fly', 'vertical_push'],
  chest_fly: ['horizontal_push'],
  vertical_push: ['horizontal_push', 'lateral_raise'],
  lateral_raise: ['vertical_push'],
  horizontal_pull: ['vertical_pull', 'rear_delt'],
  vertical_pull: ['horizontal_pull'],
  rear_delt: ['horizontal_pull'],
  squat: ['lunge', 'knee_extension'],
  lunge: ['squat'],
  knee_extension: ['squat'],
  hinge: ['knee_flexion'],
  knee_flexion: ['hinge'],
  core_anti_extension: ['core_flexion'],
  core_flexion: ['core_anti_extension'],
}

export type ReplacementReason =
  | { code: 'same_role'; role: MovementRole }
  | { code: 'related_role'; from: MovementRole; to: MovementRole }
  | { code: 'different_movement'; from: MovementRole; to: MovementRole }
  | { code: 'role_unknown' }
  | { code: 'same_primary'; muscles: Muscle[] }
  | { code: 'used'; sessions: number }

/** 1 same role, 2 related role, 3 different role, 4 role not classified. */
export type ReplacementTier = 1 | 2 | 3 | 4

export interface RankedReplacement {
  exerciseId: string
  tier: ReplacementTier
  reasons: ReplacementReason[]
  /** Distinct finished sessions with a completed working set of this exercise. */
  uses: number
  /** An open station that supports it, when it is station-bound. */
  viaStationId: string | null
}

type Candidate = Pick<Exercise, 'id' | 'name' | 'equipment' | 'primary' | 'source' | 'role'>

/** Equipment you can use without a specific station. */
const FREE: ReadonlySet<Equipment> = new Set([
  'barbell',
  'dumbbell',
  'kettlebell',
  'bodyweight',
  'band',
  'ez_bar',
])

function usesByExercise(
  workouts: readonly {
    id: string
    endedAt: string | null
    sets: readonly { exerciseId: string; kind: string; completedAt: string | null }[]
  }[],
): Map<string, number> {
  const sessions = new Map<string, Set<string>>()
  for (const workout of workouts) {
    if (workout.endedAt === null) continue
    for (const set of workout.sets) {
      if (set.kind !== 'working' || set.completedAt === null) continue
      let seen = sessions.get(set.exerciseId)
      if (!seen) {
        seen = new Set()
        sessions.set(set.exerciseId, seen)
      }
      seen.add(workout.id)
    }
  }
  return new Map([...sessions].map(([id, seen]) => [id, seen.size]))
}

/**
 * Ranks candidates sharing a main muscle with `source`: tier, then prior use, then name, then id.
 * Excluded stations apply to this ranking only. A station-bound exercise whose every station is
 * excluded drops out unless it is free-weight equipment.
 */
export function rankReplacements(
  source: Candidate,
  candidates: readonly Candidate[],
  opts: {
    workouts: Parameters<typeof usesByExercise>[0]
    stations: readonly StationLike[]
    excludedStationIds: readonly string[]
    roleOf?: (exercise: Candidate) => MovementRole | null
  },
): RankedReplacement[] {
  const roleOf = opts.roleOf ?? curatedRoleOf
  const from = roleOf(source)
  const sourcePrimary = new Set(source.primary)
  const uses = usesByExercise(opts.workouts)
  const excluded = new Set(opts.excludedStationIds)
  const ranked: (RankedReplacement & { name: string })[] = []
  for (const candidate of candidates) {
    if (candidate.id === source.id) continue
    const shared = [...new Set(candidate.primary)].filter((muscle) => sourcePrimary.has(muscle))
    if (shared.length === 0) continue

    let viaStationId: string | null = null
    const supporting = stationsFor(candidate.id, opts.stations)
    if (supporting.length > 0) {
      const open = supporting
        .filter((station) => !excluded.has(station.id))
        .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
      if (open[0] !== undefined) viaStationId = open[0].id
      else if (!FREE.has(candidate.equipment)) continue
    }

    const to = roleOf(candidate)
    let tier: ReplacementTier
    const reasons: ReplacementReason[] = []
    if (from === null || to === null) {
      tier = 4
      reasons.push({ code: 'role_unknown' })
    } else if (from === to) {
      tier = 1
      reasons.push({ code: 'same_role', role: from })
    } else if (RELATED_ROLES[from]?.includes(to)) {
      tier = 2
      reasons.push({ code: 'related_role', from, to }, { code: 'different_movement', from, to })
    } else {
      tier = 3
      reasons.push({ code: 'different_movement', from, to })
    }
    reasons.push({ code: 'same_primary', muscles: shared })
    const count = uses.get(candidate.id) ?? 0
    if (count > 0) reasons.push({ code: 'used', sessions: count })
    ranked.push({
      exerciseId: candidate.id,
      tier,
      reasons,
      uses: count,
      viaStationId,
      name: candidate.name,
    })
  }
  ranked.sort(
    (a, b) =>
      a.tier - b.tier ||
      b.uses - a.uses ||
      a.name.localeCompare(b.name) ||
      (a.exerciseId < b.exerciseId ? -1 : a.exerciseId > b.exerciseId ? 1 : 0),
  )
  return ranked.map(({ name: _name, ...rest }) => rest)
}
