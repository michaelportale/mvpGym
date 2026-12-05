import { completeBlocker, type PlausibilityFlag } from '@gym-next/core'
import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { setRowLabel } from '../../a11y/labels.ts'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { colors, radii, sizes, spacing } from '../../theme/tokens.ts'
import {
  Button,
  Card,
  CheckIcon,
  confirm,
  Empty,
  Screen,
  Sheet,
  Tap,
  Text,
  TextField,
} from '../../ui/index.ts'
import { AddExerciseSheet } from './AddExerciseSheet.tsx'
import { deviceNow } from './clock.ts'
import { FinishSummaryScreen } from './FinishSummaryScreen.tsx'
import { clockText, displayLoad, flagMessage, loadText } from './format.ts'
import { OvernightSheet } from './OvernightSheet.tsx'
import { SetEditor } from './SetEditor.tsx'
import {
  addExercise,
  addSet,
  type CompleteResult,
  completeSet,
  deleteSet,
  discardWorkout,
  type Entry,
  type ExerciseGroup,
  editSet,
  finishWorkout,
  freezeOf,
  pinExerciseNote,
  type Refusal,
  removeExercise,
  type SessionSet,
  type SessionView,
  type SetEdit,
  sessionView,
  setSessionNote,
  type UndoToken,
  undo,
  type WriteOpts,
} from './session-model.ts'
import { newRowId, useElapsed, useUnit } from './use-train.ts'

type Outcome = { status: 'saved' | 'logged'; undo: UndoToken } | Refusal | { status: 'last_set' }

