import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useView } from '../app-context.tsx'
import { activeWorkoutId } from '../nav/routes.ts'
import { appSqlDb, appVersion } from '../platform.ts'
import { recordSquawk } from '../squawk/squawk.ts'
import { colors, MIN_TARGET, spacing } from '../theme/tokens.ts'
import { Button, Sheet, SquawkIcon, Tap, TextField, useLatest } from '../ui/index.ts'

/** F3: one tap notes "this annoyed me" with the screen, open workout, pending count and version. */
export function SquawkButton({ screen }: { screen: string }) {
  const host = useHost()
  const view = useView()
  const announcer = useAnnouncer()
  const [open, setOpen] = useState(false)
  const [note, setNote, latestNote] = useLatest('')

  function save() {
    try {
      recordSquawk(appSqlDb(), {
        at: new Date().toISOString(),
        screen,
        note: latestNote(),
        context: {
          workoutId: activeWorkoutId(view.list('workouts')),
          pending: host.status().pending,
          appVersion: appVersion(),
        },
      })
      announcer.success('Squawk saved')
      setNote('')
      setOpen(false)
    } catch {
      announcer.failure('Squawk not saved. This phone could not store it.')
    }
  }

  return (
    <>
      <Tap
        onPress={() => setOpen(true)}
        accessibilityLabel="Squawk"
        accessibilityHint="Notes that something here annoyed you"
        style={styles.button}
      >
        <SquawkIcon color={colors.textSecondary} />
      </Tap>
      <Sheet visible={open} title="Squawk" onClose={() => setOpen(false)} liftForKeyboard>
        <View style={styles.sheet}>
          <TextField
            label="What annoyed you? (optional)"
            value={note}
            onChangeText={setNote}
            returnKeyType="done"
            onSubmitEditing={save}
          />
          <Button title="Save squawk" onPress={save} />
        </View>
      </Sheet>
    </>
  )
}

const styles = StyleSheet.create({
  button: {
    minWidth: MIN_TARGET,
    minHeight: MIN_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheet: { gap: spacing.md, paddingBottom: spacing.lg },
})
