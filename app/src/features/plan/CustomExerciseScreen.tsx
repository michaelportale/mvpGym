import { EQUIPMENT, MOVEMENT_ROLES, MUSCLES, type Muscle } from '@mvpgym/core'
import { useState } from 'react'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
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
import { newRowId } from '../train/use-train.ts'
import {
  blankForm,
  type CustomForm,
  checkForm,
  deleteCustom,
  EQUIPMENT_NAMES,
  formOf,
  isFormEdited,
  ownExercises,
  saveCustom,
  words,
} from './custom-exercise-model.ts'
import { useLeaveEdits } from './use-leave-edits.ts'

const LOAD_KINDS = [
  { id: 'external', name: 'Added weight' },
  { id: 'bodyweight', name: 'Bodyweight' },
  { id: 'assisted', name: 'Assisted' },
] as const

const toggle = (list: readonly Muscle[], muscle: Muscle) =>
  list.includes(muscle) ? list.filter((m) => m !== muscle) : [...list, muscle]

/** Create (exerciseId null) or edit one of your exercises; delete is refused while in use. */
export function CustomExerciseScreen({
  exerciseId,
  onCreated,
}: {
  exerciseId: string | null
  /** Called with the new id after a create, e.g. to add it to a routine. */
  onCreated?: (id: string) => void
}) {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const existing =
    exerciseId === null ? undefined : ownExercises(view).find((e) => e.id === exerciseId)
  const gone = exerciseId !== null && existing === undefined
  const [opened] = useState<CustomForm>(() =>
    existing === undefined ? blankForm() : formOf(existing),
  )
  // Save reads the latest form: fast typing then Save loses nothing.
  const [form, setForm, latestForm] = useLatest<CustomForm>(() => opened)
  // Deleted, here or elsewhere: there is nothing left to save the changes to.
  const { submit, leave } = useLeaveEdits(
    () => !gone && isFormEdited(opened, latestForm()),
    exerciseId === null
      ? 'This new exercise is not saved.'
      : `Your changes to ${opened.name} are not saved.`,
  )
  const [tried, setTried] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const errors = checkForm(view, form, exerciseId)
  const shown = tried ? errors : {}
  const set = (patch: Partial<CustomForm>) => setForm((f) => ({ ...f, ...patch }))

  function fail(text: string): false {
    setMessage(text)
    announcer.failure(text)
    return false
  }

  /** True once the screen is left. */
  function save(): boolean {
    setTried(true)
    const typed = latestForm()
    const result = saveCustom(host.engine, typed, exerciseId, { newId: newRowId })
    if (result.status === 'invalid') return fail('Fix the marked fields first.')
    if (result.status === 'failed') {
      haptics.play('write-failed')
      return fail('Could not save on this phone. Try again.')
    }
    announcer.success(`${typed.name.trim()} saved`)
    nav.pop()
    if (exerciseId === null) onCreated?.(result.id)
    return true
  }

  async function remove(): Promise<boolean> {
    if (exerciseId === null) return false
    const ok = await confirm({
      title: `Delete ${form.name}?`,
      message: 'Past workouts keep it in your history.',
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!ok) return false
    const result = deleteCustom(host.engine, exerciseId)
    if (result.status === 'in_use') return fail(result.message)
    if (result.status === 'failed') {
      haptics.play('write-failed')
      return fail('Could not delete it on this phone. Try again.')
    }
    announcer.success(`${form.name} deleted`)
    nav.pop()
    return true
  }

  if (gone)
    return (
      <Screen title="Exercise">
        <Text tone="secondary">This exercise isn't in your library any more.</Text>
      </Screen>
    )

  return (
    <Screen
      title={exerciseId === null ? 'New exercise' : 'Edit exercise'}
      onBack={() => leave(nav.pop)}
    >
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      <Card>
        <TextField
          label="Name"
          value={form.name}
          error={shown.name ?? null}
          maxLength={100}
          onChangeText={(name) => set({ name })}
        />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Main muscles
        </Text>
        {shown.primary !== undefined && <Text tone="danger">{shown.primary}</Text>}
        {MUSCLES.map((muscle) => (
          <ListRow
            key={muscle}
            title={words(muscle)}
            selected={form.primary.includes(muscle)}
            onPress={() => set({ primary: toggle(form.primary, muscle) })}
          />
        ))}
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Other muscles
        </Text>
        {MUSCLES.filter((m) => !form.primary.includes(m)).map((muscle) => (
          <ListRow
            key={muscle}
            title={words(muscle)}
            selected={form.secondary.includes(muscle)}
            onPress={() => set({ secondary: toggle(form.secondary, muscle) })}
          />
        ))}
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Equipment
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
      <Card>
        <Text variant="headline" accessibilityRole="header">
          How it's loaded
        </Text>
        {LOAD_KINDS.map((kind) => (
          <ListRow
            key={kind.id}
            title={kind.name}
            selected={form.loadKind === kind.id}
            onPress={() => set({ loadKind: kind.id })}
          />
        ))}
        <ListRow
          title="One side at a time"
          value={form.perSide ? 'On' : 'Off'}
          selected={form.perSide}
          onPress={() => set({ perSide: !form.perSide })}
        />
        <ListRow
          title="Weight is per hand or side"
          value={form.loadMeans === 'each' ? 'On' : 'Off'}
          selected={form.loadMeans === 'each'}
          onPress={() => set({ loadMeans: form.loadMeans === 'each' ? 'total' : 'each' })}
        />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Type
        </Text>
        <ListRow
          title="Compound"
          selected={form.mechanic === 'compound'}
          onPress={() => set({ mechanic: form.mechanic === 'compound' ? null : 'compound' })}
        />
        <ListRow
          title="Isolation"
          selected={form.mechanic === 'isolation'}
          onPress={() => set({ mechanic: form.mechanic === 'isolation' ? null : 'isolation' })}
        />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Movement
        </Text>
        <ListRow
          title="Not set"
          selected={form.role === null}
          onPress={() => set({ role: null })}
        />
        {MOVEMENT_ROLES.map((role) => (
          <ListRow
            key={role}
            title={words(role)}
            selected={form.role === role}
            onPress={() => set({ role })}
          />
        ))}
      </Card>
      <Card>
        <TextField
          label="Steps, one per line"
          value={form.steps}
          multiline
          onChangeText={(steps) => set({ steps })}
        />
      </Card>
      <Button title="Save" onPress={() => submit(save)} />
      {exerciseId !== null && (
        <Button variant="destructive" title="Delete exercise" onPress={() => submit(remove)} />
      )}
    </Screen>
  )
}
