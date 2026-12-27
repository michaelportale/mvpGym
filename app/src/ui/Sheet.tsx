import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Modal, ScrollView, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { usePrefs } from '../app-context.tsx'
import { colors, MIN_TARGET, radii, spacing } from '../theme/tokens.ts'
import { ChevronLeftIcon } from './icons.tsx'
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
  /** A sheet with steps shows Back beside the title while there is one to go back to. */
  onBack?: (() => void) | undefined
  /** The step showing; another one starts scrolled to its top. */
  step?: string
  /** Why the last action did not work, under the title so it shows however far the list scrolls. */
  error?: string | null
  /**
   * Rises above the keyboard. For a short sheet with a field, which the keyboard would cover
   * whole; without it only the scrolled content is inset.
   */
  liftForKeyboard?: boolean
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
  onBack,
  step,
  error,
  liftForKeyboard = false,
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
      <KeyboardAvoidingView behavior="padding" enabled={liftForKeyboard} style={styles.backdrop}>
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
            {onBack !== undefined && (
              <Tap onPress={onBack} accessibilityLabel="Back" style={styles.back}>
                <ChevronLeftIcon color={colors.accent} />
              </Tap>
            )}
            <Text variant="headline" accessibilityRole="header" style={styles.title}>
              {title}
            </Text>
            <Tap onPress={onClose} accessibilityLabel={closeLabel} style={styles.done}>
              <Text variant="button" tone="accent">
                {closeLabel}
              </Text>
            </Tap>
          </View>
          {error != null && (
            <Text tone="danger" accessibilityLiveRegion="polite">
              {error}
            </Text>
          )}
          <ScrollView
            key={step}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets={!liftForKeyboard}
          >
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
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
  back: { minWidth: MIN_TARGET, minHeight: MIN_TARGET, justifyContent: 'center' },
  done: { minHeight: MIN_TARGET, justifyContent: 'center', paddingHorizontal: spacing.sm },
})
