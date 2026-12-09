import { EQUIPMENT } from '@gym-next/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { spacing } from '../../theme/tokens.ts'
import {
  Button,
  Card,
  confirm,
  ListRow,
  Screen,
  Text,
  TextField,
  useLatest,
} from '../../ui/index.ts'
import { lookupOf } from '../train/session-model.ts'
import { newRowId, useSessionStore } from '../train/use-train.ts'
import { EQUIPMENT_NAMES } from './custom-exercise-model.ts'
import { ExercisePickerSheet } from './ExercisePickerSheet.tsx'
import { gymsOf } from './gyms-model.ts'
import {
  applyMachineModel,
  blankStation,
  checkStation,
  deleteStation,
  LOAD_CONVENTIONS,
  machineModelChoices,
  machineModelName,
  type StationForm,
  saveStation,
  stationForm,
  stationsOf,
} from './stations-model.ts'

/** Create (stationId null) or edit a station: name, maker, model, kind, exercises, convention. */
export function StationScreen({ stationId }: { stationId: string | null }) {
  const host = useHost()
  const store = useSessionStore()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const existing = stationId === null ? undefined : stationsOf(view).find((s) => s.id === stationId)
  // Save reads the latest form: fast typing then Save loses nothing.
  const [form, setForm, latestForm] = useLatest<StationForm>(() =>
    existing === undefined ? blankStation(view) : stationForm(existing),
  )
  const [picking, setPicking] = useState(false)
  const [modelQuery, setModelQuery] = useState('')
  const [tried, setTried] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const errors = tried ? checkStation(form) : {}
  const lookup = lookupOf(view)
  const gyms = gymsOf(view)
  const modelName = machineModelName(form.machineModelId)
  const models = machineModelChoices(modelQuery)
  const set = (patch: Partial<StationForm>) => setForm((f) => ({ ...f, ...patch }))

  function fail(text: string) {
    setMessage(text)
    announcer.failure(text)
  }

  function save() {
    setTried(true)
    const typed = latestForm()
    const result = saveStation(host.engine, typed, stationId, { newId: newRowId, store })
    if (result.status === 'invalid') return fail('Fix the marked fields first.')
    if (result.status === 'failed') {
      haptics.play('write-failed')
      return fail('Could not save on this phone. Try again.')
    }
    announcer.success(`${typed.name.trim()} saved`)
    nav.pop()
  }

  async function remove() {
    if (stationId === null) return
    const ok = await confirm({
      title: `Delete ${form.name}?`,
      message: 'Routines and past sets keep its name.',
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!ok) return
    if (deleteStation(host.engine, stationId).status === 'saved') {
      announcer.success(`${form.name} deleted`)
      nav.pop()
    } else {
      haptics.play('write-failed')
      fail('Could not delete it on this phone. Try again.')
    }
  }

  return (
    <Screen title={stationId === null ? 'New station' : 'Edit station'}>
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      <Card>
        <TextField
          label="Name"
          value={form.name}
          error={errors.name ?? null}
          onChangeText={(name) => set({ name })}
        />
        {errors.name !== undefined && <Text tone="danger">{errors.name}</Text>}
        <TextField
          label="Maker (optional)"
          value={form.maker}
          error={errors.maker ?? null}
          onChangeText={(maker) => set({ maker })}
        />
        <TextField
          label="Model (optional)"
          value={form.model}
          error={errors.model ?? null}
          onChangeText={(model) => set({ model })}
        />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Machine model (optional)
        </Text>
        {modelName !== null && (
          <View style={styles.row}>
            <ListRow title={modelName} detail="Filled in below. Check the decal." />
            <Button
              variant="secondary"
              title="Clear model"
              onPress={() => setForm((f) => applyMachineModel(f, null))}
            />
          </View>
        )}
        <TextField
          label="Find a model by maker, name or code"
          value={modelQuery}
          onChangeText={setModelQuery}
        />
        {models.map((model) => (
          <ListRow
            key={model.id}
            title={model.title}
            detail={model.detail}
            accessibilityHint="Fills in maker, model, kind and how weight is entered"
            onPress={() => {
              setForm((f) => applyMachineModel(f, model.id))
              setModelQuery('')
              announcer.success(`${model.title} filled in. Check the decal.`)
            }}
          />
        ))}
        {modelQuery.trim() !== '' && models.length === 0 && (
          <Text tone="secondary">No model found. Type the maker and model below instead.</Text>
        )}
        <Text variant="secondary" tone="secondary">
          Lists Hammer Strength, Life Fitness, Matrix, Nautilus, Hoist and part of Precor. Not
          Rogue, Prime, Arsenal or most Cybex. About 1 in 50 entries is wrong, so check the decal.
        </Text>
      </Card>
      {gyms.length > 0 && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Gym
          </Text>
          {gyms.map((gym) => (
            <ListRow
              key={gym.id}
              title={gym.name}
              selected={form.gymId === gym.id}
              onPress={() => set({ gymId: gym.id })}
            />
          ))}
          <ListRow
            title="Any gym"
            detail="Counts wherever you train"
            selected={form.gymId === null}
            onPress={() => set({ gymId: null })}
          />
        </Card>
      )}
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Exercises it supports
        </Text>
        {form.exerciseIds.length === 0 && (
          <Text tone="secondary">None yet. A station only offers the exercises listed here.</Text>
        )}
        {form.exerciseIds.map((id) => {
          const name = lookup(id)?.name ?? 'Exercise no longer in your library'
          return (
            <View key={id} style={styles.row}>
              <ListRow title={name} />
              <Button
                variant="secondary"
                title="Remove"
                accessibilityLabel={`Remove ${name}`}
                onPress={() => set({ exerciseIds: form.exerciseIds.filter((e) => e !== id) })}
              />
            </View>
          )
        })}
        <Button variant="secondary" title="Add exercise" onPress={() => setPicking(true)} />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Weight entered as
        </Text>
        {LOAD_CONVENTIONS.map((convention) => (
          <ListRow
            key={convention.id}
            title={convention.name}
            selected={form.loadConvention === convention.id}
            onPress={() => set({ loadConvention: convention.id })}
          />
        ))}
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Kind
        </Text>
        {EQUIPMENT.map((equipment) => (
          <ListRow
            key={equipment}
            title={EQUIPMENT_NAMES[equipment]}
            selected={form.equipment === equipment}
            onPress={() => set({ equipment })}
          />
        ))}
      </Card>
      <Button title="Save" onPress={save} />
      {stationId !== null && (
        <Button variant="destructive" title="Delete station" onPress={() => void remove()} />
      )}
      <ExercisePickerSheet
        visible={picking}
        title="Add exercise"
        onClose={() => setPicking(false)}
        onPick={(id) => {
          setPicking(false)
          if (!form.exerciseIds.includes(id)) set({ exerciseIds: [...form.exerciseIds, id] })
        }}
      />
    </Screen>
  )
}

const styles = StyleSheet.create({
  row: { gap: spacing.sm },
})
