// Small hooks shared by the Train screens.
import { uuidv7 } from '@gym-next/core'
import { useEffect, useState } from 'react'
import { useHost, useNow, useView } from '../../app-context.tsx'
import { createExpoKeepAwake } from '../../native/expo-keep-awake.ts'
import { useNav } from '../../nav/nav-context.ts'
import { randomBytes } from '../../random.ts'
import { accountFrom } from '../settings/account.ts'
import { deviceNow } from './clock.ts'
import { startEmpty, startFromRoutine } from './session-model.ts'

export const newRowId = (): string => uuidv7(Date.now(), randomBytes(10))

/** The settings unit loads are shown and entered in; kg until the settings row arrives. */
export function useUnit(): 'kg' | 'lb' {
  return accountFrom(useView().list('settings'))?.unit ?? 'kg'
}

/** Keeps the screen awake while `on` (a session is open), and releases it on unmount. */
export function useKeepAwake(on: boolean): void {
  const [keep] = useState(createExpoKeepAwake)
  useEffect(() => keep.set(on), [keep, on])
  useEffect(() => () => keep.set(false), [keep])
}

/** Start a session and show it: Train's root shows the open session (D22). */
export function useStartSession() {
  const host = useHost()
  const nav = useNav()
  const deps = { now: deviceNow, newId: newRowId }
  return {
    fromRoutine(routineId: string) {
      startFromRoutine(host.engine, routineId, deps)
      nav.switchTab('train')
    },
    empty() {
      startEmpty(host.engine, deps)
      nav.switchTab('train')
    },
  }
}

/** Elapsed ms since `startedAt`, refreshed every second. */
export function useElapsed(startedAt: string): number {
  return Math.max(0, useNow(1000) - Date.parse(startedAt))
}
