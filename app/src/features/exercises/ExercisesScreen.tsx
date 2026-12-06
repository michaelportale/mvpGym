import { NO_FILTERS, type SearchFilters } from '@gym-next/core'
import { type ReactNode, useMemo, useState } from 'react'
import { FlatList, ScrollView, StyleSheet, View } from 'react-native'
import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Chip, ListRow, Screen, Text, TextField } from '../../ui/index.ts'
import { CustomExercisesScreen } from '../plan/CustomExercisesScreen.tsx'
import { ownExercises } from '../plan/custom-exercise-model.ts'
import { ExerciseDetailScreen } from './ExerciseDetailScreen.tsx'
import {
  chooseChip,
  type ExerciseListRow,
  exerciseList,
  muscleChipLabel,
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

/** The Exercises tab: search with chip filters over the catalogue and your own exercises. */
export function ExercisesScreen() {
  const view = useView()
  const nav = useNav()
  const [text, setText] = useState('')
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS)
  const own = ownExercises(view)
  const ownKey = JSON.stringify(own)
  // biome-ignore lint/correctness/useExhaustiveDependencies: own is keyed by its content
  const list = useMemo(() => exerciseList(own, { text, filters }), [ownKey, text, filters])
  const open = (id: string) => nav.push(<ExerciseDetailScreen exerciseId={id} />)
  const row = (item: ExerciseListRow) => (
    <ListRow
      key={item.id}
      title={item.name}
      detail={item.detail}
      value={item.tag ?? undefined}
      onPress={() => open(item.id)}
    />
  )
  return (
    <Screen title="Exercises" scroll={false}>
      <TextField
        label="Search exercises"
        value={text}
        onChangeText={setText}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        clearButtonMode="while-editing"
      />
      <View style={styles.chipRows}>
        <ChipRow>
          {list.chips.muscle.map((muscle) => (
            <Chip
              key={muscle ?? 'all'}
              label={muscleChipLabel(muscle)}
              selected={filters.muscle === muscle}
              onPress={() => setFilters(chooseChip(filters, 'muscle', muscle))}
            />
          ))}
        </ChipRow>
        {list.chips.equipment.length > 0 && (
          <ChipRow>
            {list.chips.equipment.map((chip) => (
              <Chip
                key={chip.value}
                label={chip.label}
                selected={filters.equipment === chip.value}
                onPress={() => setFilters(chooseChip(filters, 'equipment', chip.value))}
              />
            ))}
          </ChipRow>
        )}
        {list.chips.mechanic.length > 0 && (
          <ChipRow>
            {list.chips.mechanic.map((chip) => (
              <Chip
                key={chip.value}
                label={chip.label}
                selected={filters.mechanic === chip.value}
                onPress={() => setFilters(chooseChip(filters, 'mechanic', chip.value))}
              />
            ))}
          </ChipRow>
        )}
      </View>
      <FlatList
        style={styles.list}
        data={list.rows}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => row(item)}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        initialNumToRender={20}
        windowSize={11}
        ListHeaderComponent={
          <Button
            variant="secondary"
            title="Your exercises"
            onPress={() => nav.push(<CustomExercisesScreen />)}
          />
        }
        ListEmptyComponent={
          list.noMatch === null ? undefined : (
            <View style={styles.section}>
              <Text tone="secondary">{list.noMatch}</Text>
              {list.didYouMean.length > 0 && (
                <>
                  <Text variant="headline" accessibilityRole="header">
                    Did you mean
                  </Text>
                  {list.didYouMean.map(row)}
                </>
              )}
            </View>
          )
        }
        ListFooterComponent={
          list.similar.length === 0 ? undefined : (
            <View style={styles.section}>
              <Text variant="headline" accessibilityRole="header">
                Similar exercises
              </Text>
              {list.similar.map(row)}
            </View>
          )
        }
      />
    </Screen>
  )
}

const styles = StyleSheet.create({
  chipRows: { gap: spacing.sm },
  chips: { gap: spacing.sm },
  list: { flex: 1 },
  section: { gap: spacing.sm, paddingTop: spacing.md },
})
