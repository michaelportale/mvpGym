import { StyleSheet } from 'react-native'
import { colors, radii, sizes, spacing } from '../theme/tokens.ts'
import { CheckIcon } from './icons.tsx'
import { Tap } from './Tap.tsx'
import { Text } from './Text.tsx'

export interface ChipProps {
  label: string
  selected: boolean
  onPress: () => void
  /** Spoken instead of a terse label ("3 months" for "3M"). */
  accessibilityLabel?: string
}

/** A filter choice: a tick and an outline mark the chosen one (never colour alone). */
export function Chip({ label, selected, onPress, accessibilityLabel }: ChipProps) {
  return (
    <Tap
      onPress={onPress}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected }}
      style={[styles.chip, selected && styles.selected]}
    >
      {selected && <CheckIcon color={colors.accent} size={sizes.iconSmall} />}
      <Text variant="secondary" tone={selected ? 'accent' : 'primary'}>
        {label}
      </Text>
    </Tap>
  )
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.pill,
    borderWidth: sizes.border,
    borderColor: colors.separator,
    backgroundColor: colors.surface,
  },
  selected: { borderColor: colors.accent },
})
