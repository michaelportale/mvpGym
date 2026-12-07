import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { appApi } from '../../platform.ts'
import { deviceOffset } from '../../time-words.ts'
import { Card, ListRow, Text } from '../../ui/index.ts'
import { loadWhoopToday, localDays, type WhoopToday } from './whoop-model.ts'

/** Today → WHOOP: today's recovery and sleep, yesterday's strain. Nothing when not connected. */
export function WhoopTodayCard() {
  const [state, setState] = useState<WhoopToday>({ kind: 'hidden' })

  useEffect(() => {
    let live = true
    const load = () => {
      const now = Date.now()
      void loadWhoopToday(appApi(), localDays(now, deviceOffset(now))).then((next) => {
        if (live) setState(next)
      })
    }
    load()
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') load()
    })
    return () => {
      live = false
      sub.remove()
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
