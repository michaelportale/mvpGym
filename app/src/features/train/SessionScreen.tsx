import type { PlausibilityFlag, RuleId, WarmupSet } from '@gym-next/core'
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { AppState, ScrollView, type ScrollViewInstance, StyleSheet, View } from 'react-native'
import {
  movedAnnouncement,
  moveLabel,
  moveRefusedAnnouncement,
  setRowLabel,
} from '../../a11y/labels.ts'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { WhyLink, WhyThisSheet } from '../../components/WhyThis.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { colors, radii, sizes, spacing, timing } from '../../theme/tokens.ts'
import {
  Button,
  Card,
  CheckIcon,
  confirm,
  Empty,
  FadeIn,
  Screen,
  Sheet,
  Tap,
  Text,
  TextField,
} from '../../ui/index.ts'
import { AddExerciseSheet } from './AddExerciseSheet.tsx'
import { deviceNow } from './clock.ts'
import { FinishSummaryScreen } from './FinishSummaryScreen.tsx'
import { hapticFor } from './feedback.ts'
import { clockText, displayLoad, flagMessage, loadText } from './format.ts'
import { OvernightSheet } from './OvernightSheet.tsx'
import { RestDock } from './RestDock.tsx'
import { alertsOffNotice, nextLine } from './rest-alerts.ts'
import { controlRest, type RestControl } from './rest-model.ts'
import { SetEditor } from './SetEditor.tsx'
import {
  addExercise,
  addSet,
  addWarmups,
  backgroundSession,
  type CompleteResult,
  completeSet,
  deleteSet,
  discardWorkout,
  type EditorValues,
  type Entry,
  type ExerciseGroup,
  editSet,
  finishDecision,
  finishWorkout,
  closeEditor as forgetEditor,
  keepDraft,
  moveExercise,
  type PrimaryAction,
  pinExerciseNote,
  primaryAction,
  type Refusal,
  removeExercise,
  resumeSession,
  returnToSession,
  type SessionSet,
  type SessionView,
  type SetEdit,
  sessionView,
  setSessionNote,
  type UndoToken,
  undo,
  type WriteOpts,
  warmupPrompt,
} from './session-model.ts'
import { createTapGuard } from './tap-guard.ts'
import { newRowId, useElapsed, useRestAlerts, useSessionStore, useUnit } from './use-train.ts'

type Outcome = { status: 'saved' | 'logged'; undo: UndoToken } | Refusal | { status: 'last_set' }

