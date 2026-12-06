import { useMemo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { pickTextFile } from '../../native/pick-file.ts'
import { randomBytes } from '../../random.ts'
import { spacing } from '../../theme/tokens.ts'
import { deviceOffset } from '../../time-words.ts'
import { Button, Card, Chip, ListRow, Screen, Text } from '../../ui/index.ts'
import { useUnit } from '../train/use-train.ts'
import { IMPORT_SOURCES, type ImportDraft, previewImport, runImport } from './import-model.ts'

/** The device's offset at local noon on a date, so each session's DST offset is right. */
const offsetOn = (date: string) => deviceOffset(Date.parse(`${date}T12:00:00`))

/** Settings > Import (§11): a workout CSV from Strong, Hevy, FitNotes, Gravl or another app. */
export function ImportScreen() {
  const host = useHost()
  const view = useView()
  const unit = useUnit()
  const announcer = useAnnouncer()
  const [app, setApp] = useState<string>('strong')
  const [file, setFile] = useState<{ name: string; text: string } | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  // Recomputed from the current data, so after Import the same file previews as all duplicates.
  const draft: ImportDraft | null = useMemo(
    () =>
      file === null
        ? null
        : previewImport(file.text, {
            app,
            unit,
            view,
            nowMs: Date.now(),
            random: () => randomBytes(10),
            offsetOn,
          }),
    [file, app, unit, view],
  )

  async function pick() {
    setMessage(null)
    try {
      const picked = await pickTextFile()
      if (picked !== null) setFile(picked)
    } catch {
      setMessage('Could not open that file.')
    }
  }

  function save() {
    if (draft === null) return
    const result = runImport(host.engine, draft)
    const text =
      result.kind === 'imported'
        ? `Imported ${result.workouts === 1 ? '1 workout' : `${result.workouts} workouts`}. They sync with the server next.`
        : result.kind === 'nothing'
          ? 'Nothing new to import.'
          : result.message
    setMessage(text)
    if (result.kind === 'failed') announcer.failure(text)
    else announcer.success(text)
  }

  return (
    <Screen title="Import">
      <Text tone="secondary">
        Bring in workouts exported as CSV from another app. Nothing is saved until you tap Import,
        and importing the same file again adds nothing.
      </Text>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          From
        </Text>
        <View style={styles.chips}>
          {IMPORT_SOURCES.map((s) => (
            <Chip
              key={s.app}
              label={s.title}
              selected={app === s.app}
              onPress={() => setApp(s.app)}
            />
          ))}
        </View>
        <Text variant="caption" tone="secondary">
          {`Weights without a unit are read as ${unit}.`}
        </Text>
        <Button
          variant="secondary"
          title={file === null ? 'Choose file' : 'Choose another file'}
          onPress={() => void pick()}
        />
        {file !== null && <ListRow title="File" value={file.name} />}
      </Card>
      {draft !== null && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Preview
          </Text>
          <Text>{draft.summary}</Text>
          {draft.preview.conflict > 0 && (
            <Text tone="secondary">
              Conflicts are sessions already here with different sets; they are never replaced.
            </Text>
          )}
          {draft.warnings.map((w) => (
            <Text key={w} tone="secondary">
              {w}
            </Text>
          ))}
          {draft.exercises.map((x) => (
            <ListRow key={x.source} title={x.source} detail={x.action} />
          ))}
          <Button title="Import" disabled={!draft.canImport} onPress={save} />
        </Card>
      )}
      {message !== null && <Text accessibilityLiveRegion="polite">{message}</Text>}
    </Screen>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
