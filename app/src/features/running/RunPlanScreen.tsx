import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { deviceOffset } from '../../time-words.ts'
import { Button, Card, Chip, Screen, Text, TextField } from '../../ui/index.ts'
import { GoalScreen } from '../goals/GoalScreen.tsx'
import { accountFrom } from '../settings/account.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { newRowId } from '../train/use-train.ts'
import {
  kmFrom,
  type MakeResult,
  makePlan,
  type PlanCause,
  type PlanStart,
  type RunCtx,
  runPlanView,
  skipMissed,
} from './run-plan-model.ts'

const RUNS_A_WEEK = [2, 3, 4, 5, 6]
const number = { keyboardType: 'decimal-pad', autoCorrect: false } as const
const deps = { newId: newRowId }

export function useRunCtx(): RunCtx {
  const { today, nowIso } = useHomeCtx()
  return { today, nowIso, offsetMinutes: deviceOffset() }
}

/**
 * The running plan for one goal: make it, read it week by week, and choose what to do when a
 * race is too close or training was missed. Lifting is never changed from here.
 */
export function RunPlanScreen({ goalId }: { goalId: string }) {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const ctx = useRunCtx()
  const unit = accountFrom(view.list('settings'))?.unit ?? 'kg'
  const shown = runPlanView(view, ctx, goalId)
  const start: PlanStart | null =
    shown.status === 'none' || shown.status === 'planned' ? shown.start : null
  const [runsPerWeek, setRunsPerWeek] = useState<number | null>(null)
  const [longest, setLongest] = useState('')
  const [weekly, setWeekly] = useState('')
  // The plan request waiting on typed start figures (no run history gives them), or null.
  const [asking, setAsking] = useState<PlanCause | null>(null)
  const [tooClose, setTooClose] = useState<Extract<MakeResult, { status: 'too-close' }> | null>(
    null,
  )
  const [message, setMessage] = useState<string | null>(null)

  function fail(text: string) {
    setMessage(text)
    announcer.failure(text)
  }

  function plan(cause: PlanCause) {
    setMessage(null)
    const typed = asking !== null || start?.longestKm === null
    const longestKm = typed ? kmFrom(longest, unit) : null
    const weeklyKm = typed ? kmFrom(weekly, unit) : null
    if (typed && (longestKm === null || weeklyKm === null)) {
      // Beside a stored plan the fields are hidden until asked for: show them, keep the request.
      setAsking((waiting) => waiting ?? cause)
      return fail('Enter your longest recent run and your weekly distance, each 1 km or more.')
    }
    const result = makePlan(
      host.engine,
      ctx,
      goalId,
      cause,
      {
        ...(longestKm === null ? {} : { longestKm }),
        ...(weeklyKm === null ? {} : { weeklyKm }),
        ...(runsPerWeek === null ? {} : { runsPerWeek }),
      },
      deps,
    )
    if (result.status === 'saved') {
      setTooClose(null)
      setAsking(null)
      return announcer.success('Plan saved')
    }
    if (result.status === 'too-close') {
      setTooClose(result)
      return announcer.say(result.lines[0] ?? 'The race is too close for a full plan.')
    }
    if (result.status === 'needs-start') {
      setAsking((waiting) => waiting ?? cause)
      return fail('Enter your longest recent run and your weekly distance.')
    }
    if (result.status === 'too-far') return fail(result.line)
    if (result.status === 'past') return fail('The race date has passed. Change the date first.')
    if (result.status === 'unsupported') return fail('There is no plan for this kind of event.')
    haptics.play('write-failed')
    fail('Could not save on this phone. Try again.')
  }

  function skip() {
    if (skipMissed(host.engine, ctx, goalId, deps).status === 'saved')
      return announcer.success('Carrying on with the plan')
    haptics.play('write-failed')
    fail('Could not save on this phone. Try again.')
  }

  if (shown.status === 'no-goal')
    return (
      <Screen title="Running plan">
        <Text variant="secondary">This goal is gone.</Text>
      </Screen>
    )
  if (shown.status === 'unsupported')
    return (
      <Screen title={shown.title}>
        <Text>{shown.line}</Text>
      </Screen>
    )

  const startCard = (cause: PlanCause, action: string) => (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Where you start
      </Text>
      {shown.startLines.map((line) => (
        <Text key={line} variant="secondary">
          {line}
        </Text>
      ))}
      {(asking !== null || shown.start.longestKm === null) && (
        <>
          <TextField
            label={`Longest run you can do now (${unit === 'kg' ? 'km' : 'mi'})`}
            value={longest}
            onChangeText={setLongest}
            {...number}
          />
          <TextField
            label={`Distance a week now (${unit === 'kg' ? 'km' : 'mi'})`}
            value={weekly}
            onChangeText={setWeekly}
            {...number}
          />
        </>
      )}
      <Text variant="secondary">Runs a week</Text>
      <View style={styles.chips}>
        {RUNS_A_WEEK.map((n) => (
          <Chip
            key={n}
            label={String(n)}
            selected={(runsPerWeek ?? shown.start.runsPerWeek) === n}
            onPress={() => setRunsPerWeek(n)}
          />
        ))}
      </View>
      <Button title={action} onPress={() => plan(cause)} />
    </Card>
  )

  const tooCloseCard = tooClose !== null && (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        This race is too close for a full plan
      </Text>
      {tooClose.lines.map((line) => (
        <Text key={line}>{line}</Text>
      ))}
      <Text variant="secondary">{tooClose.finishOnly}</Text>
      <Button title="Plan to finish only" onPress={() => plan('finish-only')} />
      {tooClose.shorter.length > 0 && (
        <Text variant="secondary">
          A shorter race that fits this date: {tooClose.shorter.map((k) => k.name).join(', ')}.
        </Text>
      )}
      <Text variant="secondary">{tooClose.later}</Text>
      <Button
        variant="secondary"
        title="Change the race or its date"
        onPress={() => nav.push(<GoalScreen goalId={goalId} />)}
      />
    </Card>
  )

  if (shown.status === 'none')
    return (
      <Screen title={shown.title}>
        {message !== null && (
          <Text tone="danger" accessibilityLiveRegion="polite">
            {message}
          </Text>
        )}
        {startCard('created', 'Make the plan')}
        {tooCloseCard}
        <Text variant="caption" tone="secondary">
          No run in the plan goes over 110% of your longest run of the last 30 days. Your lifting
          routines are not changed.
        </Text>
      </Screen>
    )

  return (
    <Screen title={shown.title}>
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      <Card>
        <Text variant="headline" accessibilityRole="header">
          {shown.headline}
        </Text>
        {shown.stale && (
          <>
            <Text>Your goal changed after this plan was made.</Text>
            <Button
              title="Plan again for the goal as it is now"
              onPress={() => plan('date-changed')}
            />
          </>
        )}
        {shown.thisWeek.map((row) => (
          <View key={row.key}>
            <Text>{row.title}</Text>
            {row.notes.map((note) => (
              <Text key={note} variant="caption" tone="secondary">
                {note}
              </Text>
            ))}
          </View>
        ))}
        {shown.thisWeekNote !== null && <Text variant="secondary">{shown.thisWeekNote}</Text>}
        {!shown.stale && shown.thisWeek.length === 0 && shown.thisWeekNote === null && (
          <Text variant="secondary">No runs left to do this week.</Text>
        )}
        {shown.growth !== null && <Text tone="danger">{shown.growth}</Text>}
      </Card>
      {tooCloseCard}
      {shown.missed !== null && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Missed training
          </Text>
          <Text>{shown.missed.line}</Text>
          <Button title="Carry on with the plan" onPress={skip} />
          <Text variant="caption" tone="secondary">
            Runs stay held to 110% of your longest run of the last 30 days.
          </Text>
          <Button
            variant="secondary"
            title="Rebuild to the same date"
            onPress={() => plan('rebuilt')}
          />
          {shown.missed.options.includes('extend') && (
            <Button
              variant="secondary"
              title="Move the race later"
              onPress={() => nav.push(<GoalScreen goalId={goalId} />)}
            />
          )}
          <Button
            variant="secondary"
            title="Start over from now"
            onPress={() => setAsking('restarted')}
          />
        </Card>
      )}
      {asking !== null &&
        startCard(asking, asking === 'restarted' ? 'Start the plan over' : 'Plan again')}
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Weeks
        </Text>
        {shown.weeks.map((week) => (
          <View key={week.key} accessible>
            <Text variant={week.current ? 'headline' : 'body'}>
              {week.current ? `${week.title} · this week` : week.title}
            </Text>
            <Text variant="secondary">{week.detail}</Text>
            <Text variant="caption" tone="secondary">
              {week.notes.join(' · ')}
            </Text>
          </View>
        ))}
      </Card>
      <Card>
        {shown.notes.map((note) => (
          <Text key={note} variant="secondary">
            {note}
          </Text>
        ))}
        <Text variant="caption" tone="secondary">
          {shown.confidence}
        </Text>
      </Card>
      {asking === null && (
        <Button variant="secondary" title="Plan again from now" onPress={() => plan('rebuilt')} />
      )}
    </Screen>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
