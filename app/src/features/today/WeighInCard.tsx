import { useState } from 'react'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { Button, Card, ListRow, Text, TextField } from '../../ui/index.ts'
import { newRowId, useUnit } from '../train/use-train.ts'
import { saveTodayWeighIn, todayWeighIn } from './weigh-in-model.ts'

/** Today's weight: shown, or typed and saved (one entry per day). Used on Today and Progress. */
export function WeighInCard({ ctx }: { ctx: { nowIso: string; today: string } }) {
  const host = useHost()
  const view = useView()
  const unit = useUnit()
  const announcer = useAnnouncer()
  const logged = todayWeighIn(view, ctx.today, unit)
  const [editing, setEditing] = useState(false)
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string | null>(null)

  function save() {
    const result = saveTodayWeighIn(host.engine, typed, unit, ctx, { newId: newRowId })
    if (result.status === 'saved') {
      setTyped('')
      setEditing(false)
      setError(null)
      announcer.success('Weight saved')
      return
    }
    const message =
      result.status === 'refused' ? result.reason : 'Not saved. Your phone could not store it.'
    setError(message)
    announcer.failure(message)
  }

  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Today's weight
      </Text>
      {logged !== null && !editing ? (
        <ListRow
          title={logged}
          accessibilityHint="Change today's weight"
          onPress={() => setEditing(true)}
        />
      ) : (
        <>
          <TextField
            label={`Weight in ${unit}`}
            value={typed}
            onChangeText={setTyped}
            keyboardType="decimal-pad"
            {...(error === null ? {} : { error })}
          />
          <Button title="Save weight" disabled={typed.trim() === ''} onPress={save} />
        </>
      )}
    </Card>
  )
}
