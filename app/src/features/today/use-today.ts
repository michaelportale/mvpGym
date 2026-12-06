// Hooks shared by the Today screens.
import { useNow } from '../../app-context.tsx'
import { deviceNow } from '../train/clock.ts'

/** The current device time and local date; re-read each minute so "today" rolls over. */
export function useHomeCtx(): { nowIso: string; today: string } {
  useNow(60_000)
  const nowIso = deviceNow()
  return { nowIso, today: nowIso.slice(0, 10) }
}
