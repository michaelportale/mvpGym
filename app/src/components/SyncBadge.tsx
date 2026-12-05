import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useHost, useNow } from '../app-context.tsx'
import { syncLabel } from '../sync/sync-status.ts'
import { useSyncStatus } from '../sync/use-sync-status.ts'
import { colors, radii, sizes, spacing } from '../theme/tokens.ts'
import { Button, confirm, ListRow, Sheet, Tap, Text } from '../ui/index.ts'

/** Sync state, pending count and time since the last sync; tap to see and discard held writes. */
export function SyncBadge() {
  const host = useHost()
  const status = useSyncStatus(host)
  const now = useNow(30_000)
  const [open, setOpen] = useState(false)
  const held = status.quarantined
  const label = `${syncLabel(status, now)}${held.length > 0 ? ` · ${held.length} held` : ''}`

  async function discard(id: string, name: string) {
    const ok = await confirm({
      title: `Discard ${name}?`,
      message: 'The server refused this change. Discarding removes it from this phone.',
      confirmLabel: 'Discard',
      destructive: true,
    })
    if (ok) host.engine.discard(id)
  }

  return (
    <>
      <Tap
        onPress={() => setOpen(true)}
        style={styles.badge}
        accessibilityLabel={`Sync: ${label}`}
        accessibilityHint="Shows sync details"
      >
        <Text variant="caption" tone={held.length > 0 ? 'danger' : 'secondary'} numberOfLines={1}>
          {label}
        </Text>
      </Tap>
      <Sheet visible={open} title="Sync" onClose={() => setOpen(false)}>
        <View style={styles.sheet}>
          <Text variant="body">{label}</Text>
          {held.length === 0 ? (
            <Text variant="secondary" tone="secondary">
              Nothing is held back.
            </Text>
          ) : (
            held.map((m) => (
              <View key={m.id} style={styles.held}>
                <ListRow title={m.name} detail={m.error ?? 'Refused by the server'} />
                <Button
                  variant="destructive"
                  title={`Discard ${m.name}`}
                  onPress={() => void discard(m.id, m.name)}
                />
              </View>
            ))
          )}
        </View>
      </Sheet>
    </>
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
  sheet: { gap: spacing.md, paddingBottom: spacing.lg },
  held: { gap: spacing.sm },
})
