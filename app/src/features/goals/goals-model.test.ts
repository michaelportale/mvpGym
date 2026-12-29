import { settingsRow, targetsFromRows } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { onDb as bare, newId, withSettings } from '../train/train-fixtures.ts'
import {
  addableKinds,
  applyTargets,
  blankGoal,
  checkGoal,
  checkProfile,
  copiedTargetNote,
  deleteGoal,
  goalForm,
  goalLines,
  goalsOf,
  needsBodyGoal,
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
    expect(addableKinds(engine.view(), TODAY).map((kind) => kind.id)).toContain('lose')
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
    const offered = addableKinds(engine.view(), TODAY).map((kind) => kind.id)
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

  it('an edit sends only what changed, so a stale screen cannot take the main-goal flag back', () => {
    const { engine } = onDb()
    const first = saveGoal(
      engine,
      { ...blankGoal('10k'), eventDate: '2027-02-07', primary: true },
      null,
      deps,
    )
    const second = saveGoal(engine, { ...blankGoal('half'), eventDate: '2027-03-07' }, null, deps)
    if (first.status !== 'saved' || second.status !== 'saved') throw new Error('goals')
    const find = (id: string) => goalsOf(engine.view()).find((goal) => goal.id === id)
    // This screen opened while the first goal was the main one.
    const stale = goalForm(find(first.id) as NonNullable<ReturnType<typeof find>>)
    // Meanwhile the second goal became the main one (here, or on another device).
    engine.mutate('updateGoal', { id: second.id, patch: { primary: true } })
    expect(find(first.id)?.primary).toBe(false)
    expect(saveGoal(engine, { ...stale, name: 'Winter 10K' }, first.id, deps, stale).status).toBe(
      'saved',
    )
    expect(find(first.id)).toMatchObject({ name: 'Winter 10K', primary: false })
    expect(find(second.id)?.primary).toBe(true)
    // Saving with nothing changed writes nothing.
    const queued = engine.pending().length
    const same = goalForm(find(first.id) as NonNullable<ReturnType<typeof find>>)
    expect(saveGoal(engine, same, first.id, deps, same).status).toBe('saved')
    expect(engine.pending().length).toBe(queued)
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
      noLossTargets: false,
    })
    const form = {
      sex: 'female' as const,
      birthYear: '1996',
      heightCm: '165.5',
      maxHr: '',
      injuryLast12Months: false,
      restartingRunning: true,
      noLossTargets: false,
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
    expect(saveProfile(engine, form, TODAY, profileForm(engine.view())).status).toBe('saved')
    expect(settingsRow.parse(engine.view().list('settings')[0]).profile).toEqual({
      sex: 'female',
      birthYear: 1996,
      heightCm: 165.5,
      maxHr: null,
      injuryLast12Months: false,
      restartingRunning: true,
    })
    expect(profileForm(engine.view())).toEqual(form)

    // A screen opened earlier keeps an answer given since: only the fields it changed are sent.
    const opened = profileForm(engine.view())
    const settingsId = String(engine.view().list('settings')[0]?.id)
    const stored = settingsRow.parse(engine.view().list('settings')[0]).profile
    engine.mutate('updateSettings', {
      id: settingsId,
      patch: { profile: { ...stored, maxHr: 188 } },
    })
    expect(saveProfile(engine, { ...opened, heightCm: '166' }, TODAY, opened).status).toBe('saved')
    expect(settingsRow.parse(engine.view().list('settings')[0]).profile).toMatchObject({
      heightCm: 166,
      maxHr: 188,
      sex: 'female',
    })
  })

  it('turning off weight-loss targets refuses the goal, says why and offers no numbers', () => {
    const { engine } = onDb()
    const opened = profileForm(engine.view())
    const answers = { ...opened, sex: 'male' as const, birthYear: '1990', heightCm: '180' }
    saveProfile(engine, answers, TODAY, opened)
    engine.mutate('setWeighIn', {
      id: newId(),
      day: '2026-12-05',
      load: { value: 80, unit: 'kg' },
      measuredAt: '2026-12-05T07:00:00Z',
      source: 'manual',
    })
    const saved = saveGoal(engine, blankGoal('lose'), null, deps)
    expect(saved.status).toBe('saved')
    expect(targetLines(read(engine), 'kg').headline).not.toBeNull()

    const before = profileForm(engine.view())
    saveProfile(engine, { ...before, noLossTargets: true }, TODAY, before)
    expect(profileForm(engine.view())).toEqual({ ...before, noLossTargets: true })
    const off = 'Weight-loss targets are turned off in About you.'
    expect(targetLines(read(engine), 'kg').headline).toBeNull()
    expect(targetLines(read(engine), 'kg').notes).toContain(off)
    expect(applyTargets(engine, read(engine)).status).toBe('refused')
    // Calories copied into Nutrition before are the owner's to clear, so say that they are there.
    expect(copiedTargetNote(engine.view(), read(engine))).toBeNull()
    const id = String(engine.view().list('settings')[0]?.id)
    const target = { id, dayType: 'rest', field: 'kcal', value: 1340 }
    engine.mutate('setNutritionTarget', target)
    expect(copiedTargetNote(engine.view(), read(engine))).toBe(
      'Nutrition still has a target of 1340 kcal. If it was for losing weight, clear it there.',
    )
    const now = read(engine)
    const low = { ...now, energy: { ...now.energy, refused: 'low_estimate' as const } }
    expect(copiedTargetNote(engine.view(), low)).toBeNull()
    expect(todayGoalsLine(engine.view(), NOW).detail).toBe('No calorie target, see Goals')

    // The goal stays, but nothing presents it as something to do.
    expect(goalLines(engine.view(), TODAY)[0]?.detail).toBe(`Paused. ${off}`)
    if (saved.status === 'saved') deleteGoal(engine, saved.id)
    expect(addableKinds(engine.view(), TODAY)[0]?.id).toBe('maintain')
    expect(saveGoal(engine, blankGoal('lose'), null, deps)).toEqual({
      status: 'refused',
      reason: off,
    })
  })

  it('shows the targets with their band, and what is missing when there are none', () => {
    const { engine } = onDb()
    // Until a body goal is chosen, the goal is to hold weight.
    expect(todayGoalsLine(engine.view(), NOW)).toEqual({
      title: 'Goals · Maintain',
      detail: 'Add your details and a weigh-in to get targets',
    })
    expect(needsBodyGoal(engine.view())).toBe(true)
    saveGoal(engine, blankGoal('lose'), null, deps)
    expect(needsBodyGoal(engine.view())).toBe(false)
    expect(targetLines(read(engine), 'kg')).toEqual({
      headline: null,
      lines: [],
      notes: [
        'An estimate needs your sex, birth year, height and a weigh-in from the last 60 days.',
      ],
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
        noLossTargets: false,
      },
      TODAY,
      profileForm(engine.view()),
    )
    engine.mutate('setWeighIn', {
      id: newId(),
      day: '2026-12-05',
      load: { value: 80, unit: 'kg' },
      measuredAt: '2026-12-05T07:00:00Z',
      source: 'manual',
    })
    const shown = targetLines(read(engine), 'kg')
    expect(shown.headline).toBe('1710 kcal a day')
    expect(shown.lines).toEqual([
      'Protein 152 g (1.9 g per kg)',
      'Carbohydrate at least 190 g on training days',
      'Estimated spending 2140 kcal a day, likely 1710 to 2560',
      'Based on a weight of 80 kg (7-day average to 5 Dec 2026)',
      'Weekly change: not enough weigh-ins yet (two in each of two weeks)',
    ])
    expect(shown.notes[0]).toContain('starting estimate')
    expect(targetLines(read(engine), 'lb').lines[3]).toBe(
      'Based on a weight of 176.4 lb (7-day average to 5 Dec 2026)',
    )
    expect(todayGoalsLine(engine.view(), NOW)).toEqual({
      title: 'Goals · Lose fat',
      detail: '1710 kcal · 152 g protein · estimate, see Goals',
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
        noLossTargets: false,
      },
      TODAY,
      profileForm(engine.view()),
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
      training: { kcal: 1710, proteinG: 152, fiberG: 30 },
      rest: { kcal: 1710, proteinG: 152, fiberG: 25 },
    })
  })
})
