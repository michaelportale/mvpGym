// The Exercises search pieces shared by the tab and picker mode (§5.1): the chip rows, and a
// picker list whose rows hand back the tapped exercise id.
import { NO_FILTERS, type SearchFilters } from '@mvpgym/core'
import { type ReactNode, useMemo, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { useView, useViewVersion } from '../../app-context.tsx'
import { spacing } from '../../theme/tokens.ts'
import { Chip, ListRow, Text, TextField } from '../../ui/index.ts'
import { ownExercises } from '../plan/custom-exercise-model.ts'
import {
  chooseChip,
  type ExerciseList,
  type ExerciseListRow,
  loggedExerciseIds,
  muscleChipLabel,
  pickerList,
} from './exercises-model.ts'

function ChipRow({ children }: { children: ReactNode }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.chips}
    >
      {children}
    </ScrollView>
  )
}

/** Muscle (All + 17), then equipment and mechanic rows when core offers more than one option. */
export function ExerciseChips({
  chips,
  filters,
  onFilters,
}: {
  chips: ExerciseList['chips']
  filters: SearchFilters
  onFilters: (filters: SearchFilters) => void
}) {
  return (
    <View style={styles.chipRows}>
      <ChipRow>
        {chips.muscle.map((muscle) => (
          <Chip
            key={muscle ?? 'all'}
            label={muscleChipLabel(muscle)}
            selected={filters.muscle === muscle}
            onPress={() => onFilters(chooseChip(filters, 'muscle', muscle))}
          />
        ))}
      </ChipRow>
      {chips.equipment.length > 0 && (
        <ChipRow>
          {chips.equipment.map((chip) => (
            <Chip
              key={chip.value}
              label={chip.label}
              selected={filters.equipment === chip.value}
              onPress={() => onFilters(chooseChip(filters, 'equipment', chip.value))}
            />
          ))}
        </ChipRow>
      )}
      {chips.mechanic.length > 0 && (
        <ChipRow>
          {chips.mechanic.map((chip) => (
            <Chip
              key={chip.value}
              label={chip.label}
              selected={filters.mechanic === chip.value}
              onPress={() => onFilters(chooseChip(filters, 'mechanic', chip.value))}
            />
          ))}
        </ChipRow>
      )}
    </View>
  )
}

/** "Did you mean" under a no-match line, or "Similar exercises" under the results. */
export function ExtraMatches({
  title,
  rows,
  renderRow,
}: {
  title: string
  rows: readonly ExerciseListRow[]
  renderRow: (row: ExerciseListRow) => ReactNode
}) {
  if (rows.length === 0) return null
  return (
    <View style={styles.section}>
      <Text variant="headline" accessibilityRole="header">
        {title}
      </Text>
      {rows.map(renderRow)}
    </View>
  )
}

/**
 * Picker mode of the Exercises list, for a sheet: search, chips, ranked rows, "Did you mean" and
 * similar exercises. Tapping a row calls `onPick` with its id and clears the search; with `ticked`
 * the rows are ticked on and off instead, and the search and chips stay.
 * `blankHeader` shows above the rows only while the search and chips are empty.
 */
export function ExercisePickerList({
  onPick,
  rowHint,
  blankHeader,
  excludeId,
  ticked,
  already = [],
}: {
  onPick: (exerciseId: string) => void
  rowHint?: string
  blankHeader?: ReactNode
  /** Left out of the list (the exercise a swap replaces). */
  excludeId?: string
  ticked?: readonly string[]
  /** Exercises the routine has; they say so and can be added again. */
  already?: readonly string[]
}) {
  const view = useView()
  const [text, setText] = useState('')
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS)
  const version = useViewVersion()
  // biome-ignore lint/correctness/useExhaustiveDependencies: the view changes in place; version marks it
  const used = useMemo(() => loggedExerciseIds(view), [view, version])
  const list = pickerList(ownExercises(view), { text, filters }, excludeId, used)
  const blank = text.trim() === '' && filters === NO_FILTERS
  const row = (item: ExerciseListRow) => (
    <ListRow
      key={item.id}
      title={item.name}
      detail={already.includes(item.id) ? `${item.detail} · In this routine` : item.detail}
      value={item.tag ?? undefined}
      selected={ticked?.includes(item.id)}
      accessibilityHint={rowHint}
      onPress={() => {
        onPick(item.id)
        if (ticked !== undefined) return
        setText('')
        setFilters(NO_FILTERS)
      }}
    />
  )
  return (
    <View style={styles.body}>
      <TextField
        label="Search exercises"
        value={text}
        onChangeText={setText}
        autoCorrect={false}
        // Also hides the suggestion bar, which takes a row's worth of the list.
        spellCheck={false}
        autoCapitalize="none"
        returnKeyType="search"
        clearButtonMode="while-editing"
      />
      <ExerciseChips chips={list.chips} filters={filters} onFilters={setFilters} />
      {blank && blankHeader}
      {list.noMatch !== null && <Text tone="secondary">{list.noMatch}</Text>}
      <ExtraMatches title="Did you mean" rows={list.didYouMean} renderRow={row} />
      {list.rows.map(row)}
      {list.hidden > 0 && (
        <Text tone="secondary">{list.hidden} more. Search or pick a chip to narrow the list.</Text>
      )}
      <ExtraMatches title="Similar exercises" rows={list.similar} renderRow={row} />
    </View>
  )
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
  chipRows: { gap: spacing.sm },
  chips: { gap: spacing.sm },
  section: { gap: spacing.sm, paddingTop: spacing.md },
})
