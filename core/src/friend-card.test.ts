import { describe, expect, it } from 'vitest'
import { estimate1RM } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { buildFriendCard, FRIEND_CARD_MAIN_LIFTS, friendCardWorkouts } from './friend-card.ts'
import type { Load, SetLog, Workout } from './workout.ts'

const mkExercise = (
  id: string,
  name: string,
  loadKind: Exercise['loadKind'] = 'external',
  source: Exercise['source'] = 'catalogue',
): Exercise => ({
  id,
  name,
  equipment: loadKind === 'bodyweight' ? 'bodyweight' : 'barbell',
  primary: ['quads'],
  secondary: [],
  mechanic: 'compound',
  loadKind,
  perSide: false,
  instructions: [],
  images: [],
  source,
})

const squat = mkExercise('squat', 'Back Squat')
const bench = mkExercise('bench', 'Bench Press')
const pullup = mkExercise('pullup', 'Pull-Up', 'bodyweight')
const assistedDip = mkExercise('assisted-dip', 'Assisted Dip', 'assisted')

const map = new Map<string, Exercise>([
  [squat.id, squat],
  [bench.id, bench],
  [pullup.id, pullup],
  [assistedDip.id, assistedDip],
])
const lookup = (id: string) => map.get(id)

const kg = (value: number): Load => ({ value, unit: 'kg' })

const mkSet = (
  id: string,
  exerciseId: string,
  load: Load | null,
  reps: number,
  completedAt: string,
): SetLog => ({
  id,
  exerciseId,
  kind: 'working',
  load,
  reps,
  rir: null,
  completedAt,
})

const mkWorkout = (
  id: string,
  startedAt: string,
  sets: SetLog[],
  endedAt: string | null = startedAt,
): Workout => ({
  id,
  routineId: null,
  startedAt,
  endedAt,
  name: 'Private session name',
  note: 'Private note that must never appear on friend card',
  sets,
})

