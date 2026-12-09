import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { deviceOffset } from '../../time-words.ts'
import { Button, Card, Chip, Screen, Text, TextField, useLatest } from '../../ui/index.ts'
import { targetsAt } from '../goals/goals-model.ts'
import { accountFrom } from '../settings/account.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { newRowId } from '../train/use-train.ts'
import { EFFORTS } from './CardioSessionScreen.tsx'
import {
  blankGymCardio,
  checkGymCardio,
  type GymCardioForm,
  gymCardioPreview,
  MACHINE_NAME,
  MACHINES,
  saveGymCardio,
} from './cardio-model.ts'

/** Log cardio just done on a gym machine, from the settings entered on it. */
export function GymCardioScreen() {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const { nowIso } = useHomeCtx()
  const unit = accountFrom(view.list('settings'))?.unit ?? 'kg'
  const weightKg = targetsAt(view, nowIso).energy.weightKg
  const [form, setForm, latestForm] = useLatest<GymCardioForm>(blankGymCardio)
  const [tried, setTried] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const errors = tried ? checkGymCardio(form, unit) : {}
  const set = (patch: Partial<GymCardioForm>) => setForm((f) => ({ ...f, ...patch }))

  function fail(text: string) {
    setMessage(text)
    announcer.failure(text)
  }

  function save() {
    setTried(true)
    const result = saveGymCardio(host.engine, latestForm(), unit, {
      newId: newRowId,
      nowMs: () => Date.now(),
      offsetMinutes: () => deviceOffset(),
      weightKg,
    })
    if (result.status === 'invalid') return fail('Fix the marked fields first.')
    if (result.status === 'failed') {
      haptics.play('write-failed')
      return fail('Could not save on this phone. Try again.')
    }
    announcer.success('Cardio logged')
    nav.pop()
  }

  const number = { keyboardType: 'decimal-pad', autoCorrect: false } as const
  return (
    <Screen title="Log gym cardio">
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Machine
        </Text>
        <View style={styles.chips}>
          {MACHINES.map((machine) => (
            <Chip
              key={machine}
              label={MACHINE_NAME[machine]}
              selected={form.machine === machine}
              onPress={() => set({ machine })}
            />
          ))}
        </View>
      </Card>
      <Card>
        <TextField
          label="Minutes"
          value={form.minutes}
          error={errors.minutes ?? null}
          onChangeText={(minutes) => set({ minutes })}
          {...number}
        />
        {errors.minutes !== undefined && <Text tone="danger">{errors.minutes}</Text>}
        {form.machine === 'treadmill' && (
          <>
            <TextField
              label={unit === 'kg' ? 'Speed (km/h)' : 'Speed (mph)'}
              value={form.speed}
              error={errors.speed ?? null}
              onChangeText={(speed) => set({ speed })}
              {...number}
            />
            {errors.speed !== undefined && <Text tone="danger">{errors.speed}</Text>}
            <TextField
              label="Incline (%)"
              value={form.incline}
              error={errors.incline ?? null}
              onChangeText={(incline) => set({ incline })}
              {...number}
            />
            {errors.incline !== undefined && <Text tone="danger">{errors.incline}</Text>}
          </>
        )}
        {form.machine === 'bike' && (
          <>
            <TextField
              label="Watts (optional)"
              value={form.watts}
              error={errors.watts ?? null}
              onChangeText={(watts) => set({ watts })}
              {...number}
            />
            {errors.watts !== undefined && <Text tone="danger">{errors.watts}</Text>}
          </>
        )}
        {form.machine !== 'treadmill' && (
          <>
            <TextField
              label="Level (optional)"
              value={form.level}
              error={errors.level ?? null}
              onChangeText={(level) => set({ level })}
              {...number}
            />
            {errors.level !== undefined && <Text tone="danger">{errors.level}</Text>}
          </>
        )}
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Effort (optional)
        </Text>
        <View style={styles.chips}>
          {EFFORTS.map((rpe) => (
            <Chip
              key={rpe}
              label={String(rpe)}
              accessibilityLabel={`Effort ${rpe} of 10`}
              selected={form.rpe === rpe}
              onPress={() => set({ rpe: form.rpe === rpe ? null : rpe })}
            />
          ))}
        </View>
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Calories
        </Text>
        {gymCardioPreview(form, unit, weightKg).map((line) => (
          <Text key={line} variant="secondary">
            {line}
          </Text>
        ))}
      </Card>
      <Button title="Save" onPress={save} />
    </Screen>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
