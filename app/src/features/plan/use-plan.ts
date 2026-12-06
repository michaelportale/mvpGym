// Small hooks shared by the Plan screens.
import { useState } from 'react'
import { useAnnouncer, useHaptics } from '../../app-context.tsx'
import { deviceNow } from '../train/clock.ts'
import type { ScheduleCtx } from './schedule-model.ts'

/** Now and today on the device clock, read at each call. */
export function scheduleCtx(): ScheduleCtx {
  const nowIso = deviceNow()
  return { nowIso, today: nowIso.slice(0, 10) }
}

type Outcome = { status: string; reason?: string; message?: string }

/**
 * Reports a write's outcome: a refusal or failure is shown and announced once (with the
 * write-failed haptic for a failure); success clears the message. Returns true on success.
 */
export function useWriteFeedback(): {
  error: string | null
  report: (outcome: Outcome, success?: string) => boolean
  clear: () => void
  /** Shows (or clears) a message that was already announced elsewhere. */
  show: (message: string | null) => void
} {
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const [error, setError] = useState<string | null>(null)
  function report(outcome: Outcome, success?: string): boolean {
    if (outcome.status === 'saved' || outcome.status === 'unchanged') {
      setError(null)
      if (success !== undefined) announcer.success(success)
      return true
    }
    const message = outcome.reason ?? outcome.message ?? 'Could not save on this phone. Try again.'
    if (outcome.status === 'failed') haptics.play('write-failed')
    setError(message)
    announcer.failure(message)
    return false
  }
  return { error, report, clear: () => setError(null), show: setError }
}
