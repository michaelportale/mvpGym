// Native adapter for keep-awake.ts. Kept apart so Vitest never loads the native module.
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { createKeepAwake, type KeepAwake } from './keep-awake.ts'

const TAG = 'session'

export function createExpoKeepAwake(): KeepAwake {
  return createKeepAwake({
    activate: () => activateKeepAwakeAsync(TAG),
    deactivate: () => deactivateKeepAwake(TAG),
  })
}
