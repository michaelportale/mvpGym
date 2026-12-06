import type { KeypadKey } from '@gym-next/core'
import { StyleSheet, View } from 'react-native'
import { loadStepLabel } from '../../a11y/labels.ts'
import { colors, radii, sizes, spacing } from '../../theme/tokens.ts'
import { Button, Tap, Text } from '../../ui/index.ts'

const ROWS: KeypadKey[][] = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['.', '0', 'backspace'],
]

const KEY_LABEL: Partial<Record<KeypadKey, string>> = {
  '.': 'Decimal point',
  backspace: 'Delete',
}

/**
 * S16 keypad inside the set sheet (the system keyboard never covers the field): the first key
 * replaces the value, one decimal for load, reps stay whole, six characters at most (core
 * pressKey). For load, chips move by one and two load steps.
 */
export function Keypad({
  mode,
  step,
  unit,
  onKey,
  onChip,
  onClose,
}: {
  mode: 'load' | 'reps'
  /** The load step, for the chips. */
  step: number
  unit: 'kg' | 'lb'
  onKey: (key: KeypadKey) => void
  onChip: (steps: number) => void
  onClose: () => void
}) {
  return (
    <View style={styles.pad}>
      {mode === 'load' && (
        <View style={styles.chips}>
          {[-2, -1, 1, 2].map((steps) => {
            const amount = Number((Math.abs(steps) * step).toFixed(3))
            return (
              <Tap
                key={steps}
                onPress={() => onChip(steps)}
                accessibilityLabel={loadStepLabel(steps, amount, unit)}
                style={styles.chip}
              >
                <Text variant="number">{`${steps < 0 ? '−' : '+'}${amount}`}</Text>
              </Tap>
            )
          })}
        </View>
      )}
      {ROWS.map((row) => (
        <View key={row.join('')} style={styles.row}>
          {row.map((key) =>
            key === '.' && mode === 'reps' ? (
              <View key={key} style={styles.key} />
            ) : (
              <Tap
                key={key}
                onPress={() => onKey(key)}
                accessibilityLabel={KEY_LABEL[key] ?? key}
                style={styles.key}
              >
                <Text variant="title">{key === 'backspace' ? '⌫' : key}</Text>
              </Tap>
            ),
          )}
        </View>
      ))}
      <Button variant="secondary" title="Done typing" onPress={onClose} />
    </View>
  )
}

const styles = StyleSheet.create({
  pad: { gap: spacing.sm },
  chips: { flexDirection: 'row', gap: spacing.sm },
  chip: {
    flex: 1,
    minHeight: sizes.field,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.sm,
    backgroundColor: colors.surfaceRaised,
  },
  row: { flexDirection: 'row', gap: spacing.sm },
  key: {
    flex: 1,
    height: sizes.key,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
    backgroundColor: colors.surfaceRaised,
  },
})
