import { describe, expect, it } from 'vitest'
import { estimate1RM } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { defaultStep } from './increments.ts'
import * as core from './index.ts'
import { checkSet } from './plausibility.ts'
import { restSecondsFor } from './rest-timer.ts'
import type { RoutineItem } from './routine.ts'
import {
  APPROVED_SOURCES,
  PLAIN_LABELS,
  REGISTER,
  RULE_IDS,
  type RuleId,
  ruleValue,
  whyThis,
} from './science.ts'
import { recommendNextTime } from './suggestions.ts'
import { stubRegister } from './testing/register.ts'
import { warmupRamp } from './warmup.ts'
import type { Workout } from './workout.ts'

const CLOSING = 'General training information, not medical advice.'

describe('science register', () => {
  it('every RuleId has a complete entry', () => {
    expect(Object.keys(REGISTER).sort()).toEqual([...RULE_IDS].sort())
    for (const id of RULE_IDS) {
      const entry = REGISTER[id]
      expect(entry.claim.trim(), id).not.toBe('')
      expect(entry.reason.trim(), id).not.toBe('')
      expect(entry.inference.trim(), id).not.toBe('')
      expect(entry.strength, id).toBeTruthy()
      expect(entry.readingDepth, id).toBeTruthy()
      expect(entry.population === null || entry.population.trim() !== '', id).toBe(true)
      for (const value of Object.values(entry.values)) expect(Number.isFinite(value), id).toBe(true)
    }
  })

  it('every number in an entry values appears in its claim text', () => {
    for (const id of RULE_IDS) {
      const { claim, values } = REGISTER[id]
      for (const [key, value] of Object.entries(values)) {
        const literal = String(value).replace('.', '\\.')
        const pattern = new RegExp(`(?<![\\d.])${literal}(?![\\d]|\\.\\d)`)
        expect(pattern.test(claim), `${id}.${key}=${value} missing from claim`).toBe(true)
      }
    }
  })

  it('cited entries use only the approved source list and uncited ones carry a plain label', () => {
    // No source has been entered by the owner yet, so nothing may be cited.
    const pendingCitation: RuleId[] = ['warmup-loads', 'warmup-volume', 'effort-proximity']
    for (const id of RULE_IDS) {
      const entry = REGISTER[id]
      if (entry.source !== null) {
        expect(APPROVED_SOURCES, id).toContain(entry.source)
        continue
      }
      if (pendingCitation.includes(id)) {
        expect(entry.label, id).toBeNull()
        expect(['limited', 'exploratory'], id).toContain(entry.strength)
      } else {
        expect(PLAIN_LABELS, id).toContain(entry.label)
      }
    }
    expect(REGISTER['warmup-loads'].strength).toBe('limited')
    expect(REGISTER['effort-proximity'].strength).toBe('exploratory')
  })

  it('whyThis hides an unknown population', () => {
    const unknown = whyThis('rest-defaults', {
      ...REGISTER,
      'rest-defaults': { ...REGISTER['rest-defaults'], population: null },
    })
    expect(unknown.population).toBeNull()
    expect(JSON.stringify(unknown)).not.toMatch(/TODO/i)
    const known = whyThis('rest-defaults', {
      ...REGISTER,
      'rest-defaults': { ...REGISTER['rest-defaults'], population: 'Trained adults' },
    })
    expect(known.population).toBe('Trained adults')
  })

  it('the closing line is always present', () => {
    for (const id of RULE_IDS) {
      const sheet = whyThis(id)
      expect(sheet.closing).toBe(CLOSING)
      expect(sheet.lines.at(-1)).toBe(CLOSING)
      expect(sheet.reason).toBe(REGISTER[id].reason)
      expect(sheet.sourceLine).toBe(REGISTER[id].source ?? REGISTER[id].label)
      expect(sheet.strength).toBe(REGISTER[id].strength)
    }
  })

  it('no weekly volume target is exported', () => {
    expect(REGISTER['weekly-volume'].values).toEqual({})
    const names = Object.keys(core)
    expect(names.filter((name) => /target/i.test(name) && /volume/i.test(name))).toEqual([])
  })

  it('ruleValue throws a RangeError for a missing key', () => {
    expect(ruleValue('e1rm-formula', 'maxReps')).toBe(12)
    expect(() => ruleValue('e1rm-formula', 'nope')).toThrow(RangeError)
  })
})

