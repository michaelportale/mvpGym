import { describe, expect, it } from 'vitest'
import {
  activeWorkoutId,
  initialTab,
  notificationRoute,
  onScreen,
  onTop,
  openStack,
  popStack,
  popToRoot,
  pushStack,
  TAB_ORDER,
  visibleTabs,
} from './routes.ts'

const workout = (id: string, startedAt: string, endedAt: string | null = null) => ({
  id,
  startedAt,
  endedAt,
})

describe('routes', () => {
  it('tab order is fixed and contains only built tabs', () => {
    expect(TAB_ORDER).toEqual(['today', 'plan', 'train', 'progress', 'exercises'])
    expect(visibleTabs(['exercises', 'train', 'today'])).toEqual(['today', 'train', 'exercises'])
    expect(visibleTabs([])).toEqual([])
  })

  it('initial route is train when a workout is open', () => {
    expect(initialTab(['today', 'train'], 'w1')).toBe('train')
  })

  it('initial route is today when no workout is open (D22)', () => {
    expect(initialTab(['today', 'train'], null)).toBe('today')
  })

  it('initial route falls back to the first built tab, or none', () => {
    expect(initialTab(['plan', 'exercises'], 'w1')).toBe('plan')
    expect(initialTab([], null)).toBeNull()
  })

  it('notification route for a finished workout resolves to train start, not the session', () => {
    const built = ['today', 'train'] as const
    expect(notificationRoute({ workoutId: 'w1' }, { built, openWorkoutId: null })).toEqual({
      tab: 'train',
      screen: 'start',
    })
    expect(notificationRoute({ workoutId: 'w1' }, { built, openWorkoutId: 'w2' })).toEqual({
      tab: 'train',
      screen: 'start',
    })
    expect(notificationRoute({ workoutId: 'w1' }, { built, openWorkoutId: 'w1' })).toEqual({
      tab: 'train',
      screen: 'session',
      workoutId: 'w1',
    })
  })

  it('a notification without a workout, or before train is built, goes nowhere', () => {
    expect(notificationRoute({}, { built: ['train'], openWorkoutId: null })).toBeNull()
    expect(notificationRoute(null, { built: ['train'], openWorkoutId: null })).toBeNull()
    expect(
      notificationRoute({ workoutId: 'w1' }, { built: ['today'], openWorkoutId: 'w1' }),
    ).toBeNull()
  })

  it('active workout comes from core openWorkoutId over the synced rows', () => {
    expect(activeWorkoutId([])).toBeNull()
    // 06:30-05:00 is 11:30Z: later than 11:00Z although it sorts earlier as a string.
    expect(
      activeWorkoutId([
        workout('a', '2026-12-01T11:00:00Z'),
        workout('b', '2026-12-01T06:30:00-05:00'),
        workout('c', '2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z'),
      ]),
    ).toBe('b')
  })

  it('stacks push, pop and never pop their root', () => {
    const one = pushStack(['root'], 'detail')
    expect(one).toEqual(['root', 'detail'])
    expect(popStack(one)).toEqual(['root'])
    expect(popStack(['root'])).toEqual(['root'])
    expect(popToRoot(['root', 'a', 'b'])).toEqual(['root'])
  })

  it('an ordinary tab tap keeps the stack; opening a tab at its root drops what lies on it', () => {
    const stacks = { plan: ['plan', 'routine'], train: ['train', 'summary'] }
    expect(openStack(stacks, 'train', 'keep', () => 'new')).toEqual(stacks)
    expect(openStack(stacks, 'train', 'root', () => 'new')).toEqual({
      plan: ['plan', 'routine'],
      train: ['train'],
    })
    // Already at its root: the same root, not a new one.
    expect(openStack({ train: ['train'] }, 'train', 'root', () => 'new')).toEqual({
      train: ['train'],
    })
  })

  it('a tab not visited yet opens on a new root either way', () => {
    const stacks: Partial<Record<'plan' | 'train', string[]>> = { plan: ['plan'] }
    for (const at of ['keep', 'root'] as const)
      expect(openStack(stacks, 'train', at, () => 'new')).toEqual({
        plan: ['plan'],
        train: ['new'],
      })
  })

  it('only the top entry of the current tab is on screen (hidden tabs do not recompute)', () => {
    expect(onScreen('train', 'train', 1, 2)).toBe(true)
    expect(onScreen('train', 'train', 0, 2)).toBe(false)
    expect(onScreen('today', 'train', 0, 1)).toBe(false)
  })

  it('the top of a hidden tab keeps its say about being dropped; a covered screen has none', () => {
    expect(onTop(1, 2)).toBe(true)
    expect(onTop(0, 2)).toBe(false)
  })
})
