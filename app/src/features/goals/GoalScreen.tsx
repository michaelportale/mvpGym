import { type GoalKindId, goalKind } from '@gym-next/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { deviceOffset } from '../../time-words.ts'
import { Button, Card, Chip, confirm, Screen, Text, TextField, useLatest } from '../../ui/index.ts'
import { replanForGoal } from '../running/run-plan-model.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { newRowId } from '../train/use-train.ts'
import {
  addableKinds,
  blankGoal,
  CEILING_CHOICES,
  checkGoal,
  deleteGoal,
  type GoalForm,
  goalForm,
  goalsOf,
  rateChoices,
  rateWords,
  saveGoal,
  siblingKinds,
  TAG_LABEL,
  withKind,
} from './goals-model.ts'

/** Create (goalId null) or edit a goal. The kind decides which one field it asks for. */
export function GoalScreen({ goalId }: { goalId: string | null }) {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const home = useHomeCtx()
  const runCtx = { ...home, offsetMinutes: deviceOffset() }
  const existing = goalId === null ? undefined : goalsOf(view).find((goal) => goal.id === goalId)
  // The kinds on offer are fixed when the screen opens, so saving does not reshuffle them.
  const [kinds] = useState(() =>
    existing === undefined ? addableKinds(view) : siblingKinds(existing.kind),
  )
  const [opened] = useState(() => (existing === undefined ? undefined : goalForm(existing)))
  const [form, setForm, latestForm] = useLatest<GoalForm>(
    () => opened ?? blankGoal(kinds[0]?.id ?? 'lose'),
  )
  const [tried, setTried] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const errors = tried ? checkGoal(form) : {}
  const kind = goalKind(form.kind)
  const set = (patch: Partial<GoalForm>) => setForm((f) => ({ ...f, ...patch }))

  function fail(text: string) {
    setMessage(text)
    announcer.failure(text)
  }

  function save() {
    setTried(true)
    const result = saveGoal(host.engine, latestForm(), goalId, { newId: newRowId }, opened)
    if (result.status === 'invalid') return fail('Fix the marked fields first.')
    if (result.status === 'refused') return fail(result.reason)
    if (result.status === 'failed') {
      haptics.play('write-failed')
      return fail('Could not save on this phone. Try again.')
    }
    // A changed date or kind plans again and keeps the previous version. A date that is now too
    // close stores nothing; the plan screen then shows the options.
    const replanned = replanForGoal(host.engine, runCtx, result.id, { newId: newRowId })
    announcer.success(replanned.status === 'saved' ? 'Goal saved and plan rebuilt' : 'Goal saved')
    nav.pop()
  }

  async function remove() {
    if (goalId === null) return
    const ok = await confirm({
      title: 'Delete this goal?',
      message: 'Your logged training, weigh-ins and nutrition stay.',
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!ok) return
    if (deleteGoal(host.engine, goalId).status === 'saved') {
      announcer.success('Goal deleted')
      nav.pop()
    } else {
      haptics.play('write-failed')
      fail('Could not delete it on this phone. Try again.')
    }
  }

  return (
    <Screen title={goalId === null ? 'Add goal' : 'Edit goal'}>
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Kind
        </Text>
        <View style={styles.chips}>
          {kinds.map((option) => (
            <Chip
              key={option.id}
              label={option.name}
              selected={form.kind === option.id}
              onPress={() => setForm((f) => withKind(f, option.id as GoalKindId))}
            />
          ))}
        </View>
      </Card>
      {kind?.family === 'body' && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Pace
          </Text>
          <View style={styles.chips}>
            {rateChoices(form.kind).map((rate) => (
              <Chip
                key={rate}
                label={rateWords(rate)}
                selected={form.rate === rate}
                onPress={() => set({ rate })}
              />
            ))}
          </View>
          <Text variant="caption" tone="secondary">
            Read from your smoothed weight over at least two weeks, never from one weigh-in.
          </Text>
        </Card>
      )}
      {kind?.family === 'base' && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Weekly ceiling
          </Text>
          <View style={styles.chips}>
            {CEILING_CHOICES.map((miles) => (
              <Chip
                key={miles}
                label={`${miles} mi`}
                accessibilityLabel={`${miles} miles a week`}
                selected={form.ceilingMiles === miles}
                onPress={() => set({ ceilingMiles: miles })}
              />
            ))}
          </View>
          <Text variant="caption" tone="secondary">
            A preference, not a safety limit.
          </Text>
        </Card>
      )}
      {kind?.family === 'event' && (
        <Card>
          <TextField
            label="Date (YYYY-MM-DD)"
            value={form.eventDate}
            error={errors.eventDate ?? null}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            onChangeText={(eventDate) => set({ eventDate })}
          />
          {errors.eventDate !== undefined && <Text tone="danger">{errors.eventDate}</Text>}
          <TextField
            label="Name (optional)"
            value={form.name}
            error={errors.name ?? null}
            onChangeText={(name) => set({ name })}
          />
          {errors.name !== undefined && <Text tone="danger">{errors.name}</Text>}
        </Card>
      )}
      <Card>
        <View style={styles.chips}>
          <Chip
            label="Main goal"
            accessibilityLabel="Main goal: the one your plan is built around"
            selected={form.primary}
            onPress={() => set({ primary: !form.primary })}
          />
        </View>
        <Text variant="caption" tone="secondary">
          One goal is the main one; the others are maintained around it.
        </Text>
      </Card>
      {kind !== undefined && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            What this is based on
          </Text>
          {kind.citations.map((citation) => (
            <Text key={citation.text} variant="secondary">
              {`${TAG_LABEL[citation.tag]}: ${citation.text}`}
            </Text>
          ))}
        </Card>
      )}
      <Button title="Save" onPress={save} />
      {goalId !== null && (
        <Button variant="destructive" title="Delete goal" onPress={() => void remove()} />
      )}
    </Screen>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
