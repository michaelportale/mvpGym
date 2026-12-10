import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { useView } from '../../app-context.tsx'
import { appApi } from '../../platform.ts'
import { deviceOffset } from '../../time-words.ts'
import { Card, ListRow, Text } from '../../ui/index.ts'
import { SuggestionLines } from '../coach/CoachTodayCard.tsx'
import { readinessCards } from '../coach/coach-model.ts'
import { useRunCtx } from '../running/RunPlanScreen.tsx'
import { useWhoopLinks } from './use-whoop-links.ts'
import { loadWhoopToday, localDays, onWhoopChange, type WhoopToday } from './whoop-model.ts'

/**
 * Today → WHOOP: today's recovery and sleep, yesterday's strain, and what the last weeks of
 * nightly HRV say about a hard run. Nothing when not connected.
 * Also hosts the handler that finishes a connect from the mvpgym://whoop/complete link.
 */
export function WhoopTodayCard() {
  const [state, setState] = useState<WhoopToday>({ kind: 'hidden' })
  const view = useView()
  const ctx = useRunCtx()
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
    <>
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
            <Text variant="caption" tone="secondary">
              WHOOP's own scores, shown for context. The app's advice below uses HRV and sleep hours
              only.
            </Text>
          </>
        )}
      </Card>
      {state.kind === 'ok' && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Readiness for a hard run
          </Text>
          <Text>{state.readiness.headline}</Text>
          {state.readiness.lines.map((line) => (
            <Text key={line} variant="secondary">
              {line}
            </Text>
          ))}
          {/* Today's own plan against these numbers: a quality run to swap, a short night. */}
          {readinessCards(view, ctx, state.signals).map((card) => (
            <SuggestionLines key={card.id} card={card} />
          ))}
          <Text variant="caption" tone="secondary">
            {state.readiness.caption}
          </Text>
        </Card>
      )}
    </>
  )
}