/** The open session: grouped exercises, the next set highlighted, one tap to log it. */
export function SessionScreen({ workoutId }: { workoutId: string }) {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const unit = useUnit()
  const session = sessionView(view, workoutId)
  /** D2 Resume: device-local activity that lifts the freeze (kept in memory only). */
  const [resumedAt, setResumedAt] = useState<number | null>(null)
  const [frozen, setFrozen] = useState(false)
  const [last, setLast] = useState<{ label: string; token: UndoToken } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [noteFor, setNoteFor] = useState<ExerciseGroup | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (session === null) {
    return (
      <Screen title="Train" sync>
        <Empty title="This session is no longer here" message="It was finished or removed." />
      </Screen>
    )
  }
  const engine = host.engine
  const opts = (): WriteOpts => ({ now: deviceNow(), activityMs: resumedAt })

  /** Shared result handling: freeze prompt, failure, success with Undo. True when written. */
  function settle(result: Outcome, label: string): boolean {
    if (result.status === 'frozen') {
      setFrozen(true)
      return false
    }
    if (result.status === 'failed') {
      const message = 'Not saved. Your phone could not store that change. Try again.'
      haptics.play('write-failed')
      announcer.failure(message)
      setError(message)
      return false
    }
    if (result.status === 'last_set') {
      announcer.say('An exercise keeps its last set. Remove the exercise instead.')
      setError('An exercise keeps its last set. Remove the exercise instead.')
      return false
    }
    setError(null)
    announcer.success(label)
    if (result.undo.ops.length > 0) setLast({ label, token: result.undo })
    return true
  }

  async function complete(set: SessionSet, group: ExerciseGroup, entry: Entry): Promise<boolean> {
    let result: CompleteResult = completeSet(engine, set.id, entry, { ...opts(), confirmed: false })
    if (result.status === 'confirm') {
      const ok = await confirmFlags(result.flags)
      if (!ok) return false
      result = completeSet(engine, set.id, entry, { ...opts(), confirmed: true })
    }
    if (result.status === 'already_done') return false
    if (result.status === 'confirm') return false
    if (result.status === 'blocked') {
      const what = result.missing === 'load' ? 'the weight' : 'the reps'
      announcer.say(`Enter ${what} first`)
      setEditing(set.id)
      return false
    }
    const ok = settle(result, `${group.name}, set ${set.number} done`)
    if (ok) haptics.play('saved')
    return ok
  }

  async function finish(end?: string) {
    if (session === null) return
    // S2: a frozen session finishes from the overnight sheet, which shows the end it uses.
    if (end === undefined && freezeOf(engine.view(), workoutId, opts()) === 'frozen') {
      setFrozen(true)
      return
    }
    if (session.doneCount === 0) {
      const ok = await confirm({
        title: 'Discard this session?',
        message: 'No sets are done, so there is nothing to save.',
        confirmLabel: 'Discard',
        destructive: true,
      })
      if (ok) discardWorkout(engine, workoutId)
      return
    }
    const n = session.undoneCount
    if (n > 0) {
      const sets = `${n} ${n === 1 ? 'set' : 'sets'}`
      const ok = await confirm({
        title: `${sets} not done`,
        message: `Finishing deletes the ${sets} not done, so your history holds only the work you did.`,
        confirmLabel: `Delete ${sets} and finish`,
        destructive: true,
      })
      if (!ok) return
    }
    const result = finishWorkout(engine, workoutId, { ...opts(), ...(end ? { end } : {}) })
    if (result.status === 'failed') {
      settle(result, '')
      return
    }
    if (result.status === 'finished') {
      setFrozen(false)
      nav.push(<FinishSummaryScreen workoutId={workoutId} />)
    }
  }

  async function discard() {
    const ok = await confirm({
      title: 'Discard this session?',
      message: 'Every set in it is deleted.',
      confirmLabel: 'Discard',
      destructive: true,
    })
    if (ok) {
      setFrozen(false)
      discardWorkout(engine, workoutId)
    }
  }

  const current = findSet(session, session.currentSetId)
  const editingSet = findSet(session, editing)

  return (
    <Screen title={session.workout.name ?? 'Session'} sync scroll={false}>
      <View style={styles.status}>
        <Elapsed startedAt={session.workout.startedAt} />
        <Button variant="secondary" title="Finish" onPress={() => void finish()} />
      </View>
      {error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {session.groups.length === 0 && (
          <Empty title="No exercises yet" message="Add the first exercise to start logging." />
        )}
        {session.groups.map((group) => (
          <ExerciseCard
            key={group.key}
            group={group}
            unit={unit}
            currentSetId={session.currentSetId}
            onEdit={setEditing}
            onAddSet={(setId) => {
              const result = addSet(engine, setId, { newId: newRowId }, opts())
              settle(result, `Set added to ${group.name}`)
            }}
            onNote={() => setNoteFor(group)}
            onRemove={async () => {
              const done = group.sets.filter((s) => s.done).length
              const ok = await confirm({
                title: `Remove ${group.name}?`,
                message:
                  done > 0
                    ? `Its ${group.sets.length} sets are deleted, ${done} of them done. You can undo this.`
                    : 'Its sets are deleted. You can undo this.',
                confirmLabel: 'Remove',
                destructive: true,
              })
              const first = group.sets[0]
              if (!ok || first === undefined) return
              settle(removeExercise(engine, workoutId, first.id, opts()), `${group.name} removed`)
            }}
          />
        ))}
        <Button variant="secondary" title="Add exercise" onPress={() => setAdding(true)} />
        <SessionNote
          note={session.workout.note}
          onSave={(text) => settle(setSessionNote(engine, workoutId, text, opts()), 'Note saved')}
        />
        <Button variant="destructive" title="Discard session" onPress={() => void discard()} />
      </ScrollView>
      {last !== null && (
        <View style={styles.undo}>
          <Text variant="secondary" tone="secondary" style={styles.fill} numberOfLines={2}>
            {last.label}
          </Text>
          <Button
            variant="secondary"
            title="Undo"
            accessibilityHint={`Undoes: ${last.label}`}
            onPress={() => {
              try {
                undo(engine, last.token, { newId: newRowId })
                announcer.success(`Undone: ${last.label}`)
              } catch {
                settle({ status: 'failed', error: null }, '')
              }
              setLast(null)
            }}
          />
        </View>
      )}
      {current !== null ? (
        completeBlocker(current.set, {
          loadKind: current.group.exercise?.loadKind ?? 'external',
        }) === null ? (
          <Button
            title={`Done: ${loadText(current.set.load, unit)} × ${current.set.reps}`}
            accessibilityHint={`Logs ${current.group.name}, set ${current.set.number} as shown`}
            onPress={() => void complete(current.set, current.group, 'as_prescribed')}
          />
        ) : (
          <Button
            title={`Enter ${current.group.name}, set ${current.set.number}`}
            accessibilityHint="Opens the set to enter its weight and reps"
            onPress={() => setEditing(current.set.id)}
          />
        )
      ) : (
        session.groups.length > 0 && <Button title="Finish workout" onPress={() => void finish()} />
      )}

      <Sheet
        visible={editingSet !== null}
        title={editingSet ? `${editingSet.group.name}, set ${editingSet.set.number}` : 'Set'}
        onClose={() => setEditing(null)}
      >
        {editingSet !== null && (
          <SetEditor
            key={editingSet.set.id}
            set={editingSet.set}
            exercise={editingSet.group.exercise}
            unit={unit}
            onComplete={async (entry) => {
              if (await complete(editingSet.set, editingSet.group, entry)) setEditing(null)
            }}
            onSave={(edit: SetEdit, label: string) => {
              const result = editSet(engine, editingSet.set.id, edit, opts())
              if (settle(result, `${editingSet.group.name}, set ${editingSet.set.number} ${label}`))
                setEditing(null)
            }}
            onDelete={() => {
              const result = deleteSet(engine, editingSet.set.id, opts())
              if (settle(result, `${editingSet.group.name}, set ${editingSet.set.number} deleted`))
                setEditing(null)
            }}
          />
        )}
      </Sheet>

      <AddExerciseSheet
        visible={adding}
        onClose={() => setAdding(false)}
        onPick={(exercise) => {
          const result = addExercise(engine, workoutId, exercise.id, { newId: newRowId }, opts())
          if (settle(result, `${exercise.name} added`)) setAdding(false)
        }}
      />

      <NoteSheet
        group={noteFor}
        onClose={() => setNoteFor(null)}
        onSave={(itemId, text) => {
          const result = pinExerciseNote(engine, workoutId, itemId, text, opts())
          if (settle(result, 'Note pinned to the routine')) setNoteFor(null)
        }}
      />

      <OvernightSheet
        visible={frozen}
        workout={session.workout}
        activityMs={resumedAt}
        onResume={() => {
          setResumedAt(Date.now())
          setFrozen(false)
          announcer.success('Session resumed')
        }}
        onFinish={(end) => void finish(end)}
        onDiscard={() => void discard()}
        onClose={() => setFrozen(false)}
      />
    </Screen>
  )
}

function findSet(session: SessionView, setId: string | null) {
  if (setId === null) return null
  for (const group of session.groups) {
    const set = group.sets.find((s) => s.id === setId)
    if (set !== undefined) return { group, set }
  }
  return null
}

function confirmFlags(flags: readonly PlausibilityFlag[]): Promise<boolean> {
  return confirm({ title: 'Log this set?', message: flagMessage(flags), confirmLabel: 'Log set' })
}

function Elapsed({ startedAt }: { startedAt: string }) {
  const ms = useElapsed(startedAt)
  return (
    <Text
      variant="number"
      style={styles.fill}
      accessibilityLabel={`Elapsed ${clockText(ms)}`}
      accessibilityRole="timer"
    >
      {clockText(ms)}
    </Text>
  )
}

function ExerciseCard({
  group,
  unit,
  currentSetId,
  onEdit,
  onAddSet,
  onNote,
  onRemove,
}: {
  group: ExerciseGroup
  unit: 'kg' | 'lb'
  currentSetId: string | null
  onEdit: (setId: string) => void
  onAddSet: (setId: string) => void
  onNote: () => void
  onRemove: () => void
}) {
  const loadMeans = group.exercise?.loadMeans ?? null
  const lastSet = group.sets[group.sets.length - 1]
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        {group.name}
      </Text>
      {group.item?.note != null && (
        <Text variant="secondary" tone="secondary">
          {group.item.note}
        </Text>
      )}
      {group.sets.map((set) => {
        const state = set.done ? 'done' : set.id === currentSetId ? 'active' : 'pending'
        const label = setRowLabel({
          index: set.number,
          load: displayLoad(set.load, unit),
          loadMeans,
          reps: set.reps,
          state,
        })
        return (
          <Tap
            key={set.id}
            onPress={() => onEdit(set.id)}
            onLongPress={() => onEdit(set.id)}
            accessibilityLabel={set.side === null ? label : `${label}, ${set.side} side`}
            accessibilityHint="Opens the set to edit"
            style={[styles.row, state === 'active' && styles.active]}
          >
            <Text variant="number" tone="secondary" style={styles.index}>
              {set.side === null
                ? String(set.number)
                : `${set.number}${set.side === 'left' ? 'L' : 'R'}`}
            </Text>
            <Text variant="number" style={styles.fill}>
              {loadText(set.load, unit)} × {set.reps ?? '–'}
            </Text>
            {state === 'done' && <CheckIcon color={colors.accentDone} />}
            {state === 'active' && (
              <Text variant="caption" tone="accent">
                Next
              </Text>
            )}
          </Tap>
        )
      })}
      <View style={styles.actions}>
        {lastSet !== undefined && (
          <Button variant="secondary" title="Add set" onPress={() => onAddSet(lastSet.id)} />
        )}
        {group.item !== null && (
          <Button
            variant="secondary"
            title="Note"
            accessibilityHint="Pins a note to this exercise in the routine"
            onPress={onNote}
          />
        )}
        <Button variant="destructive" title="Remove" onPress={onRemove} />
      </View>
    </Card>
  )
}

