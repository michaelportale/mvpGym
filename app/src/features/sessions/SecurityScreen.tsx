import { useCallback, useEffect, useState } from 'react'
import { useNow } from '../../app-context.tsx'
import { appApi } from '../../platform.ts'
import { deviceOffset, whenText } from '../../time-words.ts'
import { Card, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { listSecurityEvents, type SecurityEvent } from './audit-model.ts'

type Load =
  | { kind: 'loading' }
  | { kind: 'ok'; events: SecurityEvent[] }
  | { kind: 'failed'; message: string }

/** Settings > Security (F12): your own sign-ins, failed sign-ins and token events. */
export function SecurityScreen() {
  const now = useNow(60_000)
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const refresh = useCallback(() => {
    setLoad({ kind: 'loading' })
    void listSecurityEvents(appApi()).then(setLoad)
  }, [])
  useEffect(refresh, [refresh])
  const offset = deviceOffset(now)

  return (
    <Screen title="Security">
      {load.kind === 'loading' && <Text tone="secondary">Loading security events…</Text>}
      {load.kind === 'failed' && (
        <Empty
          title="Security events not loaded"
          message={load.message}
          action={{ title: 'Try again', onPress: refresh }}
        />
      )}
      {load.kind === 'ok' && load.events.length === 0 && (
        <Empty title="No security events" message="Sign-ins and agent tokens show up here." />
      )}
      {load.kind === 'ok' && load.events.length > 0 && (
        <Card>
          <Text variant="caption" tone="secondary">
            Newest first, from the last 90 days. Only your own account is shown.
          </Text>
          {load.events.map((e) => (
            <ListRow
              key={e.seq}
              title={e.warning ? `${e.title} (check this was you)` : e.title}
              detail={e.detail ?? undefined}
              value={whenText(e.at, offset)}
            />
          ))}
        </Card>
      )}
    </Screen>
  )
}
