import { pyramidLabel } from '@mvpgym/core'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import { setsWords } from '../../a11y/labels.ts'
import { useView } from '../../app-context.tsx'
import { STACK_FONT_SCALE, spacing } from '../../theme/tokens.ts'
import { Text } from '../../ui/index.ts'
import { lookupOf } from '../train/session-model.ts'
import { routineOf } from './plan-model.ts'

/** What a workout holds: each exercise with its sets and reps, one VoiceOver stop per line. */
export function WorkoutContents({ routineId }: { routineId: string }) {
  const view = useView()
  // Beside the sets, large text would break a name mid-word.
  const stacked = useWindowDimensions().fontScale >= STACK_FONT_SCALE
  const lookup = lookupOf(view)
  const items = routineOf(view, routineId)?.items ?? []
  if (items.length === 0) return <Text tone="secondary">No exercises yet. Add some first.</Text>
  return (
    <View style={styles.list}>
      {items.map((item) => {
        const name = lookup(item.exerciseId)?.name ?? 'Exercise no longer in your library'
        return (
          <View
            key={item.id}
            accessible
            accessibilityLabel={`${name}, ${setsWords(item)}`}
            style={styles.line}
          >
            <Text style={stacked ? styles.ownLine : styles.name}>{name}</Text>
            <Text variant="secondary" tone="secondary">
              {pyramidLabel(item)}
            </Text>
          </View>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  // Wraps, so a long name or large text puts the sets on their own line.
  line: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: spacing.md,
  },
  name: { flexGrow: 1, flexShrink: 1 },
  ownLine: { width: '100%' },
})
