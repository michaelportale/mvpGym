import { useView } from '../../app-context.tsx'
import { deviceOffset } from '../../time-words.ts'
import { Card, Text } from '../../ui/index.ts'
import { accountFrom } from '../settings/account.ts'
import { SessionEffort } from './EffortChips.tsx'
import { unratedRecent } from './load-model.ts'

/**
 * Today: asks how hard the newest unrated session of today or yesterday felt. One tap answers
 * it; the next unrated one, if any, takes its place. Nothing when all are rated.
 */
export function EffortTodayCard({ today }: { today: string }) {
  const view = useView()
  const unit = accountFrom(view.list('settings'))?.unit ?? 'kg'
  const session = unratedRecent(view, today, deviceOffset(), unit)[0]
  if (session === undefined) return null
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        How hard was it?
      </Text>
      <Text>{session.title}</Text>
      <Text variant="secondary">{session.detail}</Text>
      <SessionEffort target={{ table: session.table, id: session.id }} />
    </Card>
  )
}
