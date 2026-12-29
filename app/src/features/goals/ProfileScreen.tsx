import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, Chip, Screen, Text, TextField, useLatest } from '../../ui/index.ts'
import { useHomeCtx } from '../today/use-today.ts'
import { checkProfile, type ProfileForm, profileForm, saveProfile } from './goals-model.ts'

const YES_NO = [
  { label: 'Yes', value: true },
  { label: 'No', value: false },
] as const

/** The onboarding answers the estimates use. Every one is optional and can be changed later. */
export function ProfileScreen() {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const { today } = useHomeCtx()
  const [opened] = useState(() => profileForm(view))
  const [form, setForm, latestForm] = useLatest<ProfileForm>(() => opened)
  const [tried, setTried] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const errors = tried ? checkProfile(form, today) : {}
  const set = (patch: Partial<ProfileForm>) => setForm((f) => ({ ...f, ...patch }))

  function fail(text: string) {
    setMessage(text)
    announcer.failure(text)
  }

  function save() {
    setTried(true)
    const result = saveProfile(host.engine, latestForm(), today, opened)
    if (result.status === 'invalid') return fail('Fix the marked fields first.')
    if (result.status === 'failed') {
      haptics.play('write-failed')
      return fail('Could not save on this phone. Try again.')
    }
    announcer.success('Saved')
    nav.pop()
  }

  return (
    <Screen title="About you">
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      <Card>
        <Text variant="headline" accessibilityRole="header">
          For the energy estimate
        </Text>
        <Text variant="caption" tone="secondary">
          The formula has one equation for each sex. Leave anything blank to skip it.
        </Text>
        <View style={styles.chips}>
          {(['female', 'male'] as const).map((sex) => (
            <Chip
              key={sex}
              label={sex === 'female' ? 'Female' : 'Male'}
              selected={form.sex === sex}
              onPress={() => set({ sex: form.sex === sex ? null : sex })}
            />
          ))}
        </View>
        <TextField
          label="Birth year"
          value={form.birthYear}
          error={errors.birthYear ?? null}
          keyboardType="number-pad"
          onChangeText={(birthYear) => set({ birthYear })}
        />
        <TextField
          label="Height (cm)"
          value={form.heightCm}
          error={errors.heightCm ?? null}
          keyboardType="decimal-pad"
          onChangeText={(heightCm) => set({ heightCm })}
        />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          For running
        </Text>
        <Text>Any injury in the last 12 months?</Text>
        <View style={styles.chips}>
          {YES_NO.map(({ label, value }) => (
            <Chip
              key={label}
              label={label}
              accessibilityLabel={`Injury in the last 12 months: ${label}`}
              selected={form.injuryLast12Months === value}
              onPress={() =>
                set({ injuryLast12Months: form.injuryLast12Months === value ? null : value })
              }
            />
          ))}
        </View>
        <Text>Are you new to running, or coming back to it?</Text>
        <View style={styles.chips}>
          {YES_NO.map(({ label, value }) => (
            <Chip
              key={label}
              label={label}
              accessibilityLabel={`New or returning to running: ${label}`}
              selected={form.restartingRunning === value}
              onPress={() =>
                set({ restartingRunning: form.restartingRunning === value ? null : value })
              }
            />
          ))}
        </View>
        <Text variant="caption" tone="secondary">
          Either answer being yes makes a running plan build up more slowly.
        </Text>
        <TextField
          label="Measured max heart rate (optional)"
          value={form.maxHr}
          error={errors.maxHr ?? null}
          keyboardType="number-pad"
          onChangeText={(maxHr) => set({ maxHr })}
        />
        <Text variant="caption" tone="secondary">
          Only a number you have actually reached. Without one, an age formula is used.
        </Text>
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Weight-loss targets
        </Text>
        <Text>Should the app never set weight-loss targets for you?</Text>
        <View style={styles.chips}>
          {YES_NO.map(({ label, value }) => (
            <Chip
              key={label}
              label={label}
              accessibilityLabel={`Never set weight-loss targets: ${label}`}
              selected={form.noLossTargets === value}
              onPress={() => set({ noLossTargets: value })}
            />
          ))}
        </View>
        <Text variant="caption" tone="secondary">
          Choose yes in pregnancy, while breastfeeding, after an eating disorder, or for any other
          reason. The app does not ask or store why.
        </Text>
      </Card>
      <Button title="Save" onPress={save} />
    </Screen>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
