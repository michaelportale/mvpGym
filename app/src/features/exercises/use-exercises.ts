// Hooks shared by the Exercises screens.
import { createAppStills } from '../../platform.ts'
import type { Stills } from './stills-model.ts'

let stills: Stills | null = null

/** The one stills cache over the phone's file system (D9). */
export function useStills(): Stills {
  stills ??= createAppStills()
  return stills
}
