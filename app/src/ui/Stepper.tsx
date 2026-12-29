import { useEffect, useState } from 'react'
import { type AccessibilityActionEvent, StyleSheet, useWindowDimensions, View } from 'react-native'
import {
  colors,
  LINE_HEIGHT,
  radii,
  scaledFontSize,
  sizes,
  spacing,
  textStyles,
} from '../theme/tokens.ts'
import { createHoldRepeat } from './hold-repeat.ts'
import { Tap } from './Tap.tsx'
import { Text } from './Text.tsx'

export interface StepperProps {
  /** What is adjusted, e.g. "Load". */
  label: string
  /** The value in words for VoiceOver and on screen, e.g. "75 pounds" or "not set". */
  valueText: string
  /** Shown over the value instead of `label`, e.g. with the unit; VoiceOver still reads label. */
  caption?: string | undefined
  /** Shown instead of `valueText` when given (e.g. "75 lb"); VoiceOver still reads valueText. */
  display?: string
  onIncrement: () => void
  onDecrement: () => void
  /** S16: false hides the minus and plus keys (a device setting); the value stays. */
  buttons?: boolean
  /** Tapping the value, e.g. to open a keypad. */
  onPressValue?: () => void
  /** Spoken hint for tapping the value. */
  valueHint?: string
  /** Large type, for the Focus view. */
  large?: boolean
}

/**
 * One adjustable element (F4.3): VoiceOver swipes up and down to change it, sighted users tap
 * minus and plus. Holding a key repeats (S16: after 400 ms, about 8 a second); releasing or
 * sliding off stops it without an extra step. The step rules belong to the caller.
 */
export function Stepper({
  label,
  caption,
  valueText,
  display,
  onIncrement,
  onDecrement,
  buttons = true,
  onPressValue,
  valueHint,
  large = false,
}: StepperProps) {
  const [hold] = useState(() => createHoldRepeat({ setTimeout, clearTimeout }))
  useEffect(() => () => hold.pressOut(), [hold])
  const largeHeight =
    LINE_HEIGHT * scaledFontSize(textStyles.display, useWindowDimensions().fontScale)
  const onAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === 'increment') onIncrement()
    if (event.nativeEvent.actionName === 'decrement') onDecrement()
    if (event.nativeEvent.actionName === 'activate') onPressValue?.()
  }
  const value = (
    <>
      <Text variant="caption" tone="secondary">
        {caption ?? label}
      </Text>
      {large ? (
        // One line, shrunk to fit, in a fixed height: what is below stays put while it is typed.
        <View style={[styles.large, { minHeight: largeHeight }]}>
          <Text variant="display" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.4}>
            {display ?? valueText}
          </Text>
        </View>
      ) : (
        <Text variant="number">{display ?? valueText}</Text>
      )}
    </>
  )
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: valueText }}
      accessibilityHint={valueHint}
      accessibilityActions={[
        { name: 'increment' },
        { name: 'decrement' },
        ...(onPressValue ? [{ name: 'activate' }] : []),
      ]}
      onAccessibilityAction={onAction}
      style={styles.row}
    >
      {buttons && (
        <Tap
          onPressIn={() => hold.pressIn(onDecrement)}
          onPressOut={hold.pressOut}
          style={styles.key}
          accessible={false}
        >
          <Text variant="title">−</Text>
        </Tap>
      )}
      {onPressValue ? (
        <Tap onPress={onPressValue} style={styles.value} accessible={false}>
          {value}
        </Tap>
      ) : (
        <View style={styles.value}>{value}</View>
      )}
      {buttons && (
        <Tap
          onPressIn={() => hold.pressIn(onIncrement)}
          onPressOut={hold.pressOut}
          style={styles.key}
          accessible={false}
        >
          <Text variant="title">+</Text>
        </Tap>
      )}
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
  large: { justifyContent: 'center' },
  value: { flex: 1, alignItems: 'center', minHeight: sizes.key, justifyContent: 'center' },
})
