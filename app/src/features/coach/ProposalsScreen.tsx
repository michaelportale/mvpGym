import { useMemo, useState } from 'react'
import {
  useAnnouncer,
  useHaptics,
  useHost,
  useNow,
  useView,
  useViewVersion,
} from '../../app-context.tsx'
import { appApi } from '../../platform.ts'
import { Button, Card, confirm, Empty, Screen, Text } from '../../ui/index.ts'
import { undoApproval } from '../agents/review-model.ts'
import { decide, type ProposalCard, proposalCards } from './coach-model.ts'

const DECIDED = { approved: 'Approved', declined: 'Declined' } as const

/**
 * D35: changes proposed for the owner. Each one lists exactly what it would change; nothing is
 * applied until Approve, and Decline applies nothing.
 */
export function ProposalsScreen() {
  const host = useHost()
  const view = useView()
  const version = useViewVersion()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const [messages, setMessages] = useState<Record<string, string>>({})
  const now = useNow(60_000)
  // Each waiting proposal is tried out on the data, so only when the data or the minute changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the view can be the same object after a mutate (useViewVersion)
  const { pending, decided } = useMemo(
    () => proposalCards(view, new Date(now).toISOString()),
    [view, version, now],
  )

  async function answer(proposal: ProposalCard, decision: 'approve' | 'decline') {
    if (decision === 'approve') {
      const count = proposal.changes.length
      const ok = await confirm({
        title: 'Approve this change?',
        message: `${count === 1 ? '1 change' : `${count} changes`} will be made to your data${proposal.deletes ? ', and something will be deleted' : ''}.`,
        confirmLabel: 'Approve',
      })
      if (!ok) return
    }
    const result = decide(host.engine, proposal.id, decision)
    if (result.status === 'failed') {
      haptics.play('write-failed')
      setMessages((prev) => ({ ...prev, [proposal.id]: result.message }))
      announcer.failure(result.message)
      return
    }
    haptics.play('saved')
    announcer.success(decision === 'approve' ? 'Change approved' : 'Change declined')
    host.requestSync()
  }

  /** Undoes an approval on the server, which knows what each row was before. */
  async function undo(proposal: ProposalCard) {
    const ok = await confirm({
      title: 'Undo this change?',
      message: `${proposal.title}. Everything it changed goes back to how it was.`,
      confirmLabel: 'Undo',
    })
    if (!ok) return
    // A queued write may build on the approval, and would be refused once that is undone.
    const unsent = host.engine.pending().some((m) => m.state === 'queued')
    if (unsent) host.requestSync()
    const result = unsent
      ? {
          kind: 'failed' as const,
          message: 'This phone still has changes to send. Try again once they are synced.',
        }
      : await undoApproval(appApi(), proposal.id)
    if (result.kind === 'done') {
      announcer.success('Change undone')
      host.requestSync()
    } else announcer.failure(result.message)
    const message = result.kind === 'done' ? 'Undone.' : result.message
    setMessages((prev) => ({ ...prev, [proposal.id]: message }))
  }

  const note = (proposal: ProposalCard) =>
    messages[proposal.id] !== undefined && (
      <Text accessibilityLiveRegion="polite">{messages[proposal.id]}</Text>
    )

  const body = (proposal: ProposalCard) => (
    <>
      <Text variant="headline" accessibilityRole="header">
        {proposal.title}
      </Text>
      {proposal.version !== null && <Text tone="secondary">{proposal.version}</Text>}
      <Text>{proposal.why}</Text>
      <Text tone="secondary">{`Source: ${proposal.citation}`}</Text>
      <Text variant="caption" tone="secondary">
        {proposal.changes.length === 1
          ? 'What it changes'
          : proposal.deletes
            ? 'What it changes, deletions first'
            : 'What it changes, in order'}
      </Text>
      {proposal.changes.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two changes can read the same.
        <Text key={`${i}-${line}`}>{line}</Text>
      ))}
    </>
  )

  return (
    <Screen title="Proposed changes">
      {pending.length === 0 && decided.length === 0 && (
        <Empty
          title="No proposed changes"
          message="A change drafted for you shows here. Nothing is applied until you approve it."
        />
      )}
      {pending.map((proposal) => (
        <Card key={proposal.id}>
          {body(proposal)}
          {note(proposal)}
          {proposal.blocked === null ? (
            <Button
              title="Approve"
              accessibilityLabel={`Approve: ${proposal.title}`}
              onPress={() => void answer(proposal, 'approve')}
            />
          ) : (
            <Text tone="danger">{proposal.blocked}</Text>
          )}
          <Button
            variant="secondary"
            title="Decline"
            accessibilityLabel={`Decline: ${proposal.title}`}
            accessibilityHint="Nothing is changed"
            onPress={() => void answer(proposal, 'decline')}
          />
        </Card>
      ))}
      {decided.map((proposal) => (
        <Card key={proposal.id}>
          {body(proposal)}
          <Text tone="secondary">
            {proposal.status === 'approved' || proposal.status === 'declined'
              ? DECIDED[proposal.status]
              : ''}
          </Text>
          {note(proposal)}
          {proposal.status === 'approved' && (
            <Button
              variant="secondary"
              title="Undo"
              accessibilityLabel={`Undo: ${proposal.title}`}
              onPress={() => void undo(proposal)}
            />
          )}
        </Card>
      ))}
    </Screen>
  )
}
