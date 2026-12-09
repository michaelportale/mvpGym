import { useState } from 'react'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { Button, Card, confirm, Empty, Screen, Text } from '../../ui/index.ts'
import { decide, type ProposalCard, proposalCards } from './coach-model.ts'

const DECIDED = { approved: 'Approved', declined: 'Declined' } as const

/**
 * D35: changes proposed for the owner. Each one lists exactly what it would change; nothing is
 * applied until Approve, and Decline applies nothing.
 */
export function ProposalsScreen() {
  const host = useHost()
  const view = useView()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const [messages, setMessages] = useState<Record<string, string>>({})
  const { pending, decided } = proposalCards(view)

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

  const body = (proposal: ProposalCard) => (
    <>
      <Text variant="headline" accessibilityRole="header">
        {proposal.title}
      </Text>
      {proposal.version !== null && <Text tone="secondary">{proposal.version}</Text>}
      <Text>{proposal.why}</Text>
      <Text tone="secondary">{`Source: ${proposal.citation}`}</Text>
      <Text variant="caption" tone="secondary">
        {proposal.changes.length === 1 ? 'What it changes' : 'What it changes, in order'}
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
          {messages[proposal.id] !== undefined && (
            <Text accessibilityLiveRegion="polite">{messages[proposal.id]}</Text>
          )}
          <Button
            title="Approve"
            accessibilityLabel={`Approve: ${proposal.title}`}
            onPress={() => void answer(proposal, 'approve')}
          />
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
        </Card>
      ))}
    </Screen>
  )
}
