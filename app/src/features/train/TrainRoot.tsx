import { useEffect } from 'react'
import { useHost, useView } from '../../app-context.tsx'
import { SessionScreen } from './SessionScreen.tsx'
import { StartScreen } from './StartScreen.tsx'
import { activeWorkoutId, forgetGoneWorkouts } from './session-model.ts'
import { useKeepAwake, useSessionStore } from './use-train.ts'

/** The Train tab: the open session when there is one (D22), otherwise the start screen. */
export function TrainRoot() {
  const view = useView()
  const host = useHost()
  const store = useSessionStore()
  const openId = activeWorkoutId(view)
  useKeepAwake(openId !== null)
  // A workout deleted elsewhere (another device, an agent, a history reset) leaves no local rows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-sweep whenever the view changes
  useEffect(() => forgetGoneWorkouts(host.engine, store), [view, host, store])
  return openId === null ? <StartScreen /> : <SessionScreen key={openId} workoutId={openId} />
}
