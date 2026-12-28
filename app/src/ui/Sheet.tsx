import type { ReactNode } from 'react'
import {
  KeyboardAvoidingView,
  Modal,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { usePrefs } from '../app-context.tsx'
import { colors, MIN_TARGET, radii, STACK_FONT_SCALE, sizes, spacing } from '../theme/tokens.ts'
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
   * whole, or one with a footer; without it only the scrolled content is inset.
   */
  liftForKeyboard?: boolean
  /** Pinned under the scrolling content; with `liftForKeyboard` it stays above the keyboard. */
  footer?: ReactNode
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
  footer,
  children,
}: SheetProps) {
  const prefs = usePrefs()
  const insets = useSafeAreaInsets()
  // Beside the buttons, large text would break a title mid-word; it gets a line of its own, above
  // them so it is also read first.
  const stacked = useWindowDimensions().fontScale >= STACK_FONT_SCALE
  const heading = (
    <Text variant="headline" accessibilityRole="header" style={!stacked && styles.title}>
      {title}
    </Text>
  )
  return (
    <Modal
      visible={visible}
      transparent
      animationType={prefs.reduceMotion ? 'none' : 'slide'}
      onRequestClose={onClose}
      onDismiss={onDismissed}
    >
      <KeyboardAvoidingView
        behavior="padding"
        enabled={liftForKeyboard}
        // The keyboard covers the home indicator's inset, which would only waste room above it.
        keyboardVerticalOffset={-insets.bottom}
        style={styles.backdrop}
      >
        <View pointerEvents="none" style={styles.scrim} />
        <Tap
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityLabel={`Close ${title}`}
        />
        <View
          accessibilityViewIsModal
          style={[styles.panel, { paddingBottom: insets.bottom + spacing.lg }]}
        >
          {stacked && heading}
          <View style={styles.header}>
            {onBack !== undefined && (
              <Tap onPress={onBack} accessibilityLabel="Back" style={styles.back}>
                <ChevronLeftIcon color={colors.accent} />
              </Tap>
            )}
            {stacked ? <View style={styles.title} /> : heading}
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
            // Over a footer the keyboard leaves few rows to see, so scrolling them puts it away.
            keyboardDismissMode={footer === undefined ? 'none' : 'on-drag'}
          >
            {children}
          </ScrollView>
          {footer}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  // Wider than the screen by a hair on purpose. UIKit takes a translucent view of exactly the
  // screen's size for a dimming view, which it treats as modal, and remembers that for the native
  // view. React Native reuses that view in the next sheet, where it hid everything from VoiceOver.
  scrim: {
    position: 'absolute',
    top: -sizes.border,
    bottom: -sizes.border,
    left: -sizes.border,
    right: -sizes.border,
    backgroundColor: colors.scrim,
  },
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