describe('buildFriendCard', () => {
  it('computes lift records only from sets completed by the card timestamp', () => {
    const now = '2026-11-28T12:00:00Z'
    const earlier = '2026-11-27T10:00:00Z'
    const workout = mkWorkout('w1', earlier, [
      mkSet('earlier', 'squat', kg(80), 1, earlier),
      mkSet('future', 'squat', kg(100), 1, '2026-11-29T10:00:00Z'),
      mkSet('undated', 'squat', kg(120), 1, 'unknown'),
    ])
    const card = buildFriendCard([workout], lookup, { now, mainLiftIds: ['squat'] })
    expect(card.mainLifts).toMatchObject([{ e1rmKg: 80, achievedAt: earlier }])
  })

  it('returns an empty card when there are no workouts', () => {
    expect(
      buildFriendCard([], lookup, {
        now: '2026-11-28T12:00:00Z',
        mainLiftIds: ['squat', 'bench'],
      }),
    ).toEqual({
      computedAt: '2026-11-28T12:00:00Z',
      mainLifts: [],
      recentPrs: [],
      weeklyStreak: 0,
      sessionsPerWeek: 0,
      totalWorkouts: 0,
    })
  })

  it('computes main lifts, deduplicated recent PRs, weekly streak, and rolling sessions/week', () => {
    const now = '2026-11-28T12:00:00Z' // Saturday of week 2026-11-23..29

    const workouts: Workout[] = [
      // 3 weeks ago (week of Nov 2): establishes baselines
      mkWorkout('w1', '2026-11-04T10:00:00Z', [
        mkSet('s1', 'squat', kg(100), 5, '2026-11-04T10:10:00Z'),
        mkSet('s2', 'bench', kg(80), 5, '2026-11-04T10:20:00Z'),
        mkSet('s3', 'pullup', null, 10, '2026-11-04T10:30:00Z'),
      ]),
      // 2 weeks ago (week of Nov 9)
      mkWorkout('w2', '2026-11-11T10:00:00Z', [
        mkSet('s4', 'squat', kg(105), 5, '2026-11-11T10:10:00Z'),
      ]),
      // Last week (week of Nov 16)
      mkWorkout('w3', '2026-11-18T10:00:00Z', [
        mkSet('s5', 'bench', kg(85), 5, '2026-11-18T10:10:00Z'),
        mkSet('s6', 'pullup', null, 12, '2026-11-18T10:20:00Z'),
      ]),
      // This week (week of Nov 23)
      mkWorkout('w4', '2026-11-25T10:00:00Z', [
        mkSet('s7', 'squat', kg(110), 5, '2026-11-25T10:10:00Z'),
      ]),
      // Unfinished and future workouts must be ignored
      mkWorkout(
        'w-open',
        '2026-11-28T11:00:00Z',
        [mkSet('s8', 'squat', kg(300), 5, '2026-11-28T11:10:00Z')],
        null,
      ),
      mkWorkout('w-future', '2026-12-01T10:00:00Z', [
        mkSet('s9', 'squat', kg(300), 5, '2026-12-01T10:10:00Z'),
      ]),
    ]

    const card = buildFriendCard(workouts, lookup, {
      now,
      mainLiftIds: ['squat', 'bench', 'squat', 'missing'],
    })

    expect(card.computedAt).toBe(now)
    expect(card.totalWorkouts).toBe(4)
    expect(card.weeklyStreak).toBe(4)
    expect(card.sessionsPerWeek).toBe(1)

    expect(card.mainLifts).toEqual([
      {
        exerciseId: 'squat',
        exerciseName: 'Back Squat',
        e1rmKg: estimate1RM(110, 5),
        achievedAt: '2026-11-25T10:10:00Z',
      },
      {
        exerciseId: 'bench',
        exerciseName: 'Bench Press',
        e1rmKg: estimate1RM(85, 5),
        achievedAt: '2026-11-18T10:10:00Z',
      },
    ])

    // Each workout+exercise produces at most one PR row (highest priority metric: e1rm > load > reps > volume)
    expect(card.recentPrs).toEqual([
      {
        exerciseId: 'squat',
        exerciseName: 'Back Squat',
        metric: 'e1rm',
        value: estimate1RM(110, 5),
        achievedAt: '2026-11-25T10:10:00Z',
      },
      {
        exerciseId: 'pullup',
        exerciseName: 'Pull-Up',
        metric: 'reps',
        value: 12,
        achievedAt: '2026-11-18T10:20:00Z',
      },
      {
        exerciseId: 'bench',
        exerciseName: 'Bench Press',
        metric: 'e1rm',
        value: estimate1RM(85, 5),
        achievedAt: '2026-11-18T10:10:00Z',
      },
      {
        exerciseId: 'squat',
        exerciseName: 'Back Squat',
        metric: 'e1rm',
        value: estimate1RM(105, 5),
        achievedAt: '2026-11-11T10:10:00Z',
      },
    ])

    // Private fields never appear on the projected card
    const serialized = JSON.stringify(card)
    expect(serialized).not.toContain('Private note')
    expect(serialized).not.toContain('Private session name')
    expect(serialized).not.toContain('w1')
  })

  it('custom exercise PRs never carry their name to the card', () => {
    const rehab = mkExercise(
      '0190a1b2-custom',
      'post-op left knee rehab press',
      'external',
      'custom',
    )
    const withCustom = new Map(map).set(rehab.id, rehab)
    const workouts: Workout[] = [
      mkWorkout('w1', '2026-11-04T10:00:00Z', [
        mkSet('s1', rehab.id, kg(40), 5, '2026-11-04T10:10:00Z'),
        mkSet('s2', 'squat', kg(100), 5, '2026-11-04T10:20:00Z'),
      ]),
      mkWorkout('w2', '2026-11-25T10:00:00Z', [
        mkSet('s3', rehab.id, kg(50), 5, '2026-11-25T10:10:00Z'),
        mkSet('s4', 'squat', kg(110), 5, '2026-11-25T10:20:00Z'),
      ]),
    ]
    const card = buildFriendCard(workouts, (id) => withCustom.get(id), {
      now: '2026-11-28T12:00:00Z',
      mainLiftIds: ['squat', rehab.id],
    })
    expect(card.recentPrs.map((pr) => pr.exerciseId)).toEqual(['squat'])
    expect(card.mainLifts.map((lift) => lift.exerciseId)).toEqual(['squat'])
    const serialized = JSON.stringify(card)
    expect(serialized).not.toContain('rehab')
    expect(serialized).not.toContain(rehab.id)
  })

  it('preserves streak mid-week if last week had a workout, and resets when last week was missed', () => {
    const wPrev1 = mkWorkout('w1', '2026-11-12T10:00:00Z', []) // week of Nov 9
    const wPrev2 = mkWorkout('w2', '2026-11-19T10:00:00Z', []) // week of Nov 16

    // Wednesday Nov 25: haven't trained yet this week, streak from last 2 weeks stays alive
    const midWeek = buildFriendCard([wPrev1, wPrev2], lookup, {
      now: '2026-11-25T12:00:00Z',
      mainLiftIds: [],
    })
    expect(midWeek.weeklyStreak).toBe(2)

    // Tuesday Dec 1: missed the entire week of Nov 23..29 -> streak breaks
    const broken = buildFriendCard([wPrev1, wPrev2], lookup, {
      now: '2026-12-01T12:00:00Z',
      mainLiftIds: [],
    })
    expect(broken.weeklyStreak).toBe(0)
  })

  it('handles year boundaries and utcOffsetMinutes cleanly', () => {
    // Sunday Dec 28, 2025 22:00 EST (= Monday Dec 29, 2025 03:00Z)
    // With utcOffsetMinutes = -300, this lands in the week of Dec 22..28, not Dec 29..Jan 4.
    const wSunNight = mkWorkout('w1', '2025-12-29T03:00:00Z', [])
    const wNextWeek = mkWorkout('w2', '2026-01-02T15:00:00Z', []) // Friday Jan 2, 2026 (week of Dec 29..Jan 4)

    const utcCard = buildFriendCard([wSunNight, wNextWeek], lookup, {
      now: '2026-01-03T12:00:00Z',
      mainLiftIds: [],
      utcOffsetMinutes: 0,
    })
    // In UTC both workouts fall in the same week (Dec 29..Jan 4)
    expect(utcCard.weeklyStreak).toBe(1)

    const estCard = buildFriendCard([wSunNight, wNextWeek], lookup, {
      now: '2026-01-03T12:00:00Z',
      mainLiftIds: [],
      utcOffsetMinutes: -300,
    })
    // In EST they span two consecutive weeks across the year boundary
    expect(estCard.weeklyStreak).toBe(2)
  })

  it('filters out PRs older than recentPrDays and respects maxRecentPrs', () => {
    const workouts = [
      mkWorkout('w1', '2026-09-01T10:00:00Z', [
        mkSet('s1', 'squat', kg(100), 5, '2026-09-01T10:10:00Z'),
      ]),
      mkWorkout('w2', '2026-09-10T10:00:00Z', [
        mkSet('s2', 'squat', kg(105), 5, '2026-09-10T10:10:00Z'),
      ]),
      mkWorkout('w3', '2026-11-20T10:00:00Z', [
        mkSet('s3', 'squat', kg(110), 5, '2026-11-20T10:10:00Z'),
      ]),
      mkWorkout('w4', '2026-11-25T10:00:00Z', [
        mkSet('s4', 'squat', kg(115), 5, '2026-11-25T10:10:00Z'),
      ]),
    ]
    const card = buildFriendCard(workouts, lookup, {
      now: '2026-11-28T12:00:00Z',
      mainLiftIds: ['squat'],
      recentPrDays: 30,
      maxRecentPrs: 1,
    })
    expect(card.recentPrs).toHaveLength(1)
    expect(card.recentPrs[0]?.achievedAt).toBe('2026-11-25T10:10:00Z')
  })

  it('shows less assistance as a PR on an assisted exercise, never more', () => {
    const workouts = [
      mkWorkout('w1', '2026-11-10T10:00:00Z', [
        mkSet('a1', 'assisted-dip', kg(40), 8, '2026-11-10T10:10:00Z'),
      ]),
      mkWorkout('w2', '2026-11-17T10:00:00Z', [
        mkSet('a2', 'assisted-dip', kg(50), 8, '2026-11-17T10:10:00Z'),
      ]),
      mkWorkout('w3', '2026-11-24T10:00:00Z', [
        mkSet('a3', 'assisted-dip', kg(30), 9, '2026-11-24T10:10:00Z'),
      ]),
    ]
    const card = buildFriendCard(workouts, lookup, {
      now: '2026-11-28T12:00:00Z',
      mainLiftIds: [],
      recentPrDays: 30,
    })
    // w3 is both an assistance and a reps PR; the card keeps the assistance one.
    expect(card.recentPrs).toEqual([
      {
        exerciseId: 'assisted-dip',
        exerciseName: 'Assisted Dip',
        metric: 'assistance',
        value: 30,
        achievedAt: '2026-11-24T10:10:00Z',
      },
    ])
  })

  it('rejects invalid options', () => {
    expect(() => buildFriendCard([], lookup, { now: 'not-a-date', mainLiftIds: [] })).toThrow(
      RangeError,
    )
    expect(() =>
      buildFriendCard([], lookup, { now: '2026-11-28T12:00:00Z', mainLiftIds: [], weeksWindow: 0 }),
    ).toThrow(RangeError)
    expect(() =>
      buildFriendCard([], lookup, {
        now: '2026-11-28T12:00:00Z',
        mainLiftIds: [],
        recentPrDays: -1,
      }),
    ).toThrow(RangeError)
    expect(() =>
      buildFriendCard([], lookup, {
        now: '2026-11-28T12:00:00Z',
        mainLiftIds: [],
        maxRecentPrs: -1,
      }),
    ).toThrow(RangeError)
    expect(() =>
      buildFriendCard([], lookup, {
        now: '2026-11-28T12:00:00Z',
        mainLiftIds: [],
        utcOffsetMinutes: 900,
      }),
    ).toThrow(RangeError)
  })
})

