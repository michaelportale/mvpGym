import { NO_FILTERS, type SearchFilters } from '@gym-next/core'
import { useMemo, useState } from 'react'
import { FlatList, StyleSheet, View } from 'react-native'
import { useView, useViewVersion } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, ListRow, Screen, Text, TextField } from '../../ui/index.ts'
import { CustomExercisesScreen } from '../plan/CustomExercisesScreen.tsx'
import { ownExercises } from '../plan/custom-exercise-model.ts'
import { ExerciseDetailScreen } from './ExerciseDetailScreen.tsx'
import { ExerciseChips, ExtraMatches } from './ExerciseSearch.tsx'
import { type ExerciseListRow, exerciseList, loggedExerciseIds } from './exercises-model.ts'

/** The Exercises tab: search with chip filters over the catalogue and your own exercises. */
export function ExercisesScreen() {
  const view = useView()
  const nav = useNav()
  const [text, setText] = useState('')
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS)
  const own = ownExercises(view)
  const ownKey = JSON.stringify(own)
  const version = useViewVersion()
  // biome-ignore lint/correctness/useExhaustiveDependencies: the view changes in place; version marks it
  const used = useMemo(() => loggedExerciseIds(view), [view, version])
  // biome-ignore lint/correctness/useExhaustiveDependencies: own is keyed by its content
  const list = useMemo(
    () => exerciseList(own, { text, filters }, undefined, used),
    [ownKey, used, text, filters],
  )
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
    <Screen title="Exercises" sync scroll={false}>
      <TextField
        label="Search exercises"
        value={text}
        onChangeText={setText}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        clearButtonMode="while-editing"
      />
      <ExerciseChips chips={list.chips} filters={filters} onFilters={setFilters} />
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
              <ExtraMatches title="Did you mean" rows={list.didYouMean} renderRow={row} />
            </View>
          )
        }
        ListFooterComponent={
          <ExtraMatches title="Similar exercises" rows={list.similar} renderRow={row} />
        }
      />
    </Screen>
  )
}

const styles = StyleSheet.create({
  list: { flex: 1 },
  section: { gap: spacing.sm, paddingTop: spacing.md },
})
