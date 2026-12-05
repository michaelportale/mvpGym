// Pure navigation model (N0): fixed tab order, built tabs only, the initial tab (D22), notification
// routing and stack operations. Navigator.tsx renders it.
import type { TrainingRow } from '@gym-next/core'

export const TAB_ORDER = ['today', 'plan', 'train', 'progress', 'exercises'] as const
export type TabId = (typeof TAB_ORDER)[number]

/** Built tabs in the fixed order; a tab that isn't built never appears. */
export function visibleTabs(built: readonly TabId[]): TabId[] {
  return TAB_ORDER.filter((tab) => built.includes(tab))
}

/** D22: Train while a workout is open, else Today; the first built tab otherwise; null if none. */
export function initialTab(built: readonly TabId[], openWorkoutId: string | null): TabId | null {
  if (openWorkoutId !== null && built.includes('train')) return 'train'
  if (built.includes('today')) return 'today'
  return visibleTabs(built)[0] ?? null
}

/** The open workout: the latest started one without an end. */
export function activeWorkoutId(workouts: readonly TrainingRow[]): string | null {
  let best: { id: string; startedAt: string } | null = null
  for (const w of workouts) {
    if (w.endedAt !== null || typeof w.startedAt !== 'string') continue
    if (best === null || w.startedAt > best.startedAt) best = { id: w.id, startedAt: w.startedAt }
  }
  return best?.id ?? null
}

export type NotificationRoute =
  | { tab: 'train'; screen: 'session'; workoutId: string }
  | { tab: 'train'; screen: 'start' }

/**
 * Where a notification tap lands. One about a workout opens Train: its session if that workout is
 * still open, otherwise the start screen. Resolving never changes data.
 */
export function notificationRoute(
  data: unknown,
  ctx: { built: readonly TabId[]; openWorkoutId: string | null },
): NotificationRoute | null {
  const workoutId = (data as { workoutId?: unknown } | null)?.workoutId
  if (typeof workoutId !== 'string' || !ctx.built.includes('train')) return null
  return workoutId === ctx.openWorkoutId
    ? { tab: 'train', screen: 'session', workoutId }
    : { tab: 'train', screen: 'start' }
}

export function pushStack<T>(stack: readonly T[], entry: T): T[] {
  return [...stack, entry]
}

/** Drops the top entry; the root is never popped. */
export function popStack<T>(stack: readonly T[]): T[] {
  return stack.length > 1 ? stack.slice(0, -1) : [...stack]
}

export function popToRoot<T>(stack: readonly T[]): T[] {
  return stack.slice(0, 1)
}
