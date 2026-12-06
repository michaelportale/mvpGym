import { Text as RNText, type TextProps } from 'react-native'
import { colors, type TextVariant, textStyles } from '../theme/tokens.ts'

const TONES = {
  primary: colors.text,
  secondary: colors.textSecondary,
  accent: colors.accent,
  danger: colors.danger,
  onAccent: colors.onAccent,
} as const

export type TextTone = keyof typeof TONES

/** Themed text: a type-scale variant (with its Dynamic Type cap) and a tone. */
export function Text({
  variant = 'body',
  tone = 'primary',
  style,
  ...props
}: TextProps & { variant?: TextVariant; tone?: TextTone }) {
  const { maxScale, ...type } = textStyles[variant]
  return (
    <RNText
      maxFontSizeMultiplier={maxScale}
      {...props}
      style={[type, { color: TONES[tone] }, style]}
    />
  )
}
