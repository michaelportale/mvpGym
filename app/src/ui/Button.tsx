import { StyleSheet } from 'react-native'
import { colors, radii, sizes, spacing } from '../theme/tokens.ts'
import { Tap } from './Tap.tsx'
import { Text } from './Text.tsx'

export type ButtonVariant = 'primary' | 'secondary' | 'destructive'

export interface ButtonProps {
  title: string
  onPress: () => void
  /** primary: full-width accent fill, one per screen. */
  variant?: ButtonVariant
  disabled?: boolean
  /** Spoken instead of the title when the title alone is ambiguous (e.g. "Move Squat up"). */
  accessibilityLabel?: string
  accessibilityHint?: string
}

export function Button({
  title,
  onPress,
  variant = 'primary',
  disabled,
  accessibilityLabel,
  accessibilityHint,
}: ButtonProps) {
  return (
    <Tap
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: disabled === true }}
      style={[styles.base, variant === 'primary' ? styles.primary : styles.quiet]}
    >
      <Text
        variant="button"
        tone={variant === 'primary' ? 'onAccent' : variant === 'destructive' ? 'danger' : 'primary'}
      >
        {title}
      </Text>
    </Tap>
  )
}

const styles = StyleSheet.create({
  base: {
    minHeight: sizes.button,
    borderRadius: radii.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: colors.accent, alignSelf: 'stretch' },
  quiet: { backgroundColor: colors.surfaceRaised },
})
