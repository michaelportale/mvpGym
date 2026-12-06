// S19 Focus and List views: two layouts over the one session model and completion path. The
// pointer rules live here, pure, so they are tested without rendering.
import type { SessionView } from './session-model.ts'
import type { SessionLayout, SessionStore } from './session-store.ts'

/** The layout for this session: its own choice, else this phone's default. */
export function sessionLayout(store: SessionStore, workoutId: string): SessionLayout {
  return store.layout(workoutId) ?? store.prefs().sessionView
}

/** Switching layout from the session header applies to this session only. */
export function chooseLayout(store: SessionStore, workoutId: string, layout: SessionLayout): void {
  store.setLayout(workoutId, layout)
}

const doneIds = (session: SessionView) =>
  new Set(session.groups.flatMap((g) => g.sets.filter((s) => s.done).map((s) => s.id)))

/** Focus opens on the current set, or the last set when everything is done. */
export function focusStart(session: SessionView): string | null {
  return session.currentSetId ?? session.order.at(-1) ?? null
}

/** The set pager: the set before or after `setId` in next-set order, staying put at the ends. */
export function focusStep(session: SessionView, setId: string, delta: 1 | -1): string {
  const at = session.order.indexOf(setId)
  return session.order[at + delta] ?? setId
}

/** Prev and Next exercise: that exercise's first incomplete set (else its first set). */
export function focusExercise(session: SessionView, setId: string, delta: 1 | -1): string {
  const at = session.groups.findIndex((g) => g.sets.some((s) => s.id === setId))
  const group = session.groups[at + delta]
  if (group === undefined) return setId
  return (group.sets.find((s) => !s.done) ?? group.sets[0])?.id ?? setId
}

/**
 * After a log the marker moves on: the next undone set after the logged one in next-set order,
 * else the first undone set; null when every set is done.
 */
export function advanceAfter(session: SessionView, completedId: string): string | null {
  const done = doneIds(session)
  const at = session.order.indexOf(completedId)
  const undone = (id: string) => !done.has(id) && id !== completedId
  return session.order.slice(at + 1).find(undone) ?? session.order.find(undone) ?? null
}

/**
 * Focus moves on by itself only when the set it shows turns done (a log), never when the pager
 * lands on a set that is already done.
 */
export function shouldAdvance(
  previous: { setId: string; done: boolean } | null,
  next: { setId: string; done: boolean },
): boolean {
  return previous !== null && previous.setId === next.setId && !previous.done && next.done
}