describe('friendCardWorkouts', () => {
  const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}T10:00:00Z`
  const history = [
    mkWorkout('w1', day(2), [mkSet('a1', 'bench', kg(100), 5, day(2))]),
    mkWorkout('w2', day(9), [mkSet('a2', 'bench', kg(100), 5, day(9))]),
  ]

  it('drops warm-up sets', () => {
    const warm = { ...mkSet('warm', 'bench', kg(60), 5, day(16)), kind: 'warmup' as const }
    const kept = friendCardWorkouts(
      [...history, mkWorkout('w3', day(16), [warm, mkSet('work', 'bench', kg(100), 5, day(16))])],
      () => false,
      lookup,
    )
    expect(kept.find((w) => w.id === 'w3')?.sets.map((s) => s.id)).toEqual(['work'])
  })

  it('drops an implausible set that nobody confirmed, judged against earlier kept history', () => {
    const typo = mkSet('typo', 'bench', kg(1000), 5, day(16))
    const workouts = [...history, mkWorkout('w3', day(16), [typo])]
    const unconfirmed = friendCardWorkouts(workouts, (id) => id === 'typo', lookup)
    expect(unconfirmed.find((w) => w.id === 'w3')?.sets).toEqual([])
    // The same set confirmed by the person (logged through the app) stays.
    const confirmed = friendCardWorkouts(workouts, () => false, lookup)
    expect(confirmed.find((w) => w.id === 'w3')?.sets.map((s) => s.id)).toEqual(['typo'])
    // A plausible unconfirmed set stays.
    const fine = friendCardWorkouts(
      [...history, mkWorkout('w3', day(16), [mkSet('ok', 'bench', kg(102.5), 5, day(16))])],
      () => true,
      lookup,
    )
    expect(fine.find((w) => w.id === 'w3')?.sets.map((s) => s.id)).toEqual(['ok'])
  })

  it('a dropped set never becomes the baseline for later sets', () => {
    const workouts = [
      ...history,
      mkWorkout('w3', day(16), [mkSet('typo', 'bench', kg(1000), 5, day(16))]),
      mkWorkout('w4', day(23), [mkSet('next', 'bench', kg(1000), 5, day(23))]),
    ]
    const kept = friendCardWorkouts(workouts, () => true, lookup)
    expect(kept.flatMap((w) => w.sets.map((s) => s.id))).toEqual(['a1', 'a2'])
    const card = buildFriendCard(kept, lookup, { now: day(28), mainLiftIds: ['bench'] })
    expect(card.mainLifts[0]?.e1rmKg).toBeLessThan(200)
  })

  it('judges an unconfirmed set on its own machine first, then on anything', () => {
    const press: Exercise = { ...mkExercise('press', 'Chest Press'), equipment: 'machine' }
    const find = (id: string) => (id === press.id ? press : lookup(id))
    const at = (
      id: string,
      value: number,
      n: number,
      stationId: string,
      loadMeans: 'total' | 'each',
    ) => ({ ...mkSet(id, 'press', kg(value), 5, day(n)), stationId, loadMeans })
    const workouts = [
      mkWorkout('w1', day(2), [at('side', 45, 2, 'a', 'each')]),
      mkWorkout('w2', day(3), [at('heavy', 150, 3, 'b', 'total')]),
      // Normal for machine B, though far above machine A.
      mkWorkout('w3', day(9), [at('more', 160, 9, 'b', 'total')]),
      // A jump for machine A, though below machine B's best.
      mkWorkout('w4', day(16), [at('typo-a', 80, 16, 'a', 'each')]),
      // A barbell lift written under another meaning has nothing comparable: judged on anything.
      mkWorkout('w5', day(17), [mkSet('b1', 'bench', kg(100), 5, day(17))]),
      mkWorkout('w6', day(23), [
        { ...mkSet('typo-each', 'bench', kg(1000), 5, day(23)), loadMeans: 'each' as const },
      ]),
    ]
    const unconfirmed = new Set(['more', 'typo-a', 'typo-each'])
    const kept = friendCardWorkouts(workouts, (id) => unconfirmed.has(id), find)
    expect(kept.flatMap((w) => w.sets.map((s) => s.id))).toEqual(['side', 'heavy', 'more', 'b1'])
  })

  it('names the four main barbell lifts from the catalogue', () => {
    expect(FRIEND_CARD_MAIN_LIFTS).toEqual([
      'Barbell_Squat',
      'Barbell_Bench_Press_-_Medium_Grip',
      'Barbell_Deadlift',
      'Standing_Military_Press',
    ])
  })
})
