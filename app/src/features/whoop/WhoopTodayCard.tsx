import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { appApi } from '../../platform.ts'
import { deviceOffset } from '../../time-words.ts'
import { Card, ListRow, Text } from '../../ui/index.ts'
import { useWhoopLinks } from './use-whoop-links.ts'
import { loadWhoopToday, localDays, onWhoopChange, type WhoopToday } from './whoop-model.ts'

/**
 * Today → WHOOP: today's recovery and sleep, yesterday's strain. Nothing when not connected.
 * Also hosts the handler that finishes a connect from the mvpgym://whoop/complete link.
 */
export function WhoopTodayCard() {
  const [state, setState] = useState<WhoopToday>({ kind: 'hidden' })
  useWhoopLinks()

  useEffect(() => {
    let live = true
    const load = () => {
      const now = Date.now()
      const api = appApi({ serverErrors: true })
      void loadWhoopToday(api, localDays(now, deviceOffset(now))).then((next) => {
        if (live) setState(next)
      })
    }
    load()
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') load()
    })
    const off = onWhoopChange(load)
    return () => {
      live = false
      sub.remove()
      off()
    }
  }, [])

  if (state.kind === 'hidden') return null
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        WHOOP
      </Text>
      {state.kind === 'failed' ? (
        <Text tone="secondary">{state.message}</Text>
      ) : (
        <>
          <ListRow title="Recovery" value={state.lines.recovery} />
          <ListRow title="Sleep" value={state.lines.sleep} />
          <ListRow title="Yesterday's strain" value={state.lines.strain} />
        </>
      )}
    </Card>
  )
}
