import { StyleSheet, View } from 'react-native'
import { spacing } from '../theme/tokens.ts'
import { Button } from './Button.tsx'
import { Text } from './Text.tsx'

export interface EmptyProps {
  title: string
  message?: string
  action?: { title: string; onPress: () => void }
}

/** An honest empty or not-yet-loaded state, with at most one way forward. */
export function Empty({ title, message, action }: EmptyProps) {
  return (
    <View style={styles.empty}>
      <Text variant="headline" style={styles.center}>
        {title}
      </Text>
      {message !== undefined && (
        <Text variant="secondary" tone="secondary" style={styles.center}>
          {message}
        </Text>
      )}
      {action !== undefined && (
        <Button variant="secondary" title={action.title} onPress={action.onPress} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  empty: { paddingVertical: spacing.xxl, gap: spacing.md, alignItems: 'center' },
  center: { textAlign: 'center' },
})
