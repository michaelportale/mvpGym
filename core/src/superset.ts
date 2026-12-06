import type { SetKind } from './workout.ts'
// Supersets (S12): adjacent exercises sharing a group alternate set by set, in rounds.

export interface SupersetSet {
  id: string
  exerciseId: string
  kind: SetKind
  group?: string | null
  /** A drop, burst or right-side row follows its parent row. */
  parentId?: string | null
  completedAt: string | null
}

/**
 * The session in next-set order, cut into rounds. Sets are in position order. Adjacent sets that
 * share a group form one block whose members (exercises, in order of first appearance) take turns:
 * round k holds each member's k-th set, skipping members already out of sets. Any other set is a
 * round of its own. Child rows follow their parent inside its round.
 */
export function rounds<T extends SupersetSet>(sets: readonly T[]): T[][] {
  const known = new Set(sets.map((set) => set.id))
  const children = new Map<string, T[]>()
  const heads: T[] = []
  for (const set of sets) {
    const parentId = set.parentId ?? null
    if (parentId !== null && known.has(parentId)) {
      const list = children.get(parentId) ?? []
      list.push(set)
      children.set(parentId, list)
    } else {
      heads.push(set)
    }
  }
  const withChildren = (set: T): T[] => [set, ...(children.get(set.id) ?? []).flatMap(withChildren)]

  const out: T[][] = []
  for (let i = 0; i < heads.length; ) {
    const head = heads[i] as T
    const group = head.group ?? null
    let end = i + 1
    while (group !== null && end < heads.length && heads[end]?.group === group) end++
    if (group === null) {
      out.push(withChildren(head))
      i = end
      continue
    }
    // A member's warm-ups come before the rounds, each on its own: a ramp is not a round.
    const members = new Map<string, T[]>()
    for (const set of heads.slice(i, end)) {
      if (set.kind === 'warmup') {
        out.push(withChildren(set))
        continue
      }
      const list = members.get(set.exerciseId) ?? []
      list.push(set)
      members.set(set.exerciseId, list)
    }
    const depth = Math.max(0, ...[...members.values()].map((list) => list.length))
    for (let k = 0; k < depth; k++) {
      out.push(
        [...members.values()].flatMap((list) => {
          const set = list[k]
          return set ? withChildren(set) : []
        }),
      )
    }
    i = end
  }
  return out
}

/** The first undone set after `completedId` in round order, else the first undone set left. */
export function nextSetAfter<T extends SupersetSet>(
  sets: readonly T[],
  completedId: string,
): T | null {
  const order = rounds(sets).flat()
  const at = order.findIndex((set) => set.id === completedId)
  const undone = (set: T) => set.completedAt === null && set.id !== completedId
  return order.slice(at + 1).find(undone) ?? order.find(undone) ?? null
}

/**
 * Where the session cursor sits (S1, S12, S17): the open side of a half-done per-side pair when
 * there is one, else the first undone set in round order; null when every set is done.
 */
export function cursorSet<T extends SupersetSet & { side?: 'left' | 'right' | null }>(
  sets: readonly T[],
): T | null {
  const byId = new Map(sets.map((set) => [set.id, set]))
  const order = rounds(sets).flat()
  const half = order.find((set) => {
    if (set.completedAt !== null || set.side == null) return false
    const partner =
      set.side === 'right'
        ? byId.get(set.parentId ?? '')
        : sets.find((other) => other.side === 'right' && other.parentId === set.id)
    return partner !== undefined && partner.completedAt !== null
  })
  return half ?? order.find((set) => set.completedAt === null) ?? null
}

/**
 * Dissolves groups with fewer than two member exercises and pulls each remaining group's entries
 * together at its first entry, keeping every other entry in order.
 */
export function normalizeGroups<T extends { exerciseId: string; group?: string | null }>(
  entries: readonly T[],
): T[] {
  const members = new Map<string, Set<string>>()
  for (const entry of entries) {
    if (!entry.group) continue
    const set = members.get(entry.group) ?? new Set()
    set.add(entry.exerciseId)
    members.set(entry.group, set)
  }
  const kept = entries.map((entry) =>
    entry.group && (members.get(entry.group)?.size ?? 0) < 2 ? { ...entry, group: null } : entry,
  )
  const out: T[] = []
  const placed = new Set<string>()
  for (const entry of kept) {
    const group = entry.group ?? null
    if (group === null) {
      out.push(entry)
    } else if (!placed.has(group)) {
      placed.add(group)
      out.push(...kept.filter((other) => other.group === group))
    }
  }
  return out
}

/**
 * Moves the entry by `delta` blocks, where a block is a run of adjacent entries sharing a group
 * or a single ungrouped entry. Moving a member moves its whole group; a single entry jumps a
 * whole group and does not join it.
 */
export function moveWithGroups<T extends { id: string; group?: string | null }>(
  entries: readonly T[],
  id: string,
  delta: number,
): T[] {
  const blocks: T[][] = []
  for (const entry of entries) {
    const last = blocks[blocks.length - 1]
    const group = entry.group ?? null
    if (last && group !== null && last[0]?.group === group) last.push(entry)
    else blocks.push([entry])
  }
  const from = blocks.findIndex((block) => block.some((entry) => entry.id === id))
  if (from === -1) return [...entries]
  const to = Math.min(blocks.length - 1, Math.max(0, from + Math.trunc(delta)))
  const [moved] = blocks.splice(from, 1)
  if (moved) blocks.splice(to, 0, moved)
  return blocks.flat()
}
