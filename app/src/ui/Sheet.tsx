import type { ReactNode } from 'react'
import { Modal, ScrollView, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { usePrefs } from '../app-context.tsx'
import { colors, MIN_TARGET, radii, spacing } from '../theme/tokens.ts'
import { Tap } from './Tap.tsx'
import { Text } from './Text.tsx'

export interface SheetProps {
  visible: boolean
  title: string
  onClose: () => void
  /** Called once the sheet has finished closing (iOS); see useAfterDismiss. */
  onDismissed?: () => void
  /** The header button's word. "Close" where the sheet has its own "Done" that saves. */
  closeLabel?: string
  children: ReactNode
}

/**
 * A bottom sheet over a scrim, on an opaque raised surface so the screen behind never shows
 * through (and Reduce Transparency has nothing to swap). It appears instantly under Reduce Motion.
 */
export function Sheet({
  visible,
  title,
  onClose,
  onDismissed,
  closeLabel = 'Done',
  children,
}: SheetProps) {
  const prefs = usePrefs()
  const insets = useSafeAreaInsets()
  return (
    <Modal
      visible={visible}
      transparent
      animationType={prefs.reduceMotion ? 'none' : 'slide'}
      onRequestClose={onClose}
      onDismiss={onDismissed}
    >
      <View style={styles.backdrop}>
        <Tap
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityLabel={`Close ${title}`}
        />
        <View
          accessibilityViewIsModal
          style={[styles.panel, { paddingBottom: insets.bottom + spacing.lg }]}
        >
          <View style={styles.header}>
            <Text variant="headline" accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <Tap onPress={onClose} accessibilityLabel={closeLabel} style={styles.done}>
              <Text variant="button" tone="accent">
                {closeLabel}
              </Text>
            </Tap>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim },
  panel: {
    maxHeight: '85%',
    backgroundColor: colors.surfaceRaised,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    gap: spacing.md,
  },
  header: { flexDirection: 'row', alignItems: 'center' },
  title: { flex: 1 },
  done: { minHeight: MIN_TARGET, justifyContent: 'center', paddingHorizontal: spacing.sm },
})
