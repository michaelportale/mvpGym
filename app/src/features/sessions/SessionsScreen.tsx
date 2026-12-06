import { useCallback, useEffect, useState } from 'react'
import { useAnnouncer, useHost, useNow } from '../../app-context.tsx'
import { appApi } from '../../platform.ts'
import { deviceOffset, whenText } from '../../time-words.ts'
import { Button, Card, confirm, Empty, ListRow, Screen, Text } from '../../ui/index.ts'
import { type DeviceSession, listSessions, revokeSession } from './sessions-model.ts'

type Load =
  | { kind: 'loading' }
  | { kind: 'ok'; sessions: DeviceSession[] }
  | { kind: 'failed'; message: string }

/** Settings > Sessions and devices (F16): your own sign-ins, each with Sign out. */
export function SessionsScreen() {
  const host = useHost()
  const now = useNow(60_000)
  const announcer = useAnnouncer()
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const refresh = useCallback(() => {
    void listSessions(appApi()).then(setLoad)
  }, [])
  useEffect(refresh, [refresh])
  const offset = deviceOffset(now)

  async function signOut(s: DeviceSession) {
    const ok = await confirm({
      title: s.current ? 'Sign out this phone?' : `Sign out ${s.device}?`,
      message: s.current
        ? 'Training on this phone is kept and syncs when you sign in again.'
        : 'That device has to sign in again to sync.',
      confirmLabel: 'Sign out',
      destructive: true,
    })
    if (!ok) return
    const result = await revokeSession(appApi(), s, host.signOut)
    if (result.kind === 'done') announcer.success('Signed out')
    else announcer.failure(result.message)
    if (!s.current) refresh()
  }

  return (
    <Screen title="Sessions and devices">
      {load.kind === 'loading' && <Text tone="secondary">Loading sessions…</Text>}
      {load.kind === 'failed' && (
        <Empty
          title="Sessions not loaded"
          message={load.message}
          action={{ title: 'Try again', onPress: refresh }}
        />
      )}
      {load.kind === 'ok' &&
        load.sessions.map((s) => (
          <Card key={s.id}>
            <Text variant="headline">{s.current ? `${s.device} (this phone)` : s.device}</Text>
            <ListRow
              title="Last used"
              value={s.lastUsedAt === null ? 'Not recorded' : whenText(s.lastUsedAt, offset)}
            />
            <ListRow title="Expires" value={whenText(s.expiresAt, offset)} />
            <Button
              variant="destructive"
              title={s.current ? 'Sign out this phone' : 'Sign out this device'}
              onPress={() => void signOut(s)}
            />
          </Card>
        ))}
    </Screen>
  )
}
