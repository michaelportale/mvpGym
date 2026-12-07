import type { MeasurementField } from '@gym-next/core'
import { MEASUREMENT_FIELDS } from '@gym-next/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { spacing } from '../../theme/tokens.ts'
import {
  Button,
  Card,
  Chip,
  confirm,
  ListRow,
  Screen,
  Sheet,
  Text,
  TextField,
  useLatest,
} from '../../ui/index.ts'
import { TrendChart } from '../charts/TrendChart.tsx'
import { DEFAULT_RANGE, RANGE_WORDS, RANGES, type Range } from '../progress/progress-model.ts'
import { shortDate } from '../today/adjust-model.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { newRowId } from '../train/use-train.ts'
import {
  FIELD_LABEL,
  type MeasurementWrite,
  measurementScreen,
  removeMeasurementDay,
  type SheetDraft,
  saveMeasurement,
  sheetDraft,
  valueText,
} from './measurement-model.ts'

/** Measurements (A10, D16): a field's latest value, change and chart, the log sheet and history. */
export function MeasurementsScreen() {
  const host = useHost()
  const view = useView()
  const ctx = useHomeCtx()
  const announcer = useAnnouncer()
  const [chosen, setChosen] = useState<MeasurementField | null>(null)
  const [range, setRange] = useState<Range>(DEFAULT_RANGE)
  const [sheet, setSheet] = useState<{ day: string | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const screen = measurementScreen(view, { lastChosen: chosen, range, today: ctx.today })
  const label = FIELD_LABEL[screen.field]

  function report(result: MeasurementWrite, done: string) {
    if (result.status === 'saved') {
      setError(null)
      announcer.success(done)
      return
    }
    const message = result.status === 'refused' ? result.reason : 'Not saved. Try again.'
    setError(message)
    announcer.failure(message)
  }

  return (
    <Screen title="Measurements" sync>
      <Card>
        <View style={styles.chips}>
          {screen.fields.map((f) => (
            <Chip
              key={f.field}
              label={f.label}
              selected={f.field === screen.field}
              onPress={() => setChosen(f.field)}
            />
          ))}
        </View>
        <Text variant="headline" accessibilityRole="header">
          {label}
        </Text>
        {screen.latest === null ? (
          <Text tone="secondary">No {label.toLowerCase()} logged yet.</Text>
        ) : (
          <ListRow
            title={`Latest: ${screen.latest}`}
            {...(screen.change === null ? {} : { detail: screen.change })}
          />
        )}
        <View style={styles.chips}>
          {RANGES.map((r) => (
            <Chip
              key={r}
              label={r}
              accessibilityLabel={RANGE_WORDS[r]}
              selected={r === range}
              onPress={() => setRange(r)}
            />
          ))}
        </View>
        {screen.series.length > 0 && (
          <TrendChart
            summary={`${label} chart, ${RANGE_WORDS[range]}, ${screen.series.length} readings`}
            dots={screen.series}
            line={screen.series}
            goal={null}
            format={(value) => valueText(screen.field, value)}
          />
        )}
        <Button title="Log measurements" onPress={() => setSheet({ day: null })} />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          History
        </Text>
        {screen.history.length === 0 && <Text tone="secondary">No measurements yet.</Text>}
        {screen.history.map((row) => (
          <View key={row.day}>
            <ListRow
              title={row.date}
              detail={row.preview}
              value={row.count}
              accessibilityHint="Edit this day"
              onPress={() => setSheet({ day: row.day })}
            />
            <Button
              variant="secondary"
              title={`Delete ${row.date}`}
              onPress={async () => {
                const ok = await confirm({
                  title: `Delete ${row.date}?`,
                  confirmLabel: 'Delete',
                  destructive: true,
                })
                if (ok) report(removeMeasurementDay(host.engine, row.day), `${row.date} deleted`)
              }}
            />
          </View>
        ))}
        {error !== null && <Text tone="danger">{error}</Text>}
      </Card>
      {sheet !== null && (
        <MeasurementSheet day={sheet.day} today={ctx.today} onClose={() => setSheet(null)} />
      )}
    </Screen>
  )
}

function MeasurementSheet({
  day,
  today,
  onClose,
}: {
  day: string | null
  today: string
  onClose: () => void
}) {
  const host = useHost()
  const announcer = useAnnouncer()
  // Edits build on, and Save reads, the latest draft: fast typing then Save loses nothing.
  const [draft, setDraft, latestDraft] = useLatest<SheetDraft>(() =>
    sheetDraft(host.engine.view(), day, today),
  )
  const [error, setError] = useState<string | null>(null)
  const set = (field: MeasurementField, text: string) =>
    setDraft((d) => ({ ...d, fields: { ...d.fields, [field]: text } }))
  return (
    <Sheet
      visible
      title={draft.isNew ? 'Log measurements' : shortDate(draft.day)}
      onClose={onClose}
    >
      {draft.isNew && (
        <TextField
          label="Date (YYYY-MM-DD)"
          value={draft.day}
          onChangeText={(text) => setDraft((d) => ({ ...d, day: text.trim() }))}
          autoCorrect={false}
        />
      )}
      {MEASUREMENT_FIELDS.map((field) => (
        <TextField
          key={field}
          label={field === 'bodyFatPercent' ? 'Body fat (%)' : `${FIELD_LABEL[field]} (in)`}
          value={draft.fields[field]}
          onChangeText={(text) => set(field, text)}
          keyboardType="decimal-pad"
        />
      ))}
      {error !== null && <Text tone="danger">{error}</Text>}
      <Button
        title="Save"
        onPress={() => {
          const result = saveMeasurement(host.engine, latestDraft(), { today }, { newId: newRowId })
          if (result.status === 'saved') {
            announcer.success('Measurements saved')
            onClose()
            return
          }
          const message = result.status === 'refused' ? result.reason : 'Not saved. Try again.'
          setError(message)
          announcer.failure(message)
        }}
      />
    </Sheet>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
