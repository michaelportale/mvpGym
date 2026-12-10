import { describe, expect, it } from 'vitest'
import {
  BASE_KIND,
  BODY_KINDS,
  EVENT_KINDS,
  EVIDENCE_TAGS,
  GOAL_KIND_IDS,
  GOAL_KINDS,
  goalKind,
  STRENGTH_BY_PHASE,
} from './goal-kinds.ts'

describe('goal-kind registry', () => {
  it('lists the body, base and event kinds once each, every one with a tagged citation', () => {
    expect(BODY_KINDS.map((kind) => kind.id)).toEqual(['lose', 'maintain', 'recomp', 'gain'])
    expect(EVENT_KINDS.map((kind) => kind.id)).toEqual([
      '5k',
      '10k',
      'half',
      'marathon',
      'ultra',
      'tri-sprint',
      'tri-olympic',
      'tri-703',
      'ironman',
      'cycling-event',
      'swim-event',
    ])
    expect(GOAL_KINDS).toHaveLength(BODY_KINDS.length + 1 + EVENT_KINDS.length)
    expect(new Set(GOAL_KINDS.map((kind) => kind.id)).size).toBe(GOAL_KINDS.length)
    expect(GOAL_KINDS.map((kind) => kind.id)).toEqual([...GOAL_KIND_IDS])
    for (const kind of GOAL_KINDS) {
      expect(kind.name.length, kind.id).toBeGreaterThan(0)
      expect(kind.citations.length, kind.id).toBeGreaterThan(0)
      for (const citation of kind.citations) {
        expect(EVIDENCE_TAGS, kind.id).toContain(citation.tag)
        expect(citation.text.length, kind.id).toBeGreaterThan(0)
      }
    }
  })

  it('looks a kind up by id and knows nothing else', () => {
    expect(goalKind('marathon')?.family).toBe('event')
    expect(goalKind('base')).toBe(BASE_KIND)
    expect(goalKind('couch-to-moon')).toBeUndefined()
  })

  it('states body-composition rates as signed % of body weight per week', () => {
    const rate = (id: string) => BODY_KINDS.find((kind) => kind.id === id)?.rate
    // Part A §1: lose 0.5 (0.25-1.0), gain 0.25-0.5, recomp 0 +/- 0.25.
    expect(rate('lose')).toEqual({ min: -1, max: -0.25, default: -0.5 })
    expect(rate('gain')).toEqual({ min: 0.25, max: 0.5, default: 0.25 })
    expect(rate('recomp')).toEqual({ min: -0.25, max: 0.25, default: 0 })
    expect(rate('maintain')).toEqual({ min: -0.25, max: 0.25, default: 0 })
    for (const kind of BODY_KINDS) {
      expect(kind.rate.min).toBeLessThanOrEqual(kind.rate.default)
      expect(kind.rate.default).toBeLessThanOrEqual(kind.rate.max)
    }
    // Protein is higher only in a deficit.
    expect(BODY_KINDS.map((kind) => kind.proteinGPerKg)).toEqual([1.9, 1.6, 1.6, 1.6])
  })

  it('keeps the base ceiling a preference with the agreed default and limit', () => {
    expect(BASE_KIND.ceilingMiles).toEqual({ default: 25, max: 35 })
    expect(BASE_KIND.easyShare).toEqual({ min: 0.75, max: 0.9, default: 0.8 })
  })

  it('declares only what the evidence gives for an event, and null for the rest', () => {
    const event = (id: string) => EVENT_KINDS.find((kind) => kind.id === id)
    expect(event('5k')?.taperDays).toEqual({ min: 7, max: 10 })
    expect(event('half')?.taperDays).toEqual({ min: 10, max: 14 })
    expect(event('tri-olympic')?.taperDays).toEqual({ min: 10, max: 14 })
    expect(event('marathon')?.taperDays).toEqual({ min: 14, max: 21 })
    expect(event('ironman')?.taperDays).toEqual({ min: 14, max: 21 })
    // Part A names no taper for a sprint triathlon or an ultra.
    expect(event('tri-sprint')?.taperDays).toBeNull()
    expect(event('ultra')?.taperDays).toBeNull()
    // A minimum peak long run exists for the marathon alone.
    expect(
      EVENT_KINDS.filter((kind) => kind.minPeakLongKm !== null).map((kind) => kind.id),
    ).toEqual(['marathon'])
    expect(event('marathon')?.minPeakLongKm).toBe(32)
    expect(event('ultra')?.requires).toBe('marathon-base')
    // Running events grow the long run by the 110% rule; a triathlon has no rule yet.
    expect(event('10k')?.leadTime).toBe('long-run-110')
    expect(event('tri-703')?.leadTime).toBeNull()
  })

  it('declares a cycling and a swim event with no invented rule (step 10c)', () => {
    const cycling = EVENT_KINDS.find((kind) => kind.id === 'cycling-event')
    const swim = EVENT_KINDS.find((kind) => kind.id === 'swim-event')
    expect(cycling).toMatchObject({ family: 'event', name: 'Cycling event', sport: 'ride' })
    expect(swim).toMatchObject({ family: 'event', name: 'Swim event', sport: 'swim' })
    for (const kind of [cycling, swim]) {
      // Part A names these kinds and gives no number for them: everything is unknown.
      expect(kind).toMatchObject({
        distanceKm: null,
        taperDays: null,
        minPeakLongKm: null,
        leadTime: null,
        requires: null,
      })
      // Nothing here may claim tested or observed evidence.
      expect(kind?.citations.map((citation) => citation.tag)).toEqual(['F', 'H'])
      expect(kind?.citations[0]?.text).toMatch(/unknown/)
      // The strength dose is carried over, not claimed as tested for this sport.
      expect(kind?.citations[1]?.text).not.toMatch(/tested|proven|shown/)
      expect(new Set(kind?.citations.map((citation) => citation.text)).size).toBe(2)
    }
  })

  it('never drops strength to zero in any phase', () => {
    for (const kind of EVENT_KINDS) expect(kind.strength).toBe(STRENGTH_BY_PHASE)
    expect(STRENGTH_BY_PHASE).toEqual({
      base: { min: 2, max: 3 },
      build: { min: 2, max: 3 },
      peak: { min: 1, max: 1 },
      taper: { min: 1, max: 1 },
    })
    for (const phase of Object.values(STRENGTH_BY_PHASE)) expect(phase.min).toBeGreaterThan(0)
  })
})
