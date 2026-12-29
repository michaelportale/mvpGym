import { useMemo } from 'react'
import { useNow, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Card, ListRow, Text } from '../../ui/index.ts'
import { useRunCtx } from '../running/RunPlanScreen.tsx'
import { coachCards, pendingProposals } from './coach-model.ts'
import { ProposalsScreen } from './ProposalsScreen.tsx'

/**
 * Today: what the built-in rules see in the last weeks, each with what was done and where the
 * rule comes from, and any proposed change waiting for an answer. Nothing when all is quiet.
 */
export function CoachTodayCard() {
  const view = useView()
  const nav = useNav()
  const cards = coachCards(view, useRunCtx())
  const now = useNow(60_000)
  const waiting = useMemo(() => pendingProposals(view, new Date(now).toISOString()), [view, now])
  if (cards.length === 0 && waiting === 0) return null
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Worth a look
      </Text>
      {cards.map((card) => (
        <SuggestionLines key={card.id} card={card} />
      ))}
      {waiting > 0 && (
        <ListRow
          title={waiting === 1 ? '1 proposed change' : `${waiting} proposed changes`}
          detail="Nothing is applied until you approve it"
          accessibilityHint="Opens the proposed changes"
          onPress={() => nav.push(<ProposalsScreen />)}
        />
      )}
    </Card>
  )
}

/** One suggestion: what to do, what was seen, and the rule's source with its strength. */
export function SuggestionLines({
  card,
}: {
  card: { title: string; reason: string; sources: string[] }
}) {
  return (
    <>
      <Text>{card.title}</Text>
      <Text tone="secondary">{card.reason}</Text>
      {card.sources.map((source) => (
        <Text key={source} variant="caption" tone="secondary">
          {source}
        </Text>
      ))}
    </>
  )
}
