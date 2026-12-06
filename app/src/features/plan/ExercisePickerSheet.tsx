import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useView } from '../../app-context.tsx'
import { spacing } from '../../theme/tokens.ts'
import { Button, ListRow, Sheet, Text, TextField } from '../../ui/index.ts'
import { EQUIPMENT_NAMES, searchTagged, words } from './custom-exercise-model.ts'

const LIMIT = 40

/** Search your exercises (tagged "Yours") and the catalogue; tapping one returns its id. */
export function ExercisePickerSheet({
  visible,
  title,
  onClose,
  onPick,
  onNew,
}: {
  visible: boolean
  title: string
  onClose: () => void
  onPick: (exerciseId: string) => void
  /** "New exercise": the caller opens the custom exercise form. */
  onNew?: () => void
}) {
  const view = useView()
  const [query, setQuery] = useState('')
  const results = visible ? searchTagged(view, query, LIMIT) : []
  return (
    <Sheet visible={visible} title={title} onClose={onClose}>
      <View style={styles.body}>
        <TextField
          label="Search exercises"
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
        />
        {onNew !== undefined && <Button variant="secondary" title="New exercise" onPress={onNew} />}
        {results.length === 0 ? (
          <Text tone="secondary">No exercise matches “{query}”.</Text>
        ) : (
          results.map((exercise) => (
            <ListRow
              key={exercise.id}
              title={exercise.name}
              detail={[
                exercise.primary[0] === undefined ? null : words(exercise.primary[0]),
                EQUIPMENT_NAMES[exercise.equipment],
              ]
                .filter((part) => part !== null)
                .join(' · ')}
              value={exercise.tag ?? undefined}
              onPress={() => {
                onPick(exercise.id)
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
