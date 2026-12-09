import { useState } from 'react'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, Card, confirm, Screen, Text, TextField, useLatest } from '../../ui/index.ts'
import { newRowId } from '../train/use-train.ts'
import { checkGym, deleteGym, type GymForm, gymForm, gymsOf, saveGym } from './gyms-model.ts'

/** Create (gymId null) or edit a gym: its name and an optional note. */
export function GymScreen({ gymId }: { gymId: string | null }) {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const existing = gymId === null ? undefined : gymsOf(view).find((gym) => gym.id === gymId)
  // Save reads the latest form: fast typing then Save loses nothing.
  const [form, setForm, latestForm] = useLatest<GymForm>(() =>
    existing === undefined ? { name: '', note: '' } : gymForm(existing),
  )
  const [tried, setTried] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const errors = tried ? checkGym(form) : {}
  const set = (patch: Partial<GymForm>) => setForm((f) => ({ ...f, ...patch }))

  function fail(text: string) {
    setMessage(text)
    announcer.failure(text)
  }

  function save() {
    setTried(true)
    const typed = latestForm()
    const result = saveGym(host.engine, typed, gymId, { newId: newRowId })
    if (result.status === 'invalid') return fail('Fix the marked fields first.')
    if (result.status === 'failed') {
      haptics.play('write-failed')
      return fail('Could not save on this phone. Try again.')
    }
    announcer.success(`${typed.name.trim()} saved`)
    nav.pop()
  }

  async function remove() {
    if (gymId === null) return
    const ok = await confirm({
      title: `Delete ${form.name}?`,
      message: 'Its stations stay and count at every gym.',
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!ok) return
    if (deleteGym(host.engine, gymId).status === 'saved') {
      announcer.success(`${form.name} deleted`)
      nav.pop()
    } else {
      haptics.play('write-failed')
      fail('Could not delete it on this phone. Try again.')
    }
  }

  return (
    <Screen title={gymId === null ? 'New gym' : 'Edit gym'}>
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
          label="Note (optional)"
          value={form.note}
          error={errors.note ?? null}
          onChangeText={(note) => set({ note })}
        />
        {errors.note !== undefined && <Text tone="danger">{errors.note}</Text>}
      </Card>
      <Button title="Save" onPress={save} />
      {gymId !== null && (
        <Button variant="destructive" title="Delete gym" onPress={() => void remove()} />
      )}
    </Screen>
  )
}