/** The open session: grouped exercises, the next set highlighted, one tap to log it. */
export function SessionScreen({ workoutId }: { workoutId: string }) {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const haptics = useHaptics()
  const unit = useUnit()
  const store = useSessionStore()
  const { alerts, snapshot } = useRestAlerts()
  // Drafts and the rest live in the device-local store; bump to re-read them after a change.
  const [, refreshDrafts] = useReducer((n: number) => n + 1, 0)
  const drafts = store.draftsFor(workoutId)
  const session = sessionView(view, workoutId, drafts)
  const rest = readRest(store, workoutId)
  const [why, setWhy] = useState<RuleId | null>(null)
  const [alertsOff, setAlertsOff] = useState(false)
  // S5: whenever the rest or what comes next changes, make the scheduled alert match it.
  const alertKey = JSON.stringify([rest, nextLine(session)])
  // biome-ignore lint/correctness/useExhaustiveDependencies: reconcile when the alert inputs change
  useEffect(() => {
    void alerts.reconcile(snapshot)
  }, [alertKey, alerts, snapshot])
  // A change made in Settings is picked up on return: the alerts-off line goes once allowed.
  useEffect(() => {
    if (!alertsOff) return
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return
      void alerts.permission().then((permission) => {
        if (permission !== 'off') setAlertsOff(false)
      })
    })
    return () => sub.remove()
  }, [alertsOff, alerts])
  const restEnded = useCallback(() => {
    haptics.play('rest-ended')
    announcer.say('Rest over')
  }, [haptics, announcer])
  const [frozen, setFrozen] = useState(false)
  const [last, setLast] = useState<{ label: string; token: UndoToken } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [noteFor, setNoteFor] = useState<ExerciseGroup | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** The open editor's values, written as a draft when the app leaves (S1). */
  const editorValues = useRef<EditorValues | null>(null)
  const [guard] = useState(() => createTapGuard(timing.repeatTapGuard))
  const scroll = useRef<ScrollViewInstance>(null)
  const scrolledToCurrent = useRef(false)

  // S1: reopen the editor that was open when the app was killed, unless 5 min or more passed.
  useEffect(() => {
    const { keypadSetId } = returnToSession(store, workoutId, Date.now(), host.engine.view())
    if (keypadSetId !== null) setEditing(keypadSetId)
  }, [store, workoutId, host])

  // S1: leaving writes the open editor's values as one draft; coming back after 5 min or more
  // closes the editor (the draft stays) and never refocuses the keyboard.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      try {
        if (state === 'background') {
          backgroundSession(store, workoutId, editorValues.current, Date.now())
        } else if (state === 'active') {
          if (
            returnToSession(store, workoutId, Date.now(), host.engine.view()).keypadSetId === null
          ) {
            editorValues.current = null
            setEditing(null)
          }
          refreshDrafts()
        }
      } catch {
        // Local draft storage is best effort; logged sets are already safe.
      }
    })
    return () => sub.remove()
  }, [store, workoutId, host])

  if (session === null) {
    return (
      <Screen title="Train" sync>
        <Empty title="This session is no longer here" message="It was finished or removed." />
      </Screen>
    )
  }
  const engine = host.engine
  const opts = (): WriteOpts => ({ now: deviceNow(), store })

  function fail(message = 'Not saved. Your phone could not store that change. Try again.') {
    haptics.play('write-failed')
    announcer.failure(message)
    setError(message)
  }

  /** Shared result handling: freeze prompt, failure, success with Undo. True when written. */
  function settle(result: Outcome, label: string): boolean {
    refreshDrafts()
    if (result.status === 'frozen') {
      setFrozen(true)
      return false
    }
    if (result.status === 'failed') {
      fail()
      return false
    }
    if (result.status === 'last_set') {
      const message = 'An exercise keeps its last set. Remove the exercise instead.'
      announcer.say(message)
      setError(message)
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
      if (!(await confirmFlags(result.flags))) return false
      result = completeSet(engine, set.id, entry, { ...opts(), confirmed: true })
    }
    if (result.status === 'already_done' || result.status === 'confirm') return false
    if (result.status === 'blocked') {
      announcer.say(`Enter ${result.missing === 'load' ? 'the weight' : 'the reps'} first`)
      setEditing(set.id)
      return false
    }
    // settle plays the failure haptic itself; a logged set earns the one saved haptic (S6).
    const ok = settle(result, `${group.name}, ${setName(set)} done`)
    if (ok && hapticFor(result, 'tap') === 'saved') haptics.play('saved')
    if (result.status === 'logged' && result.rest !== null) {
      // S5: the first rest start may ask for notification permission; never awaited by the log.
      void alerts.restStarted(snapshot).then((permission) => {
        if (alertsOffNotice(store, workoutId, permission)) setAlertsOff(true)
      })
    }
    return ok
  }

  function restControl(control: RestControl) {
    try {
      controlRest(store, workoutId, control, Date.now())
    } catch {
      // The rest is device-local; a failed write leaves the old one showing.
    }
    refreshDrafts()
  }

  async function finish(end?: string) {
    if (session === null) return
    if (end === undefined) {
      const decision = finishDecision(engine.view(), workoutId, opts())
      if (decision.kind === 'gone') return
      if (decision.kind === 'frozen') {
        setFrozen(true)
        return
      }
      if (decision.kind === 'discard') {
        const ok = await confirm({
          title: 'Discard this session?',
          message: 'No sets are done, so there is nothing to save.',
          confirmLabel: 'Discard',
          destructive: true,
        })
        if (ok) discardNow()
        return
      }
      if (decision.kind === 'confirm') {
        const sets = `${decision.undone} ${decision.undone === 1 ? 'set' : 'sets'}`
        const ok = await confirm({
          title: `${sets} not done`,
          message: `Finishing deletes the ${sets} not done, so your history holds only the work you did.`,
          confirmLabel: `Delete ${sets} and finish`,
          destructive: true,
        })
        if (!ok) return
      }
    }
    const result = finishWorkout(engine, workoutId, { ...opts(), ...(end ? { end } : {}) })
    if (result.status === 'failed') fail()
    if (result.status === 'finished') {
      setFrozen(false)
      nav.push(<FinishSummaryScreen workoutId={workoutId} />)
    }
  }

  function discardNow() {
    const result = discardWorkout(engine, workoutId, { store })
    if (result.status === 'failed') fail()
    else setFrozen(false)
  }

  async function discard() {
    const ok = await confirm({
      title: 'Discard this session?',
      message: 'Every set in it is deleted.',
      confirmLabel: 'Discard',
      destructive: true,
    })
    if (ok) discardNow()
  }

  function move(group: ExerciseGroup, direction: 'up' | 'down') {
    const first = group.sets[0]
    if (first === undefined) return
    const result = moveExercise(engine, workoutId, first.id, direction, opts())
    if (result.status === 'refused') {
      announcer.say(moveRefusedAnnouncement(group.name, direction))
      return
    }
    if (result.status === 'moved') {
      settle(
        { status: 'saved', undo: result.undo },
        movedAnnouncement(result.name, result.position),
      )
      return
    }
    settle(result, '')
  }

  const editingSet = findSet(session, editing)
  const closeEditor = () => {
    editorValues.current = null
    setEditing(null)
    try {
      forgetEditor(store, workoutId)
    } catch {
      // Best effort: a stale entry is dropped on return anyway.
    }
  }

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
        ref={scroll}
        style={styles.fill}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {session.groups.length === 0 && (
          <Empty title="No exercises yet" message="Add the first exercise to start logging." />
        )}
        {session.groups.map((group, index) => (
          <View
            key={group.key}
            onLayout={(event) => {
              // Reopening lands on the current set (S1): scroll its card into view once.
              const holdsCurrent = group.sets.some((s) => s.id === session.currentSetId)
              if (!holdsCurrent || scrolledToCurrent.current) return
              scrolledToCurrent.current = true
              scroll.current?.scrollTo({ y: event.nativeEvent.layout.y, animated: false })
            }}
          >
            <ExerciseCard
              group={group}
              unit={unit}
              warmup={warmupPrompt(view, workoutId, group.key, drafts)}
              onAddWarmups={() => {
                const result = addWarmups(engine, workoutId, group.key, { newId: newRowId }, opts())
                if (result.status === 'none') refreshDrafts()
                else settle(result, `Warm-ups added to ${group.name}`)
              }}
              onWhy={setWhy}
              currentSetId={session.currentSetId}
              first={index === 0}
              last={index === session.groups.length - 1}
              onEdit={setEditing}
              onRetry={(set) => void complete(set, group, 'as_prescribed')}
              onMove={(direction) => move(group, direction)}
              onAddSet={(setId) =>
                settle(
                  addSet(engine, setId, { newId: newRowId }, opts()),
                  `Set added to ${group.name}`,
                )
              }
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
                const firstSet = group.sets[0]
                if (!ok || firstSet === undefined) return
                settle(
                  removeExercise(engine, workoutId, firstSet.id, opts()),
                  `${group.name} removed`,
                )
              }}
            />
          </View>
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
              const result = undo(engine, last.token, { newId: newRowId }, opts())
              if (settle(result, `Undone: ${last.label}`)) setLast(null)
            }}
          />
        </View>
      )}
      {alertsOff && (
        <Text variant="secondary" tone="secondary" accessibilityLiveRegion="polite">
          Rest alerts are off. Turn on notifications for mvpGym in Settings to get one when rest
          ends.
        </Text>
      )}
      {rest !== null && (
        <RestDock
          key={rest.setId}
          rest={rest}
          onControl={restControl}
          onEnded={restEnded}
          onWhy={() => setWhy('rest-defaults')}
        />
      )}
      <PrimarySlot
        action={primaryAction(view, workoutId, drafts)}
        session={session}
        unit={unit}
        onPress={(action) => {
          // Every press on the slot passes the repeat-tap guard first, whatever the slot shows
          // now: after a log it may already be the next set, or Finish. A bounce is dropped.
          if (!guard.accept(Date.now())) return
          const target =
            action.kind === 'none'
              ? null
              : findSet(session, 'setId' in action ? action.setId : null)
          if (action.kind === 'done' && target !== null)
            void complete(target.set, target.group, 'as_prescribed')
          else if (action.kind === 'enter') setEditing(action.setId)
          else if (action.kind === 'finish') void finish()
        }}
      />

      <Sheet
        visible={editingSet !== null}
        title={editingSet ? `${editingSet.group.name}, ${setName(editingSet.set)}` : 'Set'}
        onClose={closeEditor}
      >
        {editingSet !== null && (
          <SetEditor
            key={editingSet.set.id}
            set={editingSet.set}
            targetRir={editingSet.group.item?.targetRir ?? null}
            exercise={editingSet.group.exercise}
            unit={unit}
            onChange={(entry) => {
              // Only typed changes become a draft; untouched planned values stay as they are.
              const { set } = editingSet
              const base = set.draft ?? set
              const changed =
                entry.rir !== undefined ||
                JSON.stringify([entry.load, entry.reps]) !== JSON.stringify([base.load, base.reps])
              editorValues.current =
                set.done || (!changed && set.draft === null) ? null : { setId: set.id, ...entry }
            }}
            onComplete={async (entry) => {
              if (await complete(editingSet.set, editingSet.group, entry)) closeEditor()
            }}
            onKeepDraft={(entry) => {
              try {
                keepDraft(
                  store,
                  { id: editingSet.set.id, workoutId },
                  { load: entry.load, reps: entry.reps, rir: entry.rir ?? null },
                  Date.now(),
                )
                announcer.success(`${editingSet.group.name}, ${setName(editingSet.set)} kept`)
                refreshDrafts()
                closeEditor()
              } catch {
                fail()
              }
            }}
            onSave={(edit: SetEdit, label: string) => {
              const result = editSet(engine, editingSet.set.id, edit, opts())
              if (settle(result, `${editingSet.group.name}, ${setName(editingSet.set)} ${label}`))
                closeEditor()
            }}
            onDelete={() => {
              const result = deleteSet(engine, editingSet.set.id, opts())
              if (settle(result, `${editingSet.group.name}, ${setName(editingSet.set)} deleted`))
                closeEditor()
            }}
          />
        )}
      </Sheet>

      <AddExerciseSheet
        visible={adding}
        workoutId={workoutId}
        onClose={() => setAdding(false)}
        onPick={(exercise, itemId) => {
          const result = addExercise(
            engine,
            workoutId,
            exercise.id,
            { newId: newRowId },
            opts(),
            itemId,
          )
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

      <WhyThisSheet id={why} onClose={() => setWhy(null)} />

      <OvernightSheet
        visible={frozen}
        workout={session.workout}
        store={store}
        onResume={() => {
          try {
            resumeSession(store, workoutId, Date.now())
            setFrozen(false)
            announcer.success('Session resumed')
          } catch {
            fail()
          }
        }}
        onFinish={(end) => void finish(end)}
        onDiscard={() => void discard()}
        onClose={() => setFrozen(false)}
      />
    </Screen>
  )
}

