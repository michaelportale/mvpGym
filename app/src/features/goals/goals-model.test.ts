import { settingsRow, targetsFromRows } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { onDb as bare, newId, withSettings } from '../train/train-fixtures.ts'
import {
  addableKinds,
  applyTargets,
  blankGoal,
  checkGoal,
  checkProfile,
  deleteGoal,
  goalForm,
  goalLines,
  goalsOf,
  profileForm,
  rateChoices,
  rateWords,
  saveGoal,
  saveProfile,
  targetLines,
  todayGoalsLine,
} from './goals-model.ts'

const deps = { newId }
const onDb = () => withSettings(bare(), {})
// The fixture engine's clock reads 2026-12-05.
const TODAY = '2026-12-06'
const NOW = '2026-12-06T12:00:00.000+00:00'
const read = (engine: ReturnType<typeof onDb>['engine']) =>
  targetsFromRows(engine.view(), Date.parse(NOW), 0)

describe('goals model (step 4d)', () => {
  it('offers each body kind its own rates, in plain words', () => {
    expect(rateChoices('lose')).toEqual([-0.25, -0.5, -0.75, -1])
    expect(rateChoices('gain')).toEqual([0.25, 0.5])
    expect(rateChoices('recomp')).toEqual([-0.25, 0, 0.25])
    expect(rateChoices('maintain')).toEqual([0])
    expect(rateWords(-0.5)).toBe('Lose 0.5% of body weight a week')
    expect(rateWords(0.25)).toBe('Gain 0.25% of body weight a week')
    expect(rateWords(0)).toBe('Hold body weight')
    expect(blankGoal('lose')).toMatchObject({ kind: 'lose', rate: -0.5 })
    expect(blankGoal('base')).toMatchObject({ kind: 'base', ceilingMiles: 25 })
  })

  it('saves one goal of each family and lists them with what they mean', () => {
    const { engine } = onDb()
    expect(addableKinds(engine.view()).map((kind) => kind.id)).toContain('lose')
    const body = saveGoal(engine, blankGoal('lose'), null, deps)
    const base = saveGoal(engine, blankGoal('base'), null, deps)
    const race = saveGoal(
      engine,
      {
        ...blankGoal('marathon'),
        eventDate: '2027-04-18',
        name: ' Spring marathon ',
        primary: true,
      },
      null,
      deps,
    )
    expect([body.status, base.status, race.status]).toEqual(['saved', 'saved', 'saved'])
    expect(goalLines(engine.view(), TODAY)).toEqual([
      {
        id: race.status === 'saved' ? race.id : '',
        title: 'Spring marathon',
        detail: 'Marathon · 18 Apr 2027 · in 19 weeks',
        primary: true,
      },
      {
        id: body.status === 'saved' ? body.id : '',
        title: 'Lose fat',
        detail: 'Lose 0.5% of body weight a week',
        primary: false,
      },
      {
        id: base.status === 'saved' ? base.id : '',
        title: 'Conditioning base',
        detail: 'Up to 25 miles a week. A preference, not a safety limit.',
        primary: false,
      },
    ])
    // The body and base slots are taken; events stay on offer.
    const offered = addableKinds(engine.view()).map((kind) => kind.id)
    expect(offered).not.toContain('gain')
    expect(offered).not.toContain('base')
    expect(offered).toContain('10k')
  })

  it('edits a goal in place, including its kind within the family, and deletes it', () => {
    const { engine } = onDb()
    const saved = saveGoal(engine, blankGoal('lose'), null, deps)
    if (saved.status !== 'saved') throw new Error('goal')
    const [goal] = goalsOf(engine.view())
    if (!goal) throw new Error('no goal')
    expect(goalForm(goal)).toMatchObject({ kind: 'lose', rate: -0.5, primary: false })
    expect(
      saveGoal(engine, { ...goalForm(goal), kind: 'gain', rate: 0.25 }, saved.id, deps).status,
    ).toBe('saved')
    expect(goalsOf(engine.view())[0]).toMatchObject({ kind: 'gain', ratePctPerWeek: 0.25 })
    expect(deleteGoal(engine, saved.id).status).toBe('saved')
    expect(goalsOf(engine.view())).toEqual([])
  })

  it('an event needs a real date; a second body goal is refused in words', () => {
    const { engine } = onDb()
    expect(checkGoal({ ...blankGoal('10k'), eventDate: '' })).toEqual({
      eventDate: 'Enter the date as YYYY-MM-DD.',
    })
    expect(checkGoal({ ...blankGoal('10k'), eventDate: '2027-02-30' })).toEqual({
      eventDate: 'Enter the date as YYYY-MM-DD.',
    })
    expect(checkGoal({ ...blankGoal('10k'), eventDate: '2027-02-07' })).toEqual({})
    expect(
      checkGoal({ ...blankGoal('10k'), eventDate: '2027-02-07', name: 'x'.repeat(81) }),
    ).toEqual({ name: 'Keep the name to 80 characters.' })
    expect(saveGoal(engine, { ...blankGoal('10k'), eventDate: 'soon' }, null, deps).status).toBe(
      'invalid',
    )
    saveGoal(engine, blankGoal('lose'), null, deps)
    expect(saveGoal(engine, blankGoal('gain'), null, deps)).toEqual({
      status: 'refused',
      reason: 'You already have a goal of that kind. Edit that one instead.',
    })
  })

  it('reads and saves the profile, refusing values that cannot be right', () => {
    const { engine } = onDb()
    expect(profileForm(engine.view())).toEqual({
      sex: null,
      birthYear: '',
      heightCm: '',
      maxHr: '',
      injuryLast12Months: null,
      restartingRunning: null,
    })
    const form = {
      sex: 'female' as const,
      birthYear: '1996',
      heightCm: '165.5',
      maxHr: '',
      injuryLast12Months: false,
      restartingRunning: true,
    }
    expect(checkProfile({ ...form, birthYear: '2030' }, TODAY)).toEqual({
      birthYear: 'Enter the year you were born.',
    })
    expect(checkProfile({ ...form, heightCm: '5.9' }, TODAY)).toEqual({
      heightCm: 'Enter your height in centimetres (100 to 250).',
    })
    expect(checkProfile({ ...form, maxHr: '300' }, TODAY)).toEqual({
      maxHr: 'Enter a measured maximum between 100 and 230, or leave it blank.',
    })
    expect(saveProfile(engine, form, TODAY).status).toBe('saved')
    expect(settingsRow.parse(engine.view().list('settings')[0]).profile).toEqual({
      sex: 'female',
      birthYear: 1996,
      heightCm: 165.5,
      maxHr: null,
      injuryLast12Months: false,
      restartingRunning: true,
    })
    expect(profileForm(engine.view())).toEqual(form)
  })

  it('shows the targets with their band, and what is missing when there are none', () => {
    const { engine } = onDb()
    expect(todayGoalsLine(engine.view(), NOW)).toEqual({
      title: 'Goals',
      detail: 'Set a goal to get daily targets',
    })
    saveGoal(engine, blankGoal('lose'), null, deps)
    expect(targetLines(read(engine), 'kg')).toEqual({
      headline: null,
      lines: [],
      notes: ['An estimate needs your sex, birth year, height and a weigh-in.'],
    })
    expect(todayGoalsLine(engine.view(), NOW)).toEqual({
      title: 'Goals · Lose fat',
      detail: 'Add your details and a weigh-in to get targets',
    })

    saveProfile(
      engine,
      {
        sex: 'male',
        birthYear: '1996',
        heightCm: '180',
        maxHr: '',
        injuryLast12Months: null,
        restartingRunning: null,
      },
      TODAY,
    )
    engine.mutate('setWeighIn', {
      id: newId(),
      day: '2026-12-05',
      load: { value: 80, unit: 'kg' },
      measuredAt: '2026-12-05T07:00:00Z',
      source: 'manual',
    })
    const shown = targetLines(read(engine), 'kg')
    expect(shown.headline).toBe('1700 kcal a day')
    expect(shown.lines).toEqual([
      'Protein 152 g (1.9 g per kg)',
      'Carbohydrate 240 to 400 g on rest days, 400 to 560 g on training days',
      'Estimated spending 2140 kcal a day, likely 1710 to 2560',
      'Based on a weight of 80 kg (trend on 5 Dec 2026)',
      'Weekly change: not enough weigh-ins yet (needs two weeks)',
    ])
    expect(shown.notes[0]).toContain('starting estimate')
    expect(targetLines(read(engine), 'lb').lines[3]).toBe(
      'Based on a weight of 176.4 lb (trend on 5 Dec 2026)',
    )
    expect(todayGoalsLine(engine.view(), NOW)).toEqual({
      title: 'Goals · Lose fat',
      detail: '1700 kcal · 152 g protein · estimate, see Goals',
    })
  })

  it('copies the targets into the daily nutrition targets, keeping fibre', () => {
    const { engine } = onDb()
    const settingsId = String(engine.view().list('settings')[0]?.id)
    engine.mutate('updateSettings', {
      id: settingsId,
      patch: {
        nutritionTargets: {
          training: { kcal: 3000, proteinG: 100, fiberG: 30 },
          rest: { kcal: null, proteinG: null, fiberG: 25 },
        },
      },
    })
    expect(applyTargets(engine, read(engine)).status).toBe('refused')
    saveGoal(engine, blankGoal('lose'), null, deps)
    saveProfile(
      engine,
      {
        sex: 'male',
        birthYear: '1996',
        heightCm: '180',
        maxHr: '',
        injuryLast12Months: null,
        restartingRunning: null,
      },
      TODAY,
    )
    engine.mutate('setWeighIn', {
      id: newId(),
      day: '2026-12-05',
      load: { value: 80, unit: 'kg' },
      measuredAt: '2026-12-05T07:00:00Z',
      source: 'manual',
    })
    expect(applyTargets(engine, read(engine)).status).toBe('saved')
    expect(settingsRow.parse(engine.view().list('settings')[0]).nutritionTargets).toEqual({
      training: { kcal: 1700, proteinG: 152, fiberG: 30 },
      rest: { kcal: 1700, proteinG: 152, fiberG: 25 },
    })
  })
})
