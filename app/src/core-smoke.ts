import { CATALOGUE, displayNameSchema, uuidv7 } from '@gym-next/core'
import { randomBytes } from './random.ts'

/** Exercises the parts of core most likely to break on Hermes: JSON import, Zod, id minting. */
export function coreSmoke(): { catalogue: number; displayNameOk: boolean; id: string } {
  return {
    catalogue: CATALOGUE.length,
    displayNameOk: displayNameSchema.safeParse('Test').success,
    id: uuidv7(Date.now(), randomBytes(10)),
  }
}
