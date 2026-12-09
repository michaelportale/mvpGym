import { describe, expect, it } from 'vitest'
import { EQUIPMENT } from './exercise.ts'
import {
  MACHINE_MODELS,
  machineModelById,
  searchMachineModels,
  stationFieldsOf,
} from './machine-catalogue.ts'

const byId = (id: string) => {
  const model = machineModelById(id)
  if (model === undefined) throw new Error(`no model ${id}`)
  return model
}

describe('machine catalogue', () => {
  it('holds the 447 researched models under unique, stable ids', () => {
    expect(MACHINE_MODELS).toHaveLength(447)
    const ids = MACHINE_MODELS.map((model) => model.id)
    expect(new Set(ids).size).toBe(447)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*:[a-z0-9]+(-[a-z0-9]+)*$/)
    expect([...ids].sort()).toEqual(ids)
  })

  it('covers six makers plus one Cybex row, with every field in its set', () => {
    expect([...new Set(MACHINE_MODELS.map((model) => model.brand))].sort()).toEqual([
      'Cybex',
      'Hammer Strength',
      'Hoist',
      'Life Fitness',
      'Matrix',
      'Nautilus',
      'Precor',
    ])
    for (const model of MACHINE_MODELS) {
      expect(model.line).not.toBe('')
      expect(model.model).not.toBe('')
      expect(model.family).not.toBe('')
      expect(model.code === null || model.code.length > 0).toBe(true)
      expect(['linked', 'independent', 'unknown']).toContain(model.arms)
      expect(['stack', 'dualStack', 'plates', 'smith']).toContain(model.loadType)
      expect(['stack', 'stackPerArm', 'stackGeared', 'plates', 'platesAndBar']).toContain(
        model.labelMeans,
      )
    }
  })

  it('looks a model up by id, and an unknown id is undefined', () => {
    expect(byId('hammer-strength:il-tbr')).toMatchObject({
      brand: 'Hammer Strength',
      line: 'Plate Loaded',
      model: 'Plate-Loaded Iso-Lateral T-Bar Row',
      code: 'IL-TBR',
      family: 'row (t-bar)',
      arms: 'independent',
      loadType: 'plates',
      labelMeans: 'plates',
    })
    expect(machineModelById('rogue:monster-rack')).toBeUndefined()
  })

  it('a model fills in maker, model, kind and how its numbers are read', () => {
    // Plates on a lever machine are logged per side, as the owner already logs them.
    expect(stationFieldsOf(byId('hammer-strength:il-tbr'))).toEqual({
      maker: 'Hammer Strength',
      model: 'Plate-Loaded Iso-Lateral T-Bar Row (IL-TBR)',
      equipment: 'machine',
      loadConvention: 'perSide',
    })
    // One stack per arm: the number on each stack is one side.
    expect(stationFieldsOf(byId('hammer-strength:mtscp')).loadConvention).toBe('perSide')
    // One selectorized stack is a total.
    expect(stationFieldsOf(byId('life-fitness:op-le'))).toMatchObject({
      equipment: 'machine',
      loadConvention: 'total',
    })
    // Two stacks behind two handles: each handle reads its own stack.
    expect(stationFieldsOf(byId('life-fitness:lcm-cc'))).toMatchObject({
      equipment: 'cable',
      loadConvention: 'perHand',
    })
    // A Smith bar is loaded like a barbell and logged as one total, whatever it is built from.
    for (const id of ['hammer-strength:hssm', 'life-fitness:ssm', 'precor:dpl0802'])
      expect(stationFieldsOf(byId(id)).loadConvention).toBe('total')
    for (const model of MACHINE_MODELS) {
      const fields = stationFieldsOf(model)
      expect(EQUIPMENT).toContain(fields.equipment)
      expect(fields.model.length).toBeLessThanOrEqual(80)
      expect(fields.maker.length).toBeLessThanOrEqual(80)
    }
  })

  it('search needs every word, across maker, line, model, code and family', () => {
    const names = (query: string) => searchMachineModels(query).map((model) => model.id)
    expect(names('hammer t-bar')).toEqual(['hammer-strength:il-tbr', 'hammer-strength:pl-tbr-01'])
    expect(names('MTSCP')).toEqual(['hammer-strength:mtscp'])
    expect(names('  ')).toEqual([])
    expect(names('rogue')).toEqual([])
    expect(searchMachineModels('matrix', 5)).toHaveLength(5)
  })
})
