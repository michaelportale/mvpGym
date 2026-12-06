import type { Muscle } from '@gym-next/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { WhyLink, WhyThisSheet } from '../../components/WhyThis.tsx'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, Screen, Stepper, Text } from '../../ui/index.ts'
import { LoadMap } from '../exercises/MuscleMap.tsx'
import { planOf } from '../plan/schedule-model.ts'
import {
  type AimsDraft,
  aimDaysOf,
  aimsDraft,
  coverageReport,
  reduceAims,
  saveAims,
} from './coverage-model.ts'
import { useHomeCtx } from './use-today.ts'

/**
 * Coverage per muscle (§8): direct sets, indirect sets and the "≈" estimate, compared with your
 * aims (never judged). Aims are edited as a draft and written only on Save.
 */
export function CoverageScreen() {
  const host = useHost()
  const view = useView()
  const announcer = useAnnouncer()
  const ctx = useHomeCtx()
  const report = coverageReport(view, ctx)
  const plan = planOf(view)
  const [draft, setDraft] = useState<AimsDraft | null>(null)
  const [why, setWhy] = useState<'coverage-counting' | 'coverage-aims' | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const editing = draft !== null

  function save() {
    if (draft === null) return
    const result = saveAims(host.engine, draft)
    const text =
      result.status === 'saved'
        ? 'Aims saved'
        : result.status === 'refused'
          ? result.reason
          : 'Not saved. Your phone could not store it.'
    setMessage(text)
    if (result.status === 'saved') {
      setDraft(null)
      announcer.success(text)
    } else announcer.failure(text)
  }

  const act = (muscle: Muscle, kind: 'days' | 'sets', delta: number) =>
    setDraft((d) => {
      const current = d ?? {}
      const value = kind === 'days' ? aimDaysOf(current, muscle) : (current[muscle]?.sets ?? 0)
      return reduceAims(current, { kind, muscle, value: value + delta })
    })

  return (
    <Screen title="Coverage">
      <Text variant="secondary" tone="secondary">
        Completed working sets in the last 7 days. Estimates, compared with your aims.
      </Text>
      <WhyLink title="How sets are counted" onPress={() => setWhy('coverage-counting')} />
      {message !== null && <Text accessibilityLiveRegion="polite">{message}</Text>}
      {report.empty !== null && <Text>{report.empty}</Text>}
      {report.rows.length > 0 && <LoadMap shades={report.shades} />}
      {report.rows.map((row) => (
        <Card key={row.muscle}>
          <Text variant="headline" accessibilityRole="header">
            {row.label}
          </Text>
          <Text variant="secondary">
            {`${row.direct} direct · ${row.secondary} indirect · ${row.estimate} estimated`}
          </Text>
          <Text variant="secondary">
            {[row.days, row.setAim].filter((x) => x !== null).join(' · ')}
          </Text>
          {[row.secondaryOnly, row.planned]
            .filter((x): x is string => x !== null)
            .map((line) => (
              <Text key={line} variant="secondary" tone="secondary">
                {line}
              </Text>
            ))}
          {editing && draft !== null && (
            <View style={styles.editor}>
              <Stepper
                label={`${row.label} day aim`}
                valueText={`${aimDaysOf(draft, row.muscle)} days`}
                onIncrement={() => act(row.muscle, 'days', 1)}
                onDecrement={() => act(row.muscle, 'days', -1)}
              />
              <Stepper
                label={`${row.label} set aim`}
                valueText={
                  (draft[row.muscle]?.sets ?? 0) === 0
                    ? 'No set aim'
                    : `${draft[row.muscle]?.sets} sets`
                }
                onIncrement={() => act(row.muscle, 'sets', 1)}
                onDecrement={() => act(row.muscle, 'sets', -1)}
              />
              <Button
                variant="secondary"
                title={`Reset ${row.label}`}
                accessibilityHint="Back to the default aim of 2 days and no set aim"
                onPress={() =>
                  setDraft((d) => reduceAims(d ?? {}, { kind: 'reset', muscle: row.muscle }))
                }
              />
            </View>
          )}
        </Card>
      ))}
      {report.unknown !== null && (
        <Text variant="secondary" tone="secondary">
          {report.unknown}
        </Text>
      )}
      {report.rows.length > 0 &&
        (editing ? (
          <>
            <Button title="Save aims" onPress={save} />
            <Button variant="secondary" title="Cancel" onPress={() => setDraft(null)} />
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              title="Edit aims"
              disabled={plan === null}
              accessibilityHint="Change the days or sets you aim for per muscle"
              onPress={() => setDraft(aimsDraft(plan))}
            />
            <WhyLink title="About the default aim" onPress={() => setWhy('coverage-aims')} />
          </>
        ))}
      <WhyThisSheet id={why} onClose={() => setWhy(null)} />
    </Screen>
  )
}

const styles = StyleSheet.create({
  editor: { gap: spacing.sm },
})
