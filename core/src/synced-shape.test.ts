import { expect, it } from 'vitest'
import { z } from 'zod'
import { TABLE_ROWS } from './sync-wire.ts'

type Json = { [key: string]: unknown }
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null

/** Every field path below `schema`, such as `reps.min`. */
function paths(schema: unknown, root: Json, at = ''): string[] {
  if (!isObject(schema)) return []
  if (typeof schema.$ref === 'string') {
    const target = schema.$ref
      .replace(/^#\/?/, '')
      .split('/')
      .reduce<unknown>((value, key) => (key && isObject(value) ? value[key] : value), root)
    return paths(target, root, at)
  }
  const own = Object.entries(isObject(schema.properties) ? schema.properties : {}).flatMap(
    ([key, value]) => [`${at}${key}`, ...paths(value, root, `${at}${key}.`)],
  )
  const options = ['anyOf', 'oneOf', 'allOf'].flatMap((key) =>
    Array.isArray(schema[key]) ? schema[key] : [],
  )
  const inner = [...options, schema.items, schema.additionalProperties]
  return [...own, ...inner.flatMap((value) => paths(value, root, at))]
}

/** Edits of these tables replace the whole row, so their own fields are at risk too. */
const WRITTEN_WHOLE = ['weigh_ins', 'nutrition_days']

/**
 * An older app leaves out the fields it does not know (tolerant-page.ts), and then writes a whole
 * nested object back when the user edits any part of it. A field added inside one is therefore
 * erased on the server by the next edit from an old phone, without an error. New data goes in a
 * new top-level field instead. If this list has to grow, the server may only start storing the
 * new field once every phone has a build that knows it.
 */
it('no field is added where an edit from an older app would erase it', () => {
  const atRisk = Object.entries(TABLE_ROWS).flatMap(([table, schema]) => {
    const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json
    return [...new Set(paths(json, json))]
      .filter((path) => path.includes('.') || WRITTEN_WHOLE.includes(table))
      .map((path) => `${table}.${path}`)
  })
  expect(atRisk).toContain('routine_items.reps.min')
  expect(atRisk).toContain('weigh_ins.day')
  expect(atRisk.sort()).toMatchSnapshot()
})