function SessionNote({ note, onSave }: { note: string | null; onSave: (text: string) => void }) {
  const [text, setText] = useState(note ?? '')
  useEffect(() => setText(note ?? ''), [note])
  return (
    <TextField
      label="Session note"
      value={text}
      onChangeText={setText}
      onEndEditing={() => {
        if (text.trim() !== (note ?? '')) onSave(text)
      }}
      multiline
    />
  )
}

function NoteSheet({
  group,
  onClose,
  onSave,
}: {
  group: ExerciseGroup | null
  onClose: () => void
  onSave: (itemId: string, text: string) => void
}) {
  const [text, setText] = useState('')
  useEffect(() => setText(group?.item?.note ?? ''), [group])
  return (
    <Sheet visible={group !== null} title={group ? `${group.name} note` : 'Note'} onClose={onClose}>
      <View style={styles.sheet}>
        <Text variant="secondary" tone="secondary">
          Saved to the routine, so it shows next time too.
        </Text>
        <TextField label="Note" value={text} onChangeText={setText} multiline autoFocus />
        <Button
          title="Save note"
          onPress={() => {
            const itemId = group?.item?.id
            if (itemId !== undefined) onSave(itemId, text)
          }}
        />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  status: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  list: { gap: spacing.lg, paddingBottom: spacing.xl },
  row: {
    minHeight: sizes.field,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.sm,
    borderWidth: sizes.border,
    borderColor: colors.surface,
  },
  active: { borderColor: colors.accent, backgroundColor: colors.surfaceRaised },
  index: { minWidth: sizes.icon },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  undo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  sheet: { gap: spacing.md },
})
