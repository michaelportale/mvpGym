import { useView } from '../../app-context.tsx'
import { SessionScreen } from './SessionScreen.tsx'
import { StartScreen } from './StartScreen.tsx'
import { activeWorkoutId } from './session-model.ts'
import { useKeepAwake } from './use-train.ts'

/** The Train tab: the open session when there is one (D22), otherwise the start screen. */
export function TrainRoot() {
  const openId = activeWorkoutId(useView())
  useKeepAwake(openId !== null)
  return openId === null ? <StartScreen /> : <SessionScreen key={openId} workoutId={openId} />
}
