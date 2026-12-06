import type { Side } from './workout.ts'
// Per-side (unilateral) sets: a set is a left row and a right row whose parentId points at the left.

export interface SidedSet {
  id: string
  side: Side | null
  parentId: string | null
  completedAt: string | null
}

export interface SidePair<T extends SidedSet> {
  left: T
  right: T
}

export type PairStatus = 'undone' | 'half' | 'done'

/** Pairs every per-side row in left-row order. Rows with no side are skipped. */
export function sidePairs<T extends SidedSet>(sets: readonly T[]): SidePair<T>[] {
  const rights = new Map<string, T>()
  for (const set of sets) {
    if (set.side !== 'right') continue
    if (set.parentId === null || rights.has(set.parentId)) {
      throw new RangeError(`right row ${set.id} needs a unique left parentId`)
    }
    rights.set(set.parentId, set)
  }
  const pairs: SidePair<T>[] = []
  for (const set of sets) {
    if (set.side !== 'left') continue
    const right = rights.get(set.id)
    if (right === undefined) throw new RangeError(`left row ${set.id} has no right row`)
    rights.delete(set.id)
    pairs.push({ left: set, right })
  }
  for (const orphan of rights.values()) {
    throw new RangeError(`right row ${orphan.id} points at a missing left row`)
  }
  return pairs
}

export function pairStatus(pair: SidePair<SidedSet>): PairStatus {
  const doneCount = Number(pair.left.completedAt !== null) + Number(pair.right.completedAt !== null)
  return doneCount === 0 ? 'undone' : doneCount === 1 ? 'half' : 'done'
}

/** The side to complete next: left first by default, then whichever is still undone. */
export function nextSide(pair: SidePair<SidedSet>): Side | null {
  if (pair.left.completedAt === null) return 'left'
  return pair.right.completedAt === null ? 'right' : null
}
