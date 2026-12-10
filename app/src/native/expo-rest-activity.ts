// Native adapter for rest-activity.ts (expo-widgets). The layout module is loaded on first use,
// so a build made before the widget extension was added still opens: the port then does nothing.
import { sizes, spacing } from '../theme/tokens.ts'
import type { RestActivityContent, RestActivityPort } from './rest-activity.ts'

/** The layout cannot read theme tokens from inside the widget extension, so they ride along. */
const LOOK = {
  gap: spacing.xs,
  pad: spacing.lg,
  timer: sizes.activityTimer,
  timerWide: sizes.activityTimerWide,
}

type Factory = typeof import('./rest-activity-layout.tsx').default

export function createExpoRestActivity(): RestActivityPort {
  let factory: Factory | null | undefined
  const load = async (): Promise<Factory | null> => {
    if (factory === undefined) {
      try {
        factory = (await import('./rest-activity-layout.tsx')).default
      } catch {
        factory = null
      }
    }
    return factory
  }
  return {
    async show(content: RestActivityContent, url: string) {
      const activities = await load()
      if (activities === null) return
      // Stale at the rest's end: the layout reads "Rest over" from then on, app running or not.
      const staleAt = content.status === 'resting' ? new Date(content.endsAtMs) : undefined
      const [current, ...extra] = activities.getInstances()
      for (const other of extra) await other.end('immediate')
      const props = { ...content, look: LOOK }
      if (current === undefined) activities.start(props, url, staleAt)
      else await current.update(props, staleAt)
    },
    async end() {
      const activities = await load()
      if (activities === null) return
      for (const activity of activities.getInstances()) await activity.end('immediate')
    },
  }
}
