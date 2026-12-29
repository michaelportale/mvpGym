import type { Rest } from '@mvpgym/core'
import { useEffect, useRef } from 'react'
import { AppState, StyleSheet, View } from 'react-native'
import { restLabel } from '../../a11y/labels.ts'
import { useNow } from '../../app-context.tsx'
import { WhyLink } from '../../components/WhyThis.tsx'
import { colors, radii, sizes, spacing } from '../../theme/tokens.ts'
import { Button, FadeIn, Text } from '../../ui/index.ts'
import { type RestTick, restEndedNow } from './feedback.ts'
import { clockText } from './format.ts'
import { type RestControl, restAdjustSeconds, restDock } from './rest-model.ts'

/** How often the countdown redraws. Remaining time always comes from the stored deadline. */
const TICK_MS = 250

/**
 * S4 rest dock: the countdown from the stored deadline, Pause or Resume, minus and plus the adjust
 * step, Skip, and About rest times. An over rest shows "Rest done" (never negative, never
 * replayed) and never logs the next set. A live crossing while the app is active calls `onEnded`
 * once (the rest-ended haptic, S6).
 */
export function RestDock({
  rest,
  onControl,
  onEnded,
  onWhy,
}: {
  rest: Rest
  onControl: (control: RestControl) => void
  onEnded: () => void
  onWhy: () => void
}) {
  const now = useNow(TICK_MS)
  const dock = restDock(rest, now)
  const prev = useRef<RestTick | null>(null)

  const remaining = dock?.remainingMs ?? 0
  const paused = dock?.phase === 'paused'
  useEffect(() => {
    const tick: RestTick = { atMs: now, remainingMs: remaining, paused }
    if (restEndedNow(prev.current, tick, AppState.currentState === 'active')) onEnded()
    prev.current = tick
  }, [now, remaining, paused, onEnded])

  if (dock === null) return null
  const step = restAdjustSeconds()
  const shown = clockText(Math.ceil(dock.remainingMs / 1000) * 1000)
  return (
    <FadeIn>
      <View style={styles.dock}>
        <View style={styles.top}>
          <Text
            variant="number"
            style={styles.fill}
            accessibilityRole="timer"
            accessibilityLabel={restLabel(dock.phase, dock.remainingMs)}
          >
            {dock.phase === 'over'
              ? 'Rest done'
              : `${dock.phase === 'paused' ? 'Paused' : 'Rest'} ${shown}`}
          </Text>
          {dock.phase === 'over' ? (
            // One row once rest is over, so the next set's Done shows above it in Focus.
            <Button variant="secondary" title="Dismiss" onPress={() => onControl('skip')} />
          ) : (
            <WhyLink title="About rest times" onPress={onWhy} />
          )}
        </View>
        {dock.phase !== 'over' && (
          <View style={styles.controls}>
            <Button
              variant="secondary"
              title={`−${step} s`}
              accessibilityLabel={`${step} seconds less rest`}
              onPress={() => onControl('minus')}
            />
            <Button
              variant="secondary"
              title={dock.phase === 'paused' ? 'Resume' : 'Pause'}
              accessibilityLabel={dock.phase === 'paused' ? 'Resume rest' : 'Pause rest'}
              onPress={() => onControl(dock.phase === 'paused' ? 'resume' : 'pause')}
            />
            <Button
              variant="secondary"
              title={`+${step} s`}
              accessibilityLabel={`${step} seconds more rest`}
              onPress={() => onControl('plus')}
            />
            <Button
              variant="secondary"
              title="Skip"
              accessibilityLabel="Skip rest"
              onPress={() => onControl('skip')}
            />
          </View>
        )}
      </View>
    </FadeIn>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  dock: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.md,
    borderWidth: sizes.border,
    borderColor: colors.accentRest,
    backgroundColor: colors.surface,
  },
  top: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  controls: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
