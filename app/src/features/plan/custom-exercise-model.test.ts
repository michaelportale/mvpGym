import { NO_FILTERS } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { exerciseList } from '../exercises/exercises-model.ts'
import { history, newId, onDb, SQUAT } from '../train/train-fixtures.ts'
import {
  blankForm,
  type CustomForm,
  checkForm,
  deleteCustom,
  formOf,
  isFormEdited,
  ownExercises,
  saveCustom,
} from './custom-exercise-model.ts'
import { addExerciseItem, createRoutine, removeItem, routineOf } from './plan-model.ts'

const deps = { newId }
const form = (over: Partial<CustomForm> = {}): CustomForm => ({
  ...blankForm(),
  name: 'Belt Squat',
  equipment: 'machine',
  primary: ['quads'],
  ...over,
})

function created(engine: Parameters<typeof saveCustom>[0], f = form()): string {
  const result = saveCustom(engine, f, null, deps)
  if (result.status !== 'saved') throw new Error(JSON.stringify(result))
  return result.id
}

describe('custom exercise model (P4)', () => {
  it('refuses a blank name, a duplicate and no primary muscle, with sentences', () => {
    const { engine } = onDb()
    const view = engine.view()
    expect(checkForm(view, form({ name: '  ', primary: [] }), null)).toEqual({
      name: 'Enter a name.',
      primary: 'Pick at least one main muscle.',
    })
    expect(checkForm(view, form({ name: 'barbell  full squat' }), null)).toEqual({
      name: 'That name is already in your library.',
    })
    expect(checkForm(view, form({ name: 'x'.repeat(81) }), null)).toEqual({
      name: 'Keep the name to 80 characters.',
    })
    expect(saveCustom(engine, form({ name: '' }), null, deps).status).toBe('invalid')
    expect(engine.view().list('exercises')).toEqual([])
  })

  it('saves trimmed, drops a main muscle from the other list, and editing keeps its own name', () => {
    const { engine } = onDb()
    const id = created(
      engine,
      form({ name: ' Belt Squat ', secondary: ['quads', 'glutes'], steps: 'Brace\n\n Sit back ' }),
    )
    const own = ownExercises(engine.view())
    expect(own).toHaveLength(1)
    expect(own[0]).toMatchObject({
      id,
      name: 'Belt Squat',
      primary: ['quads'],
      secondary: ['glutes'],
      instructions: ['Brace', 'Sit back'],
      images: [],
    })
    const edited = { ...formOf(own[0] ?? never()), role: 'squat' as const }
    expect(checkForm(engine.view(), edited, id)).toEqual({})
    expect(saveCustom(engine, edited, id, deps).status).toBe('saved')
    expect(engine.pending().at(-1)?.args).toEqual({ id, patch: { role: 'squat' } })
  })

  it('is edited only when saving would store something else', () => {
    const blank = blankForm()
    expect(isFormEdited(blank, blankForm())).toBe(false)
    expect(isFormEdited(blank, { ...blank, name: '  ', steps: '\n ' })).toBe(false)
    expect(isFormEdited(blank, { ...blank, name: 'B' })).toBe(true)
    expect(isFormEdited(blank, { ...blank, primary: ['quads'] })).toBe(true)

    const opened = form({ secondary: ['glutes', 'calves'], steps: 'Brace\nSit back' })
    expect(isFormEdited(opened, { ...opened, name: ' Belt Squat ' })).toBe(false)
    expect(isFormEdited(opened, { ...opened, steps: 'Brace\n\nSit back\n' })).toBe(false)
    // Unticked and ticked again: the same muscles in another order.
    expect(isFormEdited(opened, { ...opened, secondary: ['calves', 'glutes'] })).toBe(false)
    // A main muscle never counts as another one too.
    expect(isFormEdited(opened, { ...opened, secondary: ['quads', 'glutes', 'calves'] })).toBe(
      false,
    )
    expect(isFormEdited(opened, { ...opened, secondary: ['glutes'] })).toBe(true)
    expect(isFormEdited(opened, { ...opened, steps: 'Sit back\nBrace' })).toBe(true)
    expect(isFormEdited(opened, { ...opened, perSide: true })).toBe(true)
    // The first main muscle leads: it is the one shown in lists.
    const two = form({ primary: ['quads', 'glutes'] })
    expect(isFormEdited(two, { ...two, primary: ['glutes', 'quads'] })).toBe(true)
  })

  it('delete shows the routine count sentence on in_use', () => {
    const { engine } = onDb()
    const id = created(engine)
    const r1 = createRoutine(engine, 'Legs', deps)
    const r2 = createRoutine(engine, 'Legs B', deps)
    if (r1.status !== 'saved' || r2.status !== 'saved') throw new Error('routine')
    addExerciseItem(engine, r1.id, id, 'kg', deps)
    addExerciseItem(engine, r2.id, id, 'kg', deps)
    expect(deleteCustom(engine, id)).toEqual({
      status: 'in_use',
      message: 'In 2 routines. Remove it from those routines first.',
    })
    for (const r of [r1.id, r2.id])
      for (const item of routineOf(engine.view(), r)?.items ?? []) removeItem(engine, item.id)
    history(engine, null, [{ exerciseId: id, kg: 40, reps: 10 }])
    expect(deleteCustom(engine, id).status).toBe('saved')
    expect(ownExercises(engine.view())).toEqual([])
  })

  it('custom exercise appears in search tagged Yours', () => {
    const { engine } = onDb()
    created(engine, form({ name: 'Squat Machine Deep' }))
    const hits = exerciseList(ownExercises(engine.view()), {
      text: 'squat',
      filters: NO_FILTERS,
    }).rows
    expect(hits[0]).toMatchObject({ name: 'Squat Machine Deep', tag: 'Yours' })
    expect(hits.find((h) => h.id === SQUAT)?.tag).toBeNull()
  })
})

function never(): never {
  throw new Error('missing')
}
