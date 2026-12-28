import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { MIN_TARGET, spacing } from '../../theme/tokens.ts'
import { Tap, Text } from '../../ui/index.ts'

/** A card's heading with its controls at the right; they wrap below it at large text sizes. */
export function CardHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <View style={styles.header}>
      <Text variant="headline" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {children}
    </View>
  )
}

/** A quiet accent control for a card's heading. */
export function HeaderButton({
  title,
  accessibilityLabel,
  accessibilityHint,
  icon,
  onPress,
}: {
  title: string
  accessibilityLabel: string
  accessibilityHint?: string
  icon?: ReactNode
  onPress: () => void
}) {
  return (
    <Tap
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      style={styles.button}
    >
      <Text variant="secondary" tone="accent">
        {title}
      </Text>
      {icon}
    </Tap>
  )
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.lg,
  },
  title: { flexGrow: 1 },
  button: {
    minHeight: MIN_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
})
