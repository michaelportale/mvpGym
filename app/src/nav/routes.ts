// Pure navigation model (N0): fixed tab order, built tabs only, the initial tab (D22), notification
// routing and stack operations. Navigator.tsx renders it.
import { openWorkoutId, type TrainingRow } from '@mvpgym/core'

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

/** The open workout among the synced workout rows (core's rule: openWorkoutId). */
export function activeWorkoutId(rows: readonly TrainingRow[]): string | null {
  return openWorkoutId(
    rows.map((row) => ({
      id: row.id,
      startedAt: String(row.startedAt),
      endedAt: typeof row.endedAt === 'string' ? row.endedAt : null,
    })),
  )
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

/**
 * The stacks after opening `tab`. `keep` shows it as it was left, as an ordinary tab tap does;
 * `root` drops what lies on its root. A tab not visited yet starts on `newRoot`.
 */
export function openStack<K extends string, T>(
  stacks: Partial<Record<K, T[]>>,
  tab: K,
  at: 'keep' | 'root',
  newRoot: () => T,
): Partial<Record<K, T[]>> {
  const stack = stacks[tab] ?? [newRoot()]
  return { ...stacks, [tab]: at === 'root' ? popToRoot(stack) : stack }
}

/** True for the top of its own stack, also while its tab is hidden. */
export function onTop(index: number, length: number): boolean {
  return index === length - 1
}

/** True for the one stack entry on screen: the top of the current tab's stack. */
export function onScreen<T extends string>(
  stack: T,
  current: T,
  index: number,
  length: number,
): boolean {
  return stack === current && onTop(index, length)
}
