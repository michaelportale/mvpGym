import { type AccessibilityActionEvent, StyleSheet, View } from 'react-native'
import { colors, radii, sizes, spacing } from '../theme/tokens.ts'
import { Tap } from './Tap.tsx'
import { Text } from './Text.tsx'

export interface StepperProps {
  /** What is adjusted, e.g. "Load". */
  label: string
  /** The value in words for VoiceOver and on screen, e.g. "75 pounds" or "not set". */
  valueText: string
  /** Shown instead of `valueText` when given (e.g. "75 lb"); VoiceOver still reads valueText. */
  display?: string
  onIncrement: () => void
  onDecrement: () => void
}

/**
 * One adjustable element (F4.3): VoiceOver swipes up and down to change it, sighted users tap
 * minus and plus. The step rules belong to the caller (core's stepLoad/stepReps).
 */
export function Stepper({ label, valueText, display, onIncrement, onDecrement }: StepperProps) {
  const onAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === 'increment') onIncrement()
    if (event.nativeEvent.actionName === 'decrement') onDecrement()
  }
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: valueText }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={onAction}
      style={styles.row}
    >
      <Tap onPress={onDecrement} style={styles.key} accessible={false}>
        <Text variant="title">−</Text>
      </Tap>
      <View style={styles.value}>
        <Text variant="caption" tone="secondary">
          {label}
        </Text>
        <Text variant="number">{display ?? valueText}</Text>
      </View>
      <Tap onPress={onIncrement} style={styles.key} accessible={false}>
        <Text variant="title">+</Text>
      </Tap>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  key: {
    width: sizes.key,
    height: sizes.key,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  value: { flex: 1, alignItems: 'center' },
})
