import { describe, expect, it } from 'vitest'
import { addDays } from './schedule.ts'
import {
  checkWeek,
  isLegWork,
  type LiftDay,
  placementNotes,
  scheduleWeek,
} from './week-schedule.ts'

const MON = '2026-12-07'
const d = (n: number) => addDays(MON, n)
const lift = (n: number, legs = false): LiftDay => ({ day: d(n), legs })
const dayOf = (result: ReturnType<typeof scheduleWeek>, kind: string) =>
  result.placed.filter((p) => p.kind === kind).map((p) => p.day)

describe('the weekly rules, each as a check', () => {
  it('heavy legs the day before, or the same day as, a quality or long run is a violation', () => {
    const lifts = [lift(1, true)]
    expect(checkWeek(lifts, [{ kind: 'long', day: d(2) }])).toEqual([
      { rule: 'heavy-legs-before-key-run', day: d(2), kind: 'long' },
    ])
    expect(checkWeek(lifts, [{ kind: 'quality', day: d(1) }])).toEqual([
      { rule: 'heavy-legs-before-key-run', day: d(1), kind: 'quality' },
    ])
    // An easy run is not a key run, and an upper-body day is not heavy legs.
    expect(checkWeek(lifts, [{ kind: 'easy', day: d(2) }])).toEqual([])
    expect(checkWeek([lift(1)], [{ kind: 'long', day: d(2) }])).toEqual([])
    // Two days later is allowed (inside 48 h is only avoided when there is a choice).
    expect(checkWeek(lifts, [{ kind: 'long', day: d(3) }])).toEqual([])
  })

  it('leg cardio the day of a leg session must come after it, never before', () => {
    // Same day: the note says lift first, so the cardio is after the lifting, not before it.
    const same = scheduleWeek({
      weekStart: MON,
      lifts: [0, 1, 2, 3, 4, 5, 6].map((n) => lift(n, true)),
      sessions: [{ kind: 'easy' }],
    })
    expect(same.placed[0]?.notes).toContain('lift-first')
  })
})