describe('warmupRamp, defaultStep, rest default, effort gate, plausibility and e1rm cap read their numbers from the register', () => {
  const exercise: Exercise = {
    id: 'bench',
    name: 'Bench',
    equipment: 'barbell',
    primary: ['chest'],
    secondary: [],
    mechanic: 'compound',
    loadKind: 'external',
    perSide: false,
    instructions: [],
    images: [],
    source: 'custom',
  }
  const at = (rir: number): Workout => ({
    id: 'w1',
    routineId: null,
    startedAt: '2026-01-01T10:00:00.000Z',
    endedAt: '2026-01-01T11:00:00.000Z',
    name: null,
    note: null,
    sets: [0, 1, 2].map((i) => ({
      id: `s${i}`,
      exerciseId: 'bench',
      kind: 'working',
      load: { value: 100, unit: 'kg' },
      reps: 5,
      rir: i === 2 ? rir : null,
      completedAt: '2026-01-01T10:30:00.000Z',
    })),
  })

  it('warmupRamp', () => {
    const load = { value: 100, unit: 'kg' as const }
    expect(warmupRamp(load, { step: 2.5, bar: null })[1]?.load.value).toBe(80)
    const register = stubRegister('warmup-loads', 'secondPercent', 70)
    expect(warmupRamp(load, { step: 2.5, bar: null, register })[1]?.load.value).toBe(70)
  })

  it('defaultStep', () => {
    expect(defaultStep(exercise, 'lb').value).toBe(5)
    expect(defaultStep(exercise, 'lb', stubRegister('load-increments', 'lbStep', 2.5)).value).toBe(
      2.5,
    )
  })

  it('rest default', () => {
    expect(restSecondsFor(null)).toBe(90)
    expect(restSecondsFor(null, [], stubRegister('rest-defaults', 'restSeconds', 60))).toBe(60)
  })

  it('effort gate', () => {
    const item: RoutineItem = {
      id: 'ri',
      exerciseId: 'bench',
      targetSets: 3,
      reps: { min: 5, max: 5 },
      targetRir: null,
      restSeconds: null,
      progression: { kind: 'linear', step: { value: 2.5, unit: 'kg' }, deload: null },
      note: null,
    }
    expect(recommendNextTime(item, exercise, [at(2)]).effort).toBe('passed')
    const register = stubRegister('effort-gate', 'minFinalRir', 3)
    expect(recommendNextTime(item, exercise, [at(2)], register).effort).toBe('held_low_rir')
  })

  it('e1rm cap', () => {
    expect(estimate1RM(100, 13)).toBeNull()
    const register = stubRegister('e1rm-formula', 'maxReps', 15)
    expect(estimate1RM(100, 13, null, { register })).not.toBeNull()
  })

  it('plausibility thresholds', () => {
    const history: Workout[] = [
      {
        id: 'w1',
        routineId: null,
        startedAt: '2026-01-01T10:00:00.000Z',
        endedAt: '2026-01-01T11:00:00.000Z',
        name: null,
        note: null,
        sets: [
          {
            id: 's1',
            exerciseId: 'bench',
            kind: 'working',
            load: { value: 100, unit: 'kg' },
            reps: 5,
            rir: null,
            completedAt: '2026-01-01T10:30:00.000Z',
          },
        ],
      },
    ]
    const entry = { exerciseId: 'bench', load: { value: 140, unit: 'kg' as const }, reps: 5 }
    const context = { prescribed: null, workouts: history }
    expect(checkSet(entry, context)).toEqual([])
    const register = stubRegister('plausibility-thresholds', 'loadJumpRatio', 1.2)
    expect(checkSet(entry, context, register)).toEqual(['load_jump'])
  })
})
