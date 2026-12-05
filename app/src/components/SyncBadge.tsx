import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { EngineHost } from '../sync/engine-host.ts'
import { syncLabel } from '../sync/sync-status.ts'
import { useSyncStatus } from '../sync/use-sync-status.ts'

/** Sync state, pending count and time since the last sync; tap to see and discard quarantined writes. */
export function SyncBadge({ host }: { host: EngineHost }) {
  const status = useSyncStatus(host)
  const [now, setNow] = useState(Date.now())
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  const stuck = status.quarantined.length
  return (
    <View>
      <Pressable accessibilityRole="button" onPress={() => setOpen(!open)} style={styles.badge}>
        <Text style={styles.label}>
          {syncLabel(status, now)}
          {stuck > 0 ? ` · ${stuck} failed` : ''}
        </Text>
      </Pressable>
      {open &&
        status.quarantined.map((m) => (
          <View key={m.id} style={styles.row}>
            <Text style={styles.rowText}>
              {m.name}: {m.error ?? 'rejected'}
            </Text>
            <Pressable accessibilityRole="button" onPress={() => host.engine.discard(m.id)}>
              <Text style={styles.discard}>Discard</Text>
            </Pressable>
          </View>
        ))}
    </View>
  )
}

const styles = StyleSheet.create({
  badge: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 12, backgroundColor: '#eee' },
  label: { fontSize: 13, color: '#333' },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, gap: 12 },
  rowText: { fontSize: 13, flexShrink: 1 },
  discard: { fontSize: 13, color: '#b00020', fontWeight: '600' },
})
