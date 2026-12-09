import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { spacing } from '../../theme/tokens.ts'
import { Chip, Text } from '../../ui/index.ts'
import { effortOf, type RateTarget, rateSession } from './load-model.ts'

export const EFFORTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const
export const EFFORT_SCALE =
  'How hard the whole session felt: 0 is rest, 10 is the hardest you could go.'

/** Eleven chips, 0 to 10. Tapping the chosen one again clears it. */
export function EffortChips({
  value,
  onChange,
}: {
  value: number | null
  onChange: (next: number | null) => void
}) {
  return (
    <View style={styles.chips}>
      {EFFORTS.map((rpe) => (
        <Chip
          key={rpe}
          label={String(rpe)}
          accessibilityLabel={`Effort ${rpe} of 10`}
          selected={value === rpe}
          onPress={() => onChange(value === rpe ? null : rpe)}
        />
      ))}
    </View>
  )
}

/** The chips bound to one stored session: one tap saves the rating. */
export function SessionEffort({ target }: { target: RateTarget }) {
  const host = useHost()
  const view = useView()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const value = effortOf(view, target)
  if (value === undefined) return null

  function rate(next: number | null) {
    if (rateSession(host.engine, target, next).status !== 'saved') {
      haptics.play('write-failed')
      announcer.failure('Could not save on this phone. Try again.')
      return
    }
    announcer.success(next === null ? 'Effort cleared' : `Effort ${next} of 10`)
  }

  return (
    <>
      <EffortChips value={value} onChange={rate} />
      <Text variant="caption" tone="secondary">
        {EFFORT_SCALE}
      </Text>
    </>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
