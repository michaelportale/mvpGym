import { type Exercise, searchExercises } from '@gym-next/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useView } from '../../app-context.tsx'
import { spacing } from '../../theme/tokens.ts'
import { ListRow, Sheet, Text, TextField } from '../../ui/index.ts'
import { customExercises, lookupOf, missingItems } from './session-model.ts'

const LIMIT = 30

/** Search your exercises and the catalogue; picking one adds it to the session. */
export function AddExerciseSheet({
  visible,
  workoutId,
  onClose,
  onPick,
}: {
  visible: boolean
  workoutId: string
  onClose: () => void
  /** `itemId`: added back from the routine, so its sets are planned from history. */
  onPick: (exercise: Exercise, itemId?: string) => void
}) {
  const view = useView()
  const lookup = lookupOf(view)
  const fromRoutine = visible
    ? missingItems(view, workoutId).flatMap((item) => {
        const exercise = lookup(item.exerciseId)
        return exercise ? [{ item, exercise }] : []
      })
    : []
  const [query, setQuery] = useState('')
  const results = visible ? searchExercises(query, customExercises(view)).slice(0, LIMIT) : []
  return (
    <Sheet visible={visible} title="Add exercise" onClose={onClose}>
      <View style={styles.body}>
        <TextField
          label="Search exercises"
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
        />
        {fromRoutine.length > 0 && query.trim() === '' && (
          <>
            <Text variant="headline" accessibilityRole="header">
              From this routine
            </Text>
            {fromRoutine.map(({ item, exercise }) => (
              <ListRow
                key={item.id}
                title={exercise.name}
                detail={`${item.targetSets} sets, planned from your history`}
                accessibilityHint="Adds it back after the current exercise"
                onPress={() => onPick(exercise, item.id)}
              />
            ))}
            <Text variant="headline" accessibilityRole="header">
              All exercises
            </Text>
          </>
        )}
        {results.length === 0 ? (
          <Text tone="secondary">No exercise matches “{query}”.</Text>
        ) : (
          results.map((exercise) => (
            <ListRow
              key={exercise.id}
              title={exercise.name}
              detail={exercise.equipment}
              accessibilityHint="Adds it after the current exercise"
              onPress={() => {
                onPick(exercise)
                setQuery('')
              }}
            />
          ))
        )}
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
})
