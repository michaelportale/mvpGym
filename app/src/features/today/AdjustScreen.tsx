import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { WhyLink, WhyThisSheet } from '../../components/WhyThis.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, Chip, Screen, Stepper, Text } from '../../ui/index.ts'
import type { ScheduleWrite } from '../plan/schedule-model.ts'
import {
  acceptPreview,
  adjustDates,
  adjustInit,
  adjustPreview,
  canUndoAdjustment,
  DAY_MARK_NAMES,
  type DayMark,
  markPastDay,
  pastDays,
  reduceAdjust,
  undoAccepted,
} from './adjust-model.ts'
import { useHomeCtx } from './use-today.ts'

const MARKS: readonly DayMark[] = ['missed', 'rest', 'unlogged']

/**
 * Adjust ahead (§9): mark past planned days, tick the dates you have and a time budget, and see
 * the rest of this loop pass laid on them. Only Accept writes (date overrides); Undo restores
 * exactly what it replaced.
 */
export function AdjustScreen() {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const ctx = useHomeCtx()
  const [draft, setDraft] = useState(adjustInit)
  const [message, setMessage] = useState<string | null>(null)
  const [why, setWhy] = useState(false)
  const preview = adjustPreview(view, draft, ctx)
  const past = pastDays(view, ctx)

  function report(result: ScheduleWrite, done: string) {
    const text =
      result.status === 'saved'
        ? done
        : result.status === 'refused'
          ? result.reason
          : 'Not saved. Your phone could not store it.'
    setMessage(text)
    if (result.status === 'saved') announcer.success(text)
    else announcer.failure(text)
    return result.status === 'saved'
  }

  return (
    <Screen title="Adjust ahead">
      {message !== null && <Text accessibilityLiveRegion="polite">{message}</Text>}
      {past.length > 0 && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Past planned days
          </Text>
          <Text variant="secondary" tone="secondary">
            A day with no log is never counted as missed. Mark it if you like.
          </Text>
          {past.map((day) => (
            <View key={day.date} style={styles.block}>
              <Text>{`${day.label} · ${day.name}`}</Text>
              <View style={styles.row}>
                {MARKS.map((mark) => (
                  <Chip
                    key={mark}
                    label={DAY_MARK_NAMES[mark]}
                    selected={day.mark === mark}
                    onPress={() =>
                      report(
                        markPastDay(host.engine, day.date, day.mark === mark ? null : mark, ctx),
                        day.mark === mark ? `${day.label} cleared` : `${day.label} marked`,
                      )
                    }
                  />
                ))}
              </View>
            </View>
          ))}
        </Card>
      )}
      {preview === null ? (
        <Card>
          <Text>
            Adjust ahead lays out a rotation. With a fixed week, open the day in Plan and choose
            Move.
          </Text>
          <Button
            variant="secondary"
            title="Open Plan"
            accessibilityHint="Opens the Plan tab"
            onPress={() => nav.switchTab('plan')}
          />
        </Card>
      ) : (
        <>
          <Card>
            <Text variant="headline" accessibilityRole="header">
              Dates you can train
            </Text>
            <View style={styles.row}>
              {adjustDates(ctx).map((day) => (
                <Chip
                  key={day.date}
                  label={day.label}
                  selected={draft.dates.includes(day.date)}
                  onPress={() => setDraft((d) => reduceAdjust(d, { kind: 'date', date: day.date }))}
                />
              ))}
            </View>
            <Stepper
              label="Time per session"
              valueText={`${draft.budgetMin} minutes`}
              onIncrement={() =>
                setDraft((d) => reduceAdjust(d, { kind: 'budget', minutes: d.budgetMin + 5 }))
              }
              onDecrement={() =>
                setDraft((d) => reduceAdjust(d, { kind: 'budget', minutes: d.budgetMin - 5 }))
              }
            />
            <Text variant="secondary" tone="secondary">
              60 to 90 minutes is the usual range.
            </Text>
          </Card>
          <Card>
            <Text variant="headline" accessibilityRole="header">
              Estimate
            </Text>
            <Stepper
              label="Per working set"
              valueText={`${draft.secondsPerSet} seconds`}
              onIncrement={() =>
                setDraft((d) =>
                  reduceAdjust(d, { kind: 'secondsPerSet', value: d.secondsPerSet + 5 }),
                )
              }
              onDecrement={() =>
                setDraft((d) =>
                  reduceAdjust(d, { kind: 'secondsPerSet', value: d.secondsPerSet - 5 }),
                )
              }
            />
            <Stepper
              label="Per change of exercise"
              valueText={`${draft.transitionS} seconds`}
              onIncrement={() =>
                setDraft((d) => reduceAdjust(d, { kind: 'transitionS', value: d.transitionS + 15 }))
              }
              onDecrement={() =>
                setDraft((d) => reduceAdjust(d, { kind: 'transitionS', value: d.transitionS - 15 }))
              }
            />
            <Stepper
              label="Warm-up"
              valueText={`${draft.warmupMin} minutes`}
              onIncrement={() =>
                setDraft((d) => reduceAdjust(d, { kind: 'warmupMin', value: d.warmupMin + 1 }))
              }
              onDecrement={() =>
                setDraft((d) => reduceAdjust(d, { kind: 'warmupMin', value: d.warmupMin - 1 }))
              }
            />
            <WhyLink title="Where these numbers come from" onPress={() => setWhy(true)} />
          </Card>
          <Card>
            <Text variant="headline" accessibilityRole="header">
              Preview
            </Text>
            {preview.rows.length === 0 && (
              <Text tone="secondary">
                {preview.remaining.length === 0
                  ? 'Everything in this pass is done.'
                  : 'Tick the dates you can train to see the plan.'}
              </Text>
            )}
            {preview.rows.map((row) => (
              <View key={row.date} style={styles.block}>
                <Text>{`${row.label} · ${row.name} · ${row.estimate}`}</Text>
                <Text variant="secondary" tone="secondary">
                  {row.parts}
                </Text>
                {row.deferredItems.length > 0 && (
                  <Text variant="secondary">
                    {`Left out to fit the time: ${row.deferredItems.join(', ')}`}
                  </Text>
                )}
              </View>
            ))}
            {preview.deferred.length > 0 && (
              <Text variant="secondary">
                {`No date for ${preview.deferred.map((r) => r.name).join(', ')}. Tick another date, or choose which to drop below.`}
              </Text>
            )}
            {preview.remaining.length > 1 && (
              <>
                <Text variant="secondary" tone="secondary">
                  Drop from this plan (your rotation itself is unchanged):
                </Text>
                <View style={styles.row}>
                  {preview.remaining.map((r) => (
                    <Chip
                      key={r.routineId}
                      label={`Drop ${r.name}`}
                      selected={r.skipped}
                      onPress={() =>
                        setDraft((d) => reduceAdjust(d, { kind: 'skip', routineId: r.routineId }))
                      }
                    />
                  ))}
                </View>
              </>
            )}
            <Button
              title="Accept"
              disabled={preview.rows.length === 0}
              accessibilityHint="Pins these sessions to their dates"
              onPress={() => {
                if (report(acceptPreview(host.engine, preview, ctx), 'Sessions pinned'))
                  setDraft(adjustInit())
              }}
            />
          </Card>
        </>
      )}
      {canUndoAdjustment(view, ctx) && (
        <Button
          variant="secondary"
          title="Undo last adjustment"
          accessibilityHint="Restores only the dates it changed"
          onPress={() => report(undoAccepted(host.engine, ctx), 'Adjustment undone')}
        />
      )}
      <WhyThisSheet id={why ? 'session-duration' : null} onClose={() => setWhy(false)} />
    </Screen>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  block: { gap: spacing.xs },
})
