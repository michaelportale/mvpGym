import { useEffect } from 'react'
import { Linking } from 'react-native'
import { useAnnouncer } from '../../app-context.tsx'
import { appApi } from '../../platform.ts'
import { completeWhoopLink } from './whoop-model.ts'

/** States already sent to the server in this process (the launch URL is reported repeatedly). */
const handled = new Set<string>()

/**
 * Finishes a WHOOP connect when the callback page opens `mvpgym://whoop/complete?…`, whether the
 * link launched the app or arrived while it ran. Mounted once, by the Today WHOOP card (Today's
 * root stays mounted while signed in).
 */
export function useWhoopLinks(): void {
  const announcer = useAnnouncer()
  useEffect(() => {
    let live = true
    const handle = (url: string | null | undefined) => {
      void completeWhoopLink(appApi({ serverErrors: true }), url, handled).then((outcome) => {
        if (!live || outcome === null) return
        if (outcome.kind === 'done') announcer.success('WHOOP connected')
        else announcer.failure(outcome.message)
      })
    }
    void Linking.getInitialURL()
      .then(handle)
      .catch(() => {})
    const sub = Linking.addEventListener('url', ({ url }) => handle(url))
    return () => {
      live = false
      sub.remove()
    }
  }, [announcer])
}
