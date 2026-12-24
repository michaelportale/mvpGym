import { StyleSheet } from 'react-native'
import { useHost, useNow } from '../app-context.tsx'
import { DiagnosticsScreen } from '../features/diagnostics/DiagnosticsScreen.tsx'
import { useNav } from '../nav/nav-context.ts'
import { syncLabel } from '../sync/sync-status.ts'
import { useSyncStatus } from '../sync/use-sync-status.ts'
import { colors, radii, sizes, spacing } from '../theme/tokens.ts'
import { Tap, Text } from '../ui/index.ts'

/** Sync state, pending count and time since the last sync; tap for Diagnostics (F1). */
export function SyncBadge() {
  const host = useHost()
  const nav = useNav()
  const status = useSyncStatus(host)
  const now = useNow(30_000)
  const held = status.quarantined.length + status.blocked
  const label = `${syncLabel(status, now)}${held > 0 ? ` · ${held} held` : ''}`
  const attention = held > 0 || status.state === 'unbound' || status.storageFull

  return (
    <Tap
      onPress={() => nav.push(<DiagnosticsScreen />)}
      style={styles.badge}
      accessibilityLabel={`Sync: ${label}`}
      accessibilityHint="Opens Diagnostics: sync details and held changes"
    >
      <Text variant="caption" tone={attention ? 'danger' : 'secondary'} numberOfLines={1}>
        {label}
      </Text>
    </Tap>
  )
}

const styles = StyleSheet.create({
  badge: {
    maxWidth: sizes.syncBadgeMaxWidth,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceRaised,
  },
})