/** "set 2", or "warm-up 1" for a warm-up row. */
function setName(set: SessionSet): string {
  return `${set.kind === 'warmup' ? 'warm-up' : 'set'} ${set.number}`
}

function readRest(store: ReturnType<typeof useSessionStore>, workoutId: string) {
  try {
    return store.rest(workoutId)
  } catch {
    return null
  }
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

/**
 * The one primary slot: Done for the current set (logs it as shown, its draft when it has one),
 * Enter when it lacks weight or reps, Finish when every set is done.
 */
function PrimarySlot({
  action,
  session,
  unit,
  onPress,
}: {
  action: PrimaryAction
  session: SessionView
  unit: 'kg' | 'lb'
  onPress: (action: PrimaryAction) => void
}) {
  if (action.kind === 'none') return null
  if (action.kind === 'finish')
    return <Button title="Finish workout" onPress={() => onPress(action)} />
  const target = findSet(session, action.setId)
  if (target === null) return null
  const { set, group } = target
  if (action.kind === 'enter')
    return (
      <Button
        title={`Enter ${group.name}, ${setName(set)}`}
        accessibilityHint="Opens the set to enter its weight and reps"
        onPress={() => onPress(action)}
      />
    )
  const shown = set.draft ?? set
  return (
    <Button
      title={`Done: ${loadText(shown.load, unit)} × ${shown.reps}`}
      accessibilityHint={`Logs ${group.name}, ${setName(set)} as shown`}
      onPress={() => onPress(action)}
    />
  )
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
  warmup,
  onAddWarmups,
  onWhy,
  currentSetId,
  first,
  last,
  onEdit,
  onRetry,
  onMove,
  onAddSet,
  onNote,
  onRemove,
}: {
  group: ExerciseGroup
  unit: 'kg' | 'lb'
  /** S7: the warm-up ramp offered on this exercise, or null. */
  warmup: WarmupSet[] | null
  onAddWarmups: () => void
  onWhy: (id: RuleId) => void
  currentSetId: string | null
  first: boolean
  last: boolean
  onEdit: (setId: string) => void
  onRetry: (set: SessionSet) => void
  onMove: (direction: 'up' | 'down') => void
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
      {warmup !== null && (
        <View style={styles.warmup}>
          <Text variant="secondary">
            Warm up first: {warmup.map((w) => `${loadText(w.load, unit)} × ${w.reps}`).join(', ')}
          </Text>
          <Button
            variant="secondary"
            title="Add warm-ups"
            accessibilityHint={`Adds ${warmup.length} warm-up sets before the first working set`}
            onPress={onAddWarmups}
          />
          <View style={styles.links}>
            <WhyLink title="Why these loads?" onPress={() => onWhy('warmup-loads')} />
            <WhyLink title="Why offered here?" onPress={() => onWhy('warmup-prompt')} />
          </View>
        </View>
      )}
      {group.sets.map((set) => {
        const state = set.done ? 'done' : set.id === currentSetId ? 'active' : 'pending'
        const shown = set.draft ?? set
        const label = setRowLabel({
          index: set.number,
          load: displayLoad(shown.load, unit),
          loadMeans,
          reps: shown.reps,
          state,
          warmup: set.kind === 'warmup',
          rir: set.done ? set.rir : null,
        })
        const draftWords =
          set.draft === null ? '' : set.draft.notSaved ? ', not saved' : ', draft, not logged'
        return (
          <View key={set.id} style={styles.setBlock}>
            <Tap
              onPress={() => onEdit(set.id)}
              onLongPress={() => onEdit(set.id)}
              accessibilityLabel={`${set.side === null ? label : `${label}, ${set.side} side`}${draftWords}`}
              accessibilityHint="Opens the set to edit"
              style={[
                styles.row,
                state === 'active' && styles.active,
                set.draft !== null && styles.draft,
              ]}
            >
              <Text variant="number" tone="secondary" style={styles.index}>
                {`${set.kind === 'warmup' ? 'W' : ''}${set.number}${
                  set.side === null ? '' : set.side === 'left' ? 'L' : 'R'
                }`}
              </Text>
              <Text variant="number" style={styles.fill}>
                {loadText(shown.load, unit)} × {shown.reps ?? '–'}
              </Text>
              {set.draft !== null && (
                <Text variant="caption" tone={set.draft.notSaved ? 'danger' : 'secondary'}>
                  {set.draft.notSaved ? 'Not saved' : 'Draft'}
                </Text>
              )}
              {set.done && set.rir !== null && (
                <Text variant="caption" tone="secondary">
                  RIR {set.rir >= 5 ? '5+' : set.rir}
                </Text>
              )}
              {state === 'done' && (
                <FadeIn motion="quick" pop>
                  <CheckIcon color={colors.accentDone} />
                </FadeIn>
              )}
              {state === 'active' && set.draft === null && (
                <Text variant="caption" tone="accent">
                  Next
                </Text>
              )}
            </Tap>
            {set.draft?.notSaved === true && (
              <Button
                variant="secondary"
                title="Retry"
                accessibilityLabel={`Retry logging ${group.name}, set ${set.number}`}
                onPress={() => onRetry(set)}
              />
            )}
          </View>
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
        <Button
          variant="secondary"
          title="Up"
          accessibilityLabel={moveLabel(group.name, 'up')}
          disabled={first}
          onPress={() => onMove('up')}
        />
        <Button
          variant="secondary"
          title="Down"
          accessibilityLabel={moveLabel(group.name, 'down')}
          disabled={last}
          onPress={() => onMove('down')}
        />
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
  setBlock: { gap: spacing.xs },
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
  /** Draft values: dashed outline plus a "Draft" or "Not saved" word (never colour alone). */
  draft: { borderStyle: 'dashed', borderColor: colors.textSecondary },
  index: { minWidth: sizes.icon },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  undo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  sheet: { gap: spacing.md },
  warmup: { gap: spacing.sm },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
})
