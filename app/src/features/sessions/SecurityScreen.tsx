import { useCallback, useEffect, useState } from 'react'
import { useNow } from '../../app-context.tsx'
import { appApi } from '../../platform.ts'
import { deviceOffset, whenText } from '../../time-words.ts'
import { Card, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { listTokens } from '../agents/tokens-model.ts'
import { listSecurityEvents, type SecurityEvent, type TokenUse, tokenUses } from './audit-model.ts'

type Load<T> = { kind: 'loading' } | { kind: 'ok'; value: T } | { kind: 'failed'; message: string }

/** Settings > Security (F12): your own sign-ins, failed sign-ins, token events and token use. */
export function SecurityScreen() {
  const now = useNow(60_000)
  const [events, setEvents] = useState<Load<SecurityEvent[]>>({ kind: 'loading' })
  const [tokens, setTokens] = useState<Load<TokenUse[]>>({ kind: 'loading' })
  const refresh = useCallback(() => {
    setEvents({ kind: 'loading' })
    setTokens({ kind: 'loading' })
    const api = appApi()
    void listSecurityEvents(api).then((r) =>
      setEvents(r.kind === 'ok' ? { kind: 'ok', value: r.events } : r),
    )
    void listTokens(api).then((r) =>
      setTokens(r.kind === 'ok' ? { kind: 'ok', value: tokenUses(r.tokens, Date.now()) } : r),
    )
  }, [])
  useEffect(refresh, [refresh])
  const offset = deviceOffset(now)

  return (
    <Screen title="Security">
      {events.kind === 'loading' && <Text tone="secondary">Loading security events…</Text>}
      {events.kind === 'failed' && (
        <Empty
          title="Security events not loaded"
          message={events.message}
          action={{ title: 'Try again', onPress: refresh }}
        />
      )}
      {events.kind === 'ok' && events.value.length === 0 && (
        <Empty title="No security events" message="Sign-ins and agent tokens show up here." />
      )}
      {events.kind === 'ok' && events.value.length > 0 && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Recent events
          </Text>
          <Text variant="caption" tone="secondary">
            Newest first, from the last 90 days. Only your own account is shown.
          </Text>
          {events.value.map((e) => (
            <ListRow
              key={e.seq}
              title={e.warning ? `${e.title} (check this was you)` : e.title}
              detail={e.detail ?? undefined}
              value={whenText(e.at, offset)}
            />
          ))}
        </Card>
      )}
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Agent token use
        </Text>
        {tokens.kind === 'loading' && <Text tone="secondary">Loading agent tokens…</Text>}
        {tokens.kind === 'failed' && (
          <Text variant="caption" tone="danger">
            {`Agent tokens not loaded. ${tokens.message}`}
          </Text>
        )}
        {tokens.kind === 'ok' && tokens.value.length === 0 && (
          <Text tone="secondary">No agent tokens.</Text>
        )}
        {tokens.kind === 'ok' &&
          tokens.value.map((t) => (
            <ListRow
              key={t.id}
              title={t.name}
              detail={t.status ?? undefined}
              value={
                t.lastUsedAt === null ? 'Never used' : `Last used ${whenText(t.lastUsedAt, offset)}`
              }
            />
          ))}
      </Card>
    </Screen>
  )
}
