import { CATALOGUE } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { coreSmoke } from './core-smoke.ts'

describe('coreSmoke', () => {
  it('reads the catalogue, validates a display name and mints a uuidv7', () => {
    const smoke = coreSmoke()
    expect(smoke.catalogue).toBe(CATALOGUE.length)
    expect(smoke.catalogue).toBeGreaterThan(600)
    expect(smoke.displayNameOk).toBe(true)
    expect(smoke.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
  })
})
