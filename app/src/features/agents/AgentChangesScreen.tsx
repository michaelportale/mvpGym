import { useCallback, useEffect, useState } from 'react'
import { useAnnouncer, useHost, useNow, useView } from '../../app-context.tsx'
import { appApi } from '../../platform.ts'
import { deviceOffset, whenText } from '../../time-words.ts'
import { Button, Card, confirm, Empty, Screen, Text } from '../../ui/index.ts'
import {
  type AgentMutation,
  agentChangeRows,
  listAgentMutations,
  revertAgentMutation,
} from './review-model.ts'

type Load =
  | { kind: 'loading' }
  | { kind: 'ok'; mutations: AgentMutation[] }
  | { kind: 'failed'; message: string }

/** F10, D25: what agents changed, newest first, each with Undo. */
export function AgentChangesScreen() {
  const host = useHost()
  const view = useView()
  const now = useNow(60_000)
  const announcer = useAnnouncer()
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [messages, setMessages] = useState<Record<string, string>>({})

  const refresh = useCallback(() => {
    void listAgentMutations(appApi()).then(setLoad)
  }, [])
  useEffect(refresh, [refresh])

  async function undo(id: string, what: string) {
    const ok = await confirm({
      title: 'Undo this change?',
      message: `${what}. Your data goes back to how it was before this change.`,
      confirmLabel: 'Undo',
    })
    if (!ok) return
    const result = await revertAgentMutation(appApi(), id)
    if (result.kind === 'done') {
      announcer.success('Change undone')
      host.requestSync() // the server appended the undo to the feed; pull it
    } else announcer.failure(result.message)
    setMessages((prev) => ({ ...prev, [id]: result.kind === 'done' ? 'Undone.' : result.message }))
    refresh()
  }

  const offset = deviceOffset(now)
  return (
    <Screen title="Agent changes">
      {load.kind === 'loading' && <Text tone="secondary">Loading changes…</Text>}
      {load.kind === 'failed' && (
        <Empty
          title="Changes not loaded"
          message={load.message}
          action={{ title: 'Try again', onPress: refresh }}
        />
      )}
      {load.kind === 'ok' && load.mutations.length === 0 && (
        <Empty
          title="No agent changes"
          message="Changes an agent makes with a token, and proposals you approve, show here."
        />
      )}
      {load.kind === 'ok' &&
        agentChangeRows(load.mutations, view).map((row) => (
          <Card key={row.id}>
            <Text variant="headline">{row.what}</Text>
            <Text tone="secondary">
              {`By ${row.who}${row.when === null ? '' : `, ${whenText(row.when, offset)}`}${row.reverted ? ' · undone' : ''}`}
            </Text>
            {row.reason !== null && (
              <Text accessibilityLabel={`Agent's reason: ${row.reason}`}>{`“${row.reason}”`}</Text>
            )}
            {messages[row.id] !== undefined && (
              <Text accessibilityLiveRegion="polite">{messages[row.id]}</Text>
            )}
            {row.canRevert && (
              <Button
                variant="secondary"
                title="Undo"
                accessibilityLabel={`Undo: ${row.what}`}
                onPress={() => void undo(row.id, row.what)}
              />
            )}
          </Card>
        ))}
    </Screen>
  )
}
