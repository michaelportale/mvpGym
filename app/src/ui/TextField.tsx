import { StyleSheet, TextInput, type TextInputProps, View } from 'react-native'
import { colors, radii, sizes, spacing, textStyles } from '../theme/tokens.ts'
import { Text } from './Text.tsx'

export interface TextFieldProps extends Omit<TextInputProps, 'style' | 'placeholderTextColor'> {
  /** Shown above the field and read by VoiceOver. */
  label: string
  /** Shown under the field and read as part of its label. */
  error?: string | null
}

export function TextField({ label, error, ...props }: TextFieldProps) {
  const { maxScale, ...type } = textStyles.body
  return (
    <View style={styles.field}>
      <Text
        variant="caption"
        tone="secondary"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {label}
      </Text>
      <TextInput
        accessibilityLabel={error ? `${label}, ${error}` : label}
        maxFontSizeMultiplier={maxScale}
        placeholderTextColor={colors.textSecondary}
        selectionColor={colors.accent}
        keyboardAppearance="dark"
        {...props}
        style={[type, styles.input, error ? styles.invalid : null]}
      />
      {error ? (
        <Text variant="secondary" tone="danger" accessibilityElementsHidden>
          {error}
        </Text>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  field: { gap: spacing.xs },
  input: {
    minHeight: sizes.field,
    color: colors.text,
    backgroundColor: colors.surfaceRaised,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderWidth: sizes.border,
    borderColor: colors.separator,
  },
  invalid: { borderColor: colors.danger },
})
