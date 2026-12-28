import { exerciseById, MUSCLES, NO_FILTERS } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { blankForm, ownExercises, saveCustom } from '../plan/custom-exercise-model.ts'
import { history, newId, onDb } from '../train/train-fixtures.ts'
import {
  chooseChip,
  exerciseList,
  loggedExerciseIds,
  PICKER_LIMIT,
  pickerList,
  toggleTick,
} from './exercises-model.ts'

function withCustom(name: string) {
  const { engine } = onDb()
  const saved = saveCustom(
    engine,
    { ...blankForm(), name, equipment: 'machine', primary: ['quads'] },
    null,
    { newId },
  )
  if (saved.status !== 'saved') throw new Error('not saved')
  return { own: ownExercises(engine.view()), id: saved.id }
}

describe('exercises list model (P5)', () => {
  it('a short query puts the staple lift first, and an exercise you logged before it', () => {
    const { engine } = onDb()
    const bench = (used: ReadonlySet<string>) =>
      pickerList([], { text: 'bench', filters: NO_FILTERS }, undefined, used).rows[0]?.id
    expect(loggedExerciseIds(engine.view()).size).toBe(0)
    expect(bench(new Set())).toBe('Barbell_Bench_Press_-_Medium_Grip')
    history(engine, null, [{ exerciseId: 'Bench_Dips', kg: 0, reps: 10 }])
    const used = loggedExerciseIds(engine.view())
    expect([...used]).toEqual(['Bench_Dips'])
    expect(bench(used)).toBe('Bench_Dips')
  })

  it('own exercises come first and a row reads primary muscle · equipment with a Yours tag', () => {
    const { own, id } = withCustom('Zz Belt Squat')
    const all = exerciseList(own, { text: '', filters: NO_FILTERS })
    expect(all.rows[0]).toEqual({
      id,
      name: 'Zz Belt Squat',
      detail: 'Quads · Machine',
      tag: 'Yours',
    })
    expect(all.rows.length).toBeGreaterThan(600)
    const squats = exerciseList(own, { text: 'squat', filters: NO_FILTERS })
    expect(squats.rows[0]?.id).toBe(id)
    expect(squats.rows.find((r) => r.id === 'Barbell_Full_Squat')).toEqual({
      id: 'Barbell_Full_Squat',
      name: 'Barbell Full Squat',
      detail: 'Quads · Barbell',
      tag: null,
    })
    expect(squats.noMatch).toBeNull()
  })

  it('no match says so and offers up to five close matches, none for nonsense', () => {
    const typo = exerciseList([], { text: 'zottman curlz press', filters: NO_FILTERS })
    expect(typo.rows).toEqual([])
    expect(typo.noMatch).toBe("No exercise matches 'zottman curlz press'")
    const near = exerciseList([], { text: 'benchpres declinee', filters: NO_FILTERS })
    expect(near.didYouMean.length).toBeLessThanOrEqual(5)
    const nonsense = exerciseList([], { text: 'qwxzv', filters: NO_FILTERS })
    expect(nonsense.noMatch).toBe("No exercise matches 'qwxzv'")
    expect(nonsense.didYouMean).toEqual([])
  })

  it('similar exercises never repeat a result', () => {
    const list = exerciseList([], { text: 'hammer curl', filters: NO_FILTERS })
    expect(list.rows.length).toBeGreaterThan(0)
    const shown = new Set(list.rows.map((r) => r.id))
    for (const row of list.similar) expect(shown.has(row.id)).toBe(false)
    expect(list.similar.length).toBeLessThanOrEqual(5)
    expect(exerciseList([], { text: '', filters: NO_FILTERS }).similar).toEqual([])
  })

  it('muscle chips are All and the 17 muscles; equipment chips only list what is left', () => {
    const list = exerciseList([], { text: '', filters: NO_FILTERS })
    expect(list.chips.muscle).toEqual([null, ...MUSCLES])
    const neck = exerciseList([], { text: '', filters: { ...NO_FILTERS, muscle: 'neck' } })
    expect(neck.rows.every((r) => r.detail.startsWith('Neck'))).toBe(true)
    for (const equipment of neck.chips.equipment)
      expect(neck.rows.some((r) => r.detail.endsWith(equipment.label))).toBe(true)
  })

  it('choosing a chosen chip clears it, and All clears the muscle', () => {
    let filters = chooseChip(NO_FILTERS, 'muscle', 'chest')
    filters = chooseChip(filters, 'equipment', 'dumbbell')
    expect(filters).toEqual({ muscle: 'chest', equipment: 'dumbbell', mechanic: null })
    expect(chooseChip(filters, 'equipment', 'dumbbell').equipment).toBeNull()
    expect(chooseChip(filters, 'muscle', null).muscle).toBeNull()
    expect(chooseChip(filters, 'muscle', 'chest').muscle).toBeNull()
  })

  it('picker mode is the same ranked list with chips and did you mean, capped with a count of the rest', () => {
    const { own, id } = withCustom('Zz Belt Squat')
    const query = { text: 'squat', filters: NO_FILTERS }
    const full = exerciseList(own, query)
    const picker = pickerList(own, query)
    expect(picker.rows).toEqual(full.rows.slice(0, PICKER_LIMIT))
    expect(picker.rows[0]?.id).toBe(id)
    expect(picker.hidden).toBe(Math.max(0, full.rows.length - PICKER_LIMIT))
    expect(picker.chips).toEqual(full.chips)
    const everything = pickerList(own, { text: '', filters: NO_FILTERS })
    expect(everything.rows).toHaveLength(PICKER_LIMIT)
    expect(everything.hidden).toBe(
      exerciseList(own, { text: '', filters: NO_FILTERS }).rows.length - PICKER_LIMIT,
    )
    const typo = pickerList([], { text: 'qwxzv', filters: NO_FILTERS })
    expect(typo).toMatchObject({ rows: [], hidden: 0, noMatch: "No exercise matches 'qwxzv'" })
  })

  it('picker mode can leave one exercise out (the one being swapped away)', () => {
    const { own, id } = withCustom('Zz Belt Squat')
    const query = { text: 'belt squat', filters: NO_FILTERS }
    expect(pickerList(own, query).rows.map((r) => r.id)).toContain(id)
    expect(pickerList(own, query, id).rows.map((r) => r.id)).not.toContain(id)
  })

  it('picker mode leaves out a catalogue exercise being swapped away, in every list it shows', () => {
    const id = 'Barbell_Bench_Press_-_Medium_Grip'
    const name = exerciseById(id)?.name ?? ''
    const ids = (list: ReturnType<typeof pickerList>) =>
      [...list.rows, ...list.didYouMean, ...list.similar].map((r) => r.id)
    const byName = { text: name, filters: NO_FILTERS }
    const typo = { text: name.replace('Bench', 'Bnech'), filters: NO_FILTERS }
    const everything = { text: '', filters: NO_FILTERS }
    expect(ids(pickerList([], byName))).toContain(id)
    expect(ids(pickerList([], typo))).toContain(id)
    expect(ids(pickerList([], byName, id))).not.toContain(id)
    expect(ids(pickerList([], typo, id))).not.toContain(id)
    const all = pickerList([], everything)
    const without = pickerList([], everything, id)
    expect(without.rows.length + without.hidden).toBe(all.rows.length + all.hidden - 1)
  })

  it('ticks keep the order they were made in, and a second tap takes one off', () => {
    const ticked = ['c', 'a', 'b'].reduce<readonly string[]>(toggleTick, [])
    expect(ticked).toEqual(['c', 'a', 'b'])
    expect(toggleTick(ticked, 'a')).toEqual(['c', 'b'])
    expect(toggleTick(toggleTick(ticked, 'a'), 'a')).toEqual(['c', 'b', 'a'])
  })
})
