import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import { defineMutation, MAX_REASON_LENGTH, mutationReason, trainingMutations } from './index.ts'

type TestContext = { userId: string }
type WrittenSet = { userId: string; reps: number; note: string }
type TestTransaction = { sets: WrittenSet[] }

const args = z.strictObject({
  set: z.strictObject({ reps: z.number().int().positive() }),
  note: z.string().default(''),
})

function fixtureMutation() {
  return defineMutation({
    name: 'fixtureMutation',
    scope: 'workouts:write',
    args,
    apply(tx: TestTransaction, input, ctx: TestContext) {
      expectTypeOf(input).toEqualTypeOf<{ set: { reps: number }; note: string }>()
      const row = { userId: ctx.userId, reps: input.set.reps, note: input.note }
      tx.sets.push(row)
      return row
    },
  })
}

describe('defineMutation', () => {
  it('applies parsed arguments with the caller transaction and context', () => {
    const mutation = fixtureMutation()
    const tx: TestTransaction = { sets: [] }
    const input: unknown = { set: { reps: 5 } }

    const result = mutation.run(tx, input, { userId: 'lifter' })

    expect(result).toEqual({ userId: 'lifter', reps: 5, note: '' })
    expect(tx.sets).toEqual([result])
    expectTypeOf(mutation.run).parameters.toEqualTypeOf<[TestTransaction, unknown, TestContext]>()
    expectTypeOf(result).toEqualTypeOf<WrittenSet>()
  })

  it.each([
    { label: 'unknown root keys', input: { set: { reps: 5 }, userId: 'extra' } },
    { label: 'invalid nested values', input: { set: { reps: '5' } } },
    { label: 'unknown nested keys', input: { set: { reps: 5, weight: 20 } } },
  ])('rejects $label before applying', ({ input }) => {
    const mutation = fixtureMutation()
    const tx: TestTransaction = { sets: [] }

    expect(() => mutation.run(tx, input, { userId: 'lifter' })).toThrow(z.ZodError)
    expect(tx.sets).toEqual([])
  })

  it('exposes its name, scope and original schema', () => {
    const mutation = fixtureMutation()

    expect(mutation.name).toBe('fixtureMutation')
    expect(mutation.scope).toBe('workouts:write')
    expect(mutation.args).toBe(args)
    expectTypeOf(mutation.name).toEqualTypeOf<'fixtureMutation'>()
    expectTypeOf(mutation.scope).toEqualTypeOf<'workouts:write'>()
    expectTypeOf(mutation.args).toEqualTypeOf<typeof args>()
  })

  it('omits defaulted properties from the required inputs in JSON Schema', () => {
    expect(fixtureMutation().inputSchema()).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        set: {
          type: 'object',
          additionalProperties: false,
          properties: { reps: { type: 'integer', exclusiveMinimum: 0 } },
          required: ['reps'],
        },
        note: { type: 'string', default: '' },
      },
      required: ['set'],
    })
  })
})

describe('mutationReason', () => {
  it('trims and bounds the reason by its trimmed length', () => {
    expect(mutationReason.parse('  Deload week  ')).toBe('Deload week')
    expect(mutationReason.parse(` ${'x'.repeat(MAX_REASON_LENGTH)} `)).toHaveLength(280)
    for (const bad of ['', '   ', 'x'.repeat(MAX_REASON_LENGTH + 1), 7, null])
      expect(mutationReason.safeParse(bad).success).toBe(false)
  })

  it('refuses control and format characters anywhere, and invisible-only text', () => {
    for (const bad of [
      '\u0000abc',
      'abc\u0000',
      'two\nlines',
      '\nled by a newline',
      'tab\there',
      'bell\u0007',
      'del\u007f',
      'bidi ‮override',
      'zero​width',
      '​​',
      '﻿bom',
      '　 ',
    ])
      expect(mutationReason.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    expect(mutationReason.parse('  Café: 5×5 deload, 🏋️ ok  ')).toBe('Café: 5×5 deload, 🏋️ ok')
  })

  it('never collides with a mutation argument, since it travels beside args', () => {
    for (const { args } of trainingMutations)
      expect(Object.keys(args.shape)).not.toContain('reason')
  })
})
