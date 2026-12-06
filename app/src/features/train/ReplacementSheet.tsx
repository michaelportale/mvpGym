import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useView } from '../../app-context.tsx'
import { spacing } from '../../theme/tokens.ts'
import { Chip, ListRow, Sheet, Text } from '../../ui/index.ts'
import { ExercisePickerList } from '../exercises/ExerciseSearch.tsx'
import { excludableStations, replacementRows, toggleExcluded } from './replacement-model.ts'

/** Ranked rows shown before pointing to All. */
const RANKED_SHOWN = 30

/**
 * C2 Swap: replacements that share a main muscle, ranked with their reasons, or "All" for the
 * full search (the Exercises picker list). Stations ticked as occupied are excluded for this
 * sheet only; nothing about them is saved.
 */
export function ReplacementSheet({
  source,
  onClose,
  onPick,
}: {
  /** The exercise being replaced, or null when the sheet is closed. */
  source: { exerciseId: string; name: string } | null
  onClose: () => void
  onPick: (exerciseId: string, stationId: string | null) => void
}) {
  const view = useView()
  const [tab, setTab] = useState<'ranked' | 'all'>('ranked')
  const [excluded, setExcluded] = useState<string[]>([])
  const stations = excludableStations(view)
  const rows = source === null ? [] : replacementRows(view, source.exerciseId, excluded)
  const close = () => {
    setTab('ranked')
    setExcluded([])
    onClose()
  }
  const pick = (exerciseId: string, stationId: string | null) => {
    setTab('ranked')
    setExcluded([])
    onPick(exerciseId, stationId)
  }
  return (
    <Sheet
      visible={source !== null}
      title={source === null ? 'Swap' : `Swap ${source.name}`}
      onClose={close}
    >
      {source !== null && (
        <View style={styles.body}>
          <View style={styles.row} accessibilityRole="tablist">
            <Chip label="Like it" selected={tab === 'ranked'} onPress={() => setTab('ranked')} />
            <Chip label="All" selected={tab === 'all'} onPress={() => setTab('all')} />
          </View>
          {tab === 'all' ? (
            <ExercisePickerList
              rowHint="Swaps to this exercise"
              excludeId={source.exerciseId}
              onPick={(exerciseId) => pick(exerciseId, null)}
            />
          ) : (
            <>
              {stations.length > 0 && (
                <>
                  <Text variant="secondary" tone="secondary">
                    Tick stations that are taken. This is for this workout only.
                  </Text>
                  <View style={styles.row}>
                    {stations.map((station) => (
                      <Chip
                        key={station.id}
                        label={`${station.name} taken`}
                        selected={excluded.includes(station.id)}
                        onPress={() => setExcluded((list) => toggleExcluded(list, station.id))}
                      />
                    ))}
                  </View>
                </>
              )}
              {rows.length === 0 ? (
                <Text tone="secondary">
                  Nothing shares a main muscle with this exercise. Use All to search every exercise.
                </Text>
              ) : (
                rows
                  .slice(0, RANKED_SHOWN)
                  .map((row) => (
                    <ListRow
                      key={row.exerciseId}
                      title={row.name}
                      detail={[row.station, ...row.reasons].filter((x) => x !== null).join(' ')}
                      accessibilityHint="Swaps to this exercise for the sets not yet done"
                      onPress={() => pick(row.exerciseId, row.stationId)}
                    />
                  ))
              )}
              {rows.length > RANKED_SHOWN && (
                <Text variant="secondary" tone="secondary">
                  {`${rows.length - RANKED_SHOWN} more share a main muscle. Use All to search them.`}
                </Text>
              )}
            </>
          )}
        </View>
      )}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: spacing.md },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
