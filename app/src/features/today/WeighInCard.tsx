import { useState } from 'react'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { Button, Card, confirm, ListRow, Text, TextField, useLatest } from '../../ui/index.ts'
import { newRowId, useUnit } from '../train/use-train.ts'
import {
  canRemoveToday,
  removeTodayWeighIn,
  saveTodayWeighIn,
  todayLine,
} from './weigh-in-model.ts'

/** Today's weight: shown, or typed and saved (one entry per day). Used on Today and Progress. */
export function WeighInCard({ ctx }: { ctx: { nowIso: string; today: string } }) {
  const host = useHost()
  const view = useView()
  const unit = useUnit()
  const announcer = useAnnouncer()
  const line = todayLine(view, host.engine.pending(), ctx.today, unit)
  const removable = canRemoveToday(view, ctx.today)
  const [editing, setEditing] = useState(false)
  // Save reads typed(): the text as typed so far, even before the field re-renders.
  const [shown, setTyped, typed] = useLatest('')
  const [error, setError] = useState<string | null>(null)

  function fail(message: string) {
    setError(message)
    announcer.failure(message)
  }

  function save() {
    const result = saveTodayWeighIn(host.engine, typed(), unit, ctx, { newId: newRowId })
    if (result.status === 'saved') {
      setTyped('')
      setEditing(false)
      setError(null)
      announcer.success('Weight saved')
      return
    }
    fail(result.status === 'refused' ? result.reason : 'Not saved. Your phone could not store it.')
  }

  function cancel() {
    setTyped('')
    setEditing(false)
    setError(null)
  }

  async function remove() {
    const ok = await confirm({
      title: "Remove today's weight?",
      confirmLabel: 'Remove',
      destructive: true,
    })
    if (!ok) return
    const result = removeTodayWeighIn(host.engine, ctx.today)
    if (result.status === 'saved') {
      setError(null)
      announcer.success('Weight removed')
    } else fail(result.status === 'refused' ? result.reason : 'Not removed. Try again.')
  }

  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Today's weight
      </Text>
      {line !== null && !editing ? (
        <>
          <ListRow
            title={line.text}
            {...(line.health === null ? {} : { detail: line.health })}
            {...(line.waiting === null ? {} : { value: line.waiting })}
            accessibilityHint="Change today's weight"
            onPress={() => setEditing(true)}
          />
          {removable && (
            <Button variant="secondary" title="Remove today's weight" onPress={remove} />
          )}
          {error !== null && (
            <Text variant="secondary" tone="danger" accessibilityRole="alert">
              {error}
            </Text>
          )}
        </>
      ) : (
        <>
          <TextField
            label={`Weight in ${unit}`}
            value={shown}
            onChangeText={setTyped}
            keyboardType="decimal-pad"
            {...(error === null ? {} : { error })}
          />
          <Button title="Save weight" disabled={shown.trim() === ''} onPress={save} />
          {line !== null && <Button variant="secondary" title="Cancel" onPress={cancel} />}
        </>
      )}
    </Card>
  )
}
