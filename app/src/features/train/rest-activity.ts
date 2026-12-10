// The rest Live Activity (step 9d, Part A §8 [F 10 + verify]): what it should show for the
// stored rest, and a small controller that sends a change once and never lets a native failure
// reach logging. It is display only. The rest notification remains the one rest-end alert; the
// activity only flips to
// "Rest over" when the system marks it stale at the deadline. Alerting from a notification
// instead of the activity departs from Apple's guidance on purpose: the app is not running at
// the deadline, and whether the flip is prompt on a real phone is still to be verified.
import type { Rest } from '@gym-next/core'
import { remainingMs } from '@gym-next/core'
import type { RestActivityContent, RestActivityPort } from '../../native/rest-activity.ts'
import { clockText } from './format.ts'
import type { AlertSession } from './rest-alerts.ts'

/** A tap on the activity opens the app on Train, which shows the open session. */
export const REST_ACTIVITY_URL = 'mvpgym://train'
export const isRestActivityUrl = (url: string | null | undefined): boolean =>
  url === REST_ACTIVITY_URL

/**
 * How long "Rest over" is worth showing. After that the activity is removed the next time the app
 * runs (it cannot remove it while suspended), and a launch never starts one for an old rest.
 */
export const REST_OVER_SHOWN_MS = 2 * 60_000

/**
 * What the activity shows: the open session's rest, running, paused or over. No rest, no open
 * session, or a rest that ended more than `REST_OVER_SHOWN_MS` ago, means no activity.
 */
export function restActivityContent(
  rest: Rest | null,
  session: AlertSession | null,
  nowMs: number,
): RestActivityContent | null {
  if (rest === null || session === null || rest.workoutId !== session.workoutId) return null
  const next = session.next === null ? 'Back to your workout' : `Next: ${session.next}`
  const left = remainingMs(rest, nowMs)
  if (rest.pausedRemainingMs !== null)
    return {
      status: 'paused',
      fromMs: nowMs,
      endsAtMs: nowMs + left,
      pausedText: clockText(Math.ceil(left / 1000) * 1000),
      next,
    }
  if (rest.deadlineMs !== null && nowMs - rest.deadlineMs >= REST_OVER_SHOWN_MS) return null
  if (rest.deadlineMs === null || left === 0)
    return { status: 'over', fromMs: nowMs, endsAtMs: nowMs, pausedText: '', next }
  return { status: 'resting', fromMs: nowMs, endsAtMs: rest.deadlineMs, pausedText: '', next }
}

/** Two contents that look the same on screen: the moment they were made does not count. */
const sameShown = (a: RestActivityContent | null, b: RestActivityContent | null): boolean => {
  if (a === null || b === null) return a === b
  if (a.status !== b.status || a.next !== b.next) return false
  if (a.status === 'resting') return a.endsAtMs === b.endsAtMs
  return a.pausedText === b.pausedText
}

export interface RestActivity {
  /** Make the activity match `content`; null removes it. Never throws. */
  sync(content: RestActivityContent | null): Promise<void>
}

export function createRestActivity(port: RestActivityPort): RestActivity {
  // `undefined`: not known yet, so the first sync always reaches the port (an activity left by
  // an earlier launch is updated or removed).
  let shown: RestActivityContent | null | undefined
  let queue: Promise<void> = Promise.resolve()
  return {
    sync(content) {
      queue = queue.then(async () => {
        if (shown !== undefined && sameShown(shown, content)) return
        try {
          if (content === null) await port.end()
          else await port.show(content, REST_ACTIVITY_URL)
          shown = content
        } catch {
          // Unknown again: the next sync retries. The workout never waits on this.
          shown = undefined
        }
      })
      return queue
    },
  }
}
