import type { ReactNode } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { SquawkButton } from '../components/SquawkButton.tsx'
import { SyncBadge } from '../components/SyncBadge.tsx'
import { useNav } from '../nav/nav-context.ts'
import { colors, MIN_TARGET, spacing } from '../theme/tokens.ts'
import { ChevronLeftIcon, GearIcon } from './icons.tsx'
import { Tap } from './Tap.tsx'
import { Text } from './Text.tsx'

export interface ScreenProps {
  title: string
  /** Show the SyncBadge in the header (Today, Train, Plan, and Settings while it is the root). */
  sync?: boolean
  /** Scrolls by default; pass false for a screen that lays out its own fixed regions. */
  scroll?: boolean
  /** F3: show the squawk button (Train and Progress), naming this screen in the note. */
  squawk?: string
  children: ReactNode
}

/**
 * A screen inside the navigator: safe area, a header with Back below a stack's root and the
 * Settings gear on a tab root, a large title, then the content (scrolling, keyboard-aware).
 */
export function Screen({ title, sync = false, scroll = true, squawk, children }: ScreenProps) {
  const nav = useNav()
  const insets = useSafeAreaInsets()
  const bottom = nav.hasTabBar ? 0 : insets.bottom
  const content = scroll ? (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={[styles.content, { paddingBottom: bottom + spacing.xl }]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.fill, styles.content, { paddingBottom: bottom }]}>{children}</View>
  )
  return (
    <View style={[styles.fill, { paddingTop: insets.top }]}>
      <View style={styles.bar}>
        {nav.canGoBack && (
          <Tap onPress={nav.pop} accessibilityLabel="Back" style={styles.barButton}>
            <ChevronLeftIcon color={colors.accent} />
          </Tap>
        )}
        <View style={styles.fill} />
        {squawk !== undefined && <SquawkButton screen={squawk} />}
        {sync && <SyncBadge />}
        {nav.openSettings !== null && (
          <Tap onPress={nav.openSettings} accessibilityLabel="Settings" style={styles.barButton}>
            <GearIcon color={colors.textSecondary} />
          </Tap>
        )}
      </View>
      <Text variant="title" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {content}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: {
    minHeight: MIN_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
    gap: spacing.sm,
  },
  barButton: {
    minWidth: MIN_TARGET,
    minHeight: MIN_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  content: { paddingHorizontal: spacing.lg, gap: spacing.lg },
})