describe('placing a week of runs around fixed lifting days', () => {
  const lifts = [lift(0, true), lift(1), lift(3, true), lift(4)]

  it('never moves or removes a lifting day', () => {
    const result = scheduleWeek({
      weekStart: MON,
      lifts,
      sessions: [{ kind: 'long' }, { kind: 'quality' }, { kind: 'easy' }],
    })
    expect(result.lifts).toEqual(lifts)
  })

  it('keeps the long and quality runs clear of heavy legs by 24 hours, and apart from each other', () => {
    const result = scheduleWeek({
      weekStart: MON,
      lifts,
      sessions: [{ kind: 'long' }, { kind: 'quality' }, { kind: 'easy' }],
    })
    expect(result.violations).toEqual([])
    // Leg days are Monday and Thursday: Tuesday and Friday are inside 24 hours.
    const [long] = dayOf(result, 'long')
    const [quality] = dayOf(result, 'quality')
    expect([d(2), d(5), d(6)]).toContain(long)
    expect([d(2), d(5), d(6)]).toContain(quality)
    expect(Math.abs(Date.parse(String(long)) - Date.parse(String(quality)))).toBeGreaterThan(
      86_400_000,
    )
    expect(checkWeek(lifts, result.placed)).toEqual([])
  })

  it('keeps a key run 48 hours clear of heavy legs before it keeps key runs apart', () => {
    // Legs Monday and Wednesday: Friday is inside 48 hours, Saturday and Sunday are clear.
    const result = scheduleWeek({
      weekStart: MON,
      lifts: [lift(0, true), lift(2, true)],
      sessions: [{ kind: 'long' }, { kind: 'quality' }],
    })
    expect(result.placed.map((p) => p.day)).toEqual([d(5), d(6)])
    expect(result.placed.flatMap((p) => p.notes)).toEqual([])
  })

  it('prefers a day without lifting, and says lift first when a run shares a day', () => {
    const result = scheduleWeek({ weekStart: MON, lifts, sessions: [{ kind: 'easy' }] })
    expect(result.placed).toEqual([{ kind: 'easy', day: d(5), notes: [] }])
    const full = scheduleWeek({
      weekStart: MON,
      lifts: [0, 1, 2, 3, 4, 5, 6].map((n) => lift(n)),
      sessions: [{ kind: 'easy' }],
    })
    expect(full.placed[0]?.notes).toEqual(['lift-first'])
  })

  it('says what to leave when a run shares a day with lifting or falls before a leg day', () => {
    const legs = [lift(1, true), lift(3, true)]
    expect(placementNotes(legs, { kind: 'easy', day: d(0) })).toEqual(['before-legs'])
    expect(placementNotes(legs, { kind: 'easy', day: d(1) })).toEqual(['lift-first'])
    expect(placementNotes(legs, { kind: 'easy', day: d(2) })).toEqual(['before-legs'])
    // Two days after heavy legs: only a key run is told about the 48 hours.
    expect(placementNotes(legs, { kind: 'long', day: d(5) })).toEqual(['legs-48h'])
    expect(placementNotes(legs, { kind: 'easy', day: d(5) })).toEqual([])
    expect(placementNotes(legs, { kind: 'long', day: d(6) })).toEqual([])
  })

  it('with a choice, runs after a leg session rather than the day before one', () => {
    // Lower-body strength has priority: a run after lifting costs the run, not the lift.
    const result = scheduleWeek({
      weekStart: MON,
      lifts: [lift(1, true), lift(3, true), lift(5, true)],
      sessions: [{ kind: 'easy' }, { kind: 'easy' }],
    })
    for (const p of result.placed) expect(p.notes).not.toContain('before-legs')
  })

  it('reports the violation when the week leaves no clear day for a key run', () => {
    const result = scheduleWeek({
      weekStart: MON,
      lifts: [0, 1, 2, 3, 4, 5, 6].map((n) => lift(n, true)),
      sessions: [{ kind: 'long' }],
    })
    expect(result.violations).toEqual([
      { rule: 'heavy-legs-before-key-run', day: result.placed[0]?.day, kind: 'long' },
    ])
  })

  it('places nothing before the first open day', () => {
    const result = scheduleWeek({
      weekStart: MON,
      from: d(4),
      lifts,
      sessions: [{ kind: 'long' }, { kind: 'easy' }],
    })
    for (const p of result.placed) expect(p.day >= d(4)).toBe(true)
  })

  it('puts gym cardio on days left over, away from the day before legs when it can', () => {
    const result = scheduleWeek({
      weekStart: MON,
      lifts,
      sessions: [{ kind: 'long' }, { kind: 'easy' }, { kind: 'cardio' }],
    })
    const taken = new Set(result.placed.filter((p) => p.kind !== 'cardio').map((p) => p.day))
    const [cardio] = dayOf(result, 'cardio')
    expect(taken.has(String(cardio))).toBe(false)
    expect(result.placed).toHaveLength(3)
  })

  it('breaks a tie by putting the long run late in the week, whatever day the week starts', () => {
    for (const start of [MON, addDays(MON, -1), addDays(MON, 3)]) {
      const result = scheduleWeek({ weekStart: start, lifts: [], sessions: [{ kind: 'long' }] })
      expect(result.placed[0]?.day).toBe(addDays(start, 6))
      const easy = scheduleWeek({ weekStart: start, lifts: [], sessions: [{ kind: 'easy' }] })
      expect(easy.placed[0]?.day).toBe(start)
    }
  })

  it('never puts two runs on one day: what does not fit is left unplaced, key runs first', () => {
    const result = scheduleWeek({
      weekStart: MON,
      from: d(5),
      lifts: [],
      sessions: [{ kind: 'easy' }, { kind: 'long' }, { kind: 'quality' }, { kind: 'easy' }],
    })
    expect(result.placed.map((p) => p.kind).sort()).toEqual(['long', 'quality'])
    expect(new Set(result.placed.map((p) => p.day)).size).toBe(2)
    expect(result.unplaced).toEqual(['easy', 'easy'])
    const none = scheduleWeek({ weekStart: MON, lifts: [], sessions: [{ kind: 'easy' }] })
    expect(none.unplaced).toEqual([])
  })

  it('places nothing after the last open day', () => {
    const result = scheduleWeek({
      weekStart: MON,
      until: d(3),
      lifts: [],
      sessions: [{ kind: 'long' }, { kind: 'easy' }, { kind: 'easy' }],
    })
    for (const p of result.placed) expect(p.day <= d(3)).toBe(true)
    expect(result.placed).toHaveLength(3)
  })

  it('handles seven runs in a week', () => {
    const result = scheduleWeek({
      weekStart: MON,
      lifts: [lift(0, true)],
      sessions: [{ kind: 'long' }, { kind: 'quality' }, ...Array(5).fill({ kind: 'easy' })],
    })
    expect(new Set(result.placed.map((p) => p.day)).size).toBe(7)
    expect(result.violations).toEqual([])
  })

  it('is deterministic', () => {
    const input = {
      weekStart: MON,
      lifts,
      sessions: [{ kind: 'long' }, { kind: 'quality' }, { kind: 'easy' }, { kind: 'easy' }],
    } as const
    expect(scheduleWeek(input)).toEqual(scheduleWeek(input))
  })
})

describe('what counts as heavy lower-body work', () => {
  it('is a session with a quad, hamstring or glute exercise', () => {
    expect(isLegWork([['chest'], ['quads', 'glutes']])).toBe(true)
    expect(isLegWork([['hamstrings']])).toBe(true)
    expect(isLegWork([['chest'], ['calves'], ['abs']])).toBe(false)
    expect(isLegWork([])).toBe(false)
  })
})
