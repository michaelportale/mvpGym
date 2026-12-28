import { StyleSheet, useWindowDimensions, View } from 'react-native'
import {
  type MoveDirection,
  movedAnnouncement,
  moveLabel,
  moveRefusedAnnouncement,
} from '../../a11y/labels.ts'
import { useAnnouncer } from '../../app-context.tsx'
import { STACK_FONT_SCALE, spacing } from '../../theme/tokens.ts'
import { Button, Text } from '../../ui/index.ts'
import type { moveRoutine } from './plan-model.ts'
import type { moveInLoop } from './schedule-model.ts'
import { useWriteFeedback } from './use-plan.ts'

/** A list while it is being put in order: each row with Up and Down, and the new place announced. */
export function ReorderRows({
  rows,
  onMove,
}: {
  rows: readonly { id: string; name: string }[]
  onMove: (id: string, delta: number) => ReturnType<typeof moveRoutine | typeof moveInLoop>
}) {
  const announcer = useAnnouncer()
  // Beside the buttons, large text would squeeze a name to a letter a line.
  const stacked = useWindowDimensions().fontScale >= STACK_FONT_SCALE
  const feedback = useWriteFeedback()

  function move(id: string, name: string, direction: MoveDirection) {
    const result = onMove(id, direction === 'up' ? -1 : 1)
    if (result.status === 'unchanged') announcer.say(moveRefusedAnnouncement(name, direction))
    else if (feedback.report(result) && 'position' in result)
      announcer.say(movedAnnouncement(name, result.position + 1))
  }

  return (
    <View style={styles.rows}>
      {feedback.error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {feedback.error}
        </Text>
      )}
      {rows.map(({ id, name }, index) => (
        <View key={id} style={styles.row}>
          <Text style={stacked ? styles.ownLine : styles.name}>{name}</Text>
          <Button
            variant="secondary"
            title="Up"
            accessibilityLabel={moveLabel(name, 'up')}
            disabled={index === 0}
            onPress={() => move(id, name, 'up')}
          />
          <Button
            variant="secondary"
            title="Down"
            accessibilityLabel={moveLabel(name, 'down')}
            disabled={index === rows.length - 1}
            onPress={() => move(id, name, 'down')}
          />
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  rows: { gap: spacing.sm },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  name: { flexGrow: 1, flexShrink: 1 },
  ownLine: { width: '100%' },
})
