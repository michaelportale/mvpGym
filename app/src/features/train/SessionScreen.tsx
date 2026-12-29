import {
  type PlausibilityFlag,
  type RuleId,
  sessionOffsetMinutes,
  type WarmupSet,
} from '@mvpgym/core'
import { type ReactNode, useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { AppState, ScrollView, type ScrollViewInstance, StyleSheet, View } from 'react-native'
import {
  doneLabel,
  elapsedLabel,
  movedAnnouncement,
  moveLabel,
  moveRefusedAnnouncement,
  setRowLabel,
  warmupLabel,
} from '../../a11y/labels.ts'
import { useAnnouncer, useHaptics, useHost, useView } from '../../app-context.tsx'
import { WhyLink, WhyThisSheet } from '../../components/WhyThis.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { colors, radii, sizes, spacing, timing } from '../../theme/tokens.ts'
import {
  Button,
  Card,
  CheckIcon,
  choose,
  confirm,
  Empty,
  FadeIn,
  ListRow,
  Screen,
  Sheet,
  Tap,
  Text,
  TextField,
  useAfterDismiss,
  useLatest,
} from '../../ui/index.ts'
import { ExerciseDetailScreen } from '../exercises/ExerciseDetailScreen.tsx'
import { stationChoices, stationName } from '../plan/stations-model.ts'
import { voiceContext } from '../voice/voice-model.ts'
import { AddExerciseSheet } from './AddExerciseSheet.tsx'
import { deviceNow } from './clock.ts'
import { FinishSummaryScreen } from './FinishSummaryScreen.tsx'
import { hapticFor } from './feedback.ts'
import {
  advanceAfter,
  chooseLayout,
  focusExercise,
  focusStart,
  focusStep,
  sessionLayout,
  shouldAdvance,
} from './focus-model.ts'
import {
  clockText,
  flagMessage,
  loadText,
  plateText,
  rowCues,
  rowTag,
  setName,
  setRowText,
  setsText,
  spokenLoad,
  wallTime,
} from './format.ts'
import { OvernightSheet } from './OvernightSheet.tsx'
import { ReplacementSheet } from './ReplacementSheet.tsx'
import { RestDock } from './RestDock.tsx'
import { alertsOffNotice, nextLine } from './rest-alerts.ts'
import { controlRest, type RestControl } from './rest-model.ts'
import { SetEditor } from './SetEditor.tsx'
import {
  acceptPlanSwap,
  addBurst,
  addDrop,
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
  editorKey,
  editorSetGone,
  editorValuesOf,
  editSet,
  finishDecision,
  finishWorkout,
  forgetCorrection,
  closeEditor as forgetEditor,
  keepDraft,
  leaveSuperset,
  loadHint,
  lookupOf,
  machineNote,
  moveExercise,
  type PrimaryAction,
  pinExerciseNote,
  plateLineFor,
  previewPlanSwap,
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
  setStation,
  supersetWithNext,
  swapInWorkout,
  timeOffNote,
  type UndoToken,
  undo,
  undoneLogOf,
  type WriteOpts,
  warmupPrompt,
} from './session-model.ts'
import { createTapGuard } from './tap-guard.ts'
import { newRowId, useElapsed, useRestAlerts, useSessionStore, useUnit } from './use-train.ts'

type Outcome =
  | { status: 'saved' | 'logged'; undo: UndoToken }
  | Refusal
  | { status: 'last_set' | 'locked' | 'refused' | 'gone' }

const SWAP_REFUSED = {
  nothing_left: 'Every set of this exercise is logged; there is nothing left to swap.',
  per_side: 'That exercise is logged one side at a time and this one is not, so it cannot swap in.',
  unknown_exercise: 'That exercise is no longer available.',
  same_exercise: 'That is the exercise you are doing. Pick a different one to swap in.',
  half_logged:
    'A drop, burst or side of a pair is logged and its partner is not. Log or delete the rest first, then swap.',
} as const

const REFUSED_TEXT = {
  last_set: 'An exercise keeps its last set. Remove the exercise instead.',
  locked: 'That side is logged. Mark it not done to change the shared weight or its reps.',
  refused: 'That change is not possible here.',
  gone: 'That set is gone. It was removed by a sync or an agent.',
} as const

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
  // S19: the List marker the user set ("Set current"), advanced after each log; not persisted.
  const [pointer, setPointer] = useState<string | null>(null)
  const session = sessionView(view, workoutId, drafts, pointer, store)
  const layout = readLayout(store, workoutId)
  const prefs = readPrefs(store)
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
  const [menuFor, setMenuFor] = useState<ExerciseGroup | null>(null)
  const afterMenu = useAfterDismiss()
  const [swapFor, setSwapFor] = useState<ExerciseGroup | null>(null)
  const [stationFor, setStationFor] = useState<ExerciseGroup | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** The bottom docks' height: the scroll content ends this far up so nothing hides under them. */
  const [dockHeight, setDockHeight] = useState(0)
  /** The Focus keypad is open: the Undo bar and the alerts note would cover its keys. */
  const [typing, setTyping] = useState(false)
  // Done, Skip or Undo comes up where Done typing was: a double tap there must not reach it.
  const [touchesHeld, setTouchesHeld] = useState(false)
  const touchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(touchTimer.current), [])
  function settleTouches() {
    clearTimeout(touchTimer.current)
    setTouchesHeld(true)
    touchTimer.current = setTimeout(() => setTouchesHeld(false), timing.keypadClosed)
  }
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
          backgroundSession(store, workoutId, editorValues.current, Date.now(), host.engine.view())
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
      <Screen title="Train" sync squawk="Train">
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
    if (!('undo' in result)) {
      // A gone set's editor has nothing left to edit: close it, then say why.
      if (result.status === 'gone' && editorSetGone(engine.view(), editing)) closeEditor()
      const message = REFUSED_TEXT[result.status]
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
    if (ok) {
      // S19: the marker moves on from the set just logged (superset rounds, second sides).
      const after = sessionView(engine.view(), workoutId, store.draftsFor(workoutId))
      setPointer(after === null ? null : advanceAfter(after, set.id))
    }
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
    // The overnight sheet's end settles the freeze only; undone sets still confirm (D7).
    const decision = finishDecision(engine.view(), workoutId, {
      ...opts(),
      ...(end ? { end } : {}),
    })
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
    const sets = `${decision.undone} ${decision.undone === 1 ? 'set' : 'sets'}`
    // Always asked, even with every set done, so one stray tap never ends the workout. Finish
    // from the overnight sheet was already a deliberate choice there; only deletions still ask.
    // Hours after the last set, that set's time is offered as the end, before "now".
    const { lastSetAt } = decision
    const lastSet =
      lastSetAt === undefined
        ? null
        : wallTime(lastSetAt, sessionOffsetMinutes(session.workout.startedAt))
    const idle = lastSet === null ? '' : ` Your last set was at ${lastSet}.`
    const ending = (label: string) => (lastSet === null ? label : `${label}, ending now`)
    const deletes = `Delete ${sets} and finish`
    const choice =
      end !== undefined && decision.undone === 0
        ? 'confirm'
        : await choose(
            decision.undone > 0
              ? {
                  title: `${sets} not done`,
                  message: `Finishing deletes the ${sets} not done, so your history holds only the work you did.${idle} You can undo this for 10 minutes on the next screen.`,
                  confirmLabel: ending(deletes),
                  ...(lastSet === null ? {} : { otherLabel: `${deletes}, ending at ${lastSet}` }),
                  destructive: true,
                }
              : {
                  title: 'Finish this workout?',
                  message: `Every set is done.${idle} You can undo this for 10 minutes on the next screen.`,
                  confirmLabel: ending('Finish'),
                  ...(lastSet === null ? {} : { otherLabel: `Finish, ending at ${lastSet}` }),
                },
          )
    if (choice === null) return
    const endAt = choice === 'other' ? lastSetAt : end
    const result = finishWorkout(engine, workoutId, { ...opts(), ...(endAt ? { end: endAt } : {}) })
    if (result.status === 'failed') fail()
    if (result.status === 'finished') {
      setFrozen(false)
      // An earlier action's Undo would act on the finished workout; Undo finish replaces it.
      setLast(null)
      setPointer(null)
      nav.push(<FinishSummaryScreen workoutId={workoutId} undo={result.undo} />)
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
  /** Opens a set's editor without carrying in a message from an earlier action. */
  const openEditor = (setId: string) => {
    setError(null)
    setEditing(setId)
  }
  const closeEditor = () => {
    editorValues.current = null
    setEditing(null)
    // A refusal shown in the sheet goes with it (it was announced when it happened).
    setError(null)
    try {
      if (editing !== null) forgetCorrection(engine.view(), store, editing)
      forgetEditor(store, workoutId)
    } catch {
      // Best effort: a stale entry is dropped on return anyway.
    }
  }

  /** The set editor for one set: in the sheet (List) or inline (Focus). */
  function editorFor(target: { group: ExerciseGroup; set: SessionSet }, focus?: FocusControls) {
    const { group, set } = target
    const name = `${group.name}, ${setName(set)}`
    // S13, S14: a working set (or one of its drops or bursts) takes another; a pair never does.
    const canChild = set.side === null && set.kind !== 'warmup'
    const child = (kind: 'drop' | 'burst') => () => {
      const add = kind === 'drop' ? addDrop : addBurst
      settle(
        add(engine, set.id, { newId: newRowId }, opts()),
        `${kind === 'drop' ? 'Drop' : 'Burst'} added to ${name}`,
      )
    }
    return (
      <SetEditor
        key={editorKey(group, set)}
        // A correction typed before the app closed is still in the editor.
        set={set.correction === null ? set : { ...set, draft: set.correction }}
        targetRir={group.item?.targetRir ?? null}
        exercise={group.exercise}
        unit={unit}
        steppers={prefs.showSteppers}
        voice={
          prefs.voice && !set.done
            ? {
                context: voiceContext(set, group, unit),
                onOutcome: (outcome) => {
                  try {
                    store.countVoice(outcome)
                  } catch {
                    // The count is a test aid: a set is never held up for it.
                  }
                },
              }
            : undefined
        }
        large={focus !== undefined}
        message={focus ? null : error}
        plates={(load) => plateText(plateLineFor(view, workoutId, set.id, load), unit)}
        loadHint={loadHint(view, set.id, store, unit)}
        onChange={(entry) => {
          editorValues.current = editorValuesOf(set, entry)
        }}
        onComplete={async (entry) => {
          // In Focus the next set's Done takes this one's place, so a double tap would log both.
          if (focus && !guard.accept(Date.now())) return
          // In Focus the view moves on by itself once the set shows as done (FocusAdvance).
          // What was typed stays known: Undo keeps it, and a draft equal to the log is no edit.
          if ((await complete(set, group, entry)) && !focus) closeEditor()
        }}
        onKeepDraft={(entry) => {
          try {
            keepDraft(
              store,
              { id: set.id, workoutId },
              { load: entry.load, reps: entry.reps, rir: entry.rir ?? null },
              Date.now(),
            )
            announcer.success(`${name} kept`)
            refreshDrafts()
            if (!focus) closeEditor()
          } catch {
            fail()
          }
        }}
        onSave={(edit: SetEdit, label: string) => {
          if (!settle(editSet(engine, set.id, edit, opts()), `${name} ${label}`)) return
          // Saved: leaving the app now must not keep these as a correction still to save.
          editorValues.current = null
          if (!focus) closeEditor()
        }}
        onDelete={() => {
          if (settle(deleteSet(engine, set.id, opts()), `${name} deleted`) && !focus) closeEditor()
        }}
        {...(canChild && set.kind !== 'burst' ? { onAddDrop: child('drop') } : {})}
        {...(canChild && set.kind !== 'drop' ? { onAddBurst: child('burst') } : {})}
        {...(focus ? { onSkip: focus.skip, onTyping: focus.typing } : {})}
      />
    )
  }

  /** C2: swap the sets not yet done; then offer to update the routine item too (a preview). */
  async function swap(group: ExerciseGroup, toId: string, stationId: string | null) {
    const toName = lookupName(toId)
    const first = group.sets.find((set) => !set.done) ?? group.sets[0]
    if (first === undefined) return
    const result = swapInWorkout(engine, workoutId, first.id, toId, {
      ...opts(),
      stationId,
    })
    if (result.status === 'refused') {
      const message = SWAP_REFUSED[result.reason]
      announcer.say(message)
      setError(message)
      return
    }
    if (!settle(result, `${group.name} swapped for ${toName}`)) return
    setSwapFor(null)
    const preview =
      group.item === null ? null : previewPlanSwap(engine.view(), group.item.id, toId, stationId)
    if (preview === null) return
    const accepted = await confirm({
      title: 'Also update your plan?',
      message: `The routine will use ${toName} instead of ${group.name}, keeping its sets, reps, rest and rule. ${
        preview.startLoad === null
          ? 'The weight starts empty next time.'
          : `Next time starts from ${loadText(preview.startLoad, unit, preview.startBasis)}.`
      } Not now keeps the change to this workout only.`,
      confirmLabel: 'Update plan',
      cancelLabel: 'Not now',
    })
    if (!accepted) return
    if (acceptPlanSwap(engine, preview).status === 'saved') announcer.success('Plan updated')
    else fail()
  }

  function lookupName(exerciseId: string): string {
    return lookupOf(view)(exerciseId)?.name ?? 'the new exercise'
  }

  async function removeGroup(group: ExerciseGroup) {
    const done = group.sets.filter((s) => s.done).length
    const ok = await confirm({
      title: `Remove ${group.name}?`,
      message:
        done > 0
          ? `Deletes ${setsText(group.sets.length)}, ${done} done. You can undo this.`
          : 'Its sets are deleted. You can undo this.',
      confirmLabel: 'Remove',
      destructive: true,
    })
    const firstSet = group.sets[0]
    if (!ok || firstSet === undefined) return
    settle(removeExercise(engine, workoutId, firstSet.id, opts()), `${group.name} removed`)
  }

  function switchLayout(next: 'list' | 'focus') {
    try {
      chooseLayout(store, workoutId, next)
    } catch {
      // A layout is a view choice; the session itself is unaffected.
    }
    refreshDrafts()
    announcer.say(next === 'focus' ? 'Focus view' : 'List view')
  }

  return (
    <Screen title={session.workout.name ?? 'Session'} sync scroll={false} squawk="Session">
      <View style={styles.status}>
        <Elapsed startedAt={session.workout.startedAt} />
        <Button
          variant="secondary"
          title={layout === 'focus' ? 'List' : 'Focus'}
          accessibilityLabel={layout === 'focus' ? 'Show all exercises' : 'Show one set at a time'}
          accessibilityHint="Changes the view for this session only"
          onPress={() => switchLayout(layout === 'focus' ? 'list' : 'focus')}
        />
        <Button variant="secondary" title="Finish" onPress={() => void finish()} />
      </View>
      {error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
      {/* Kept as a real view: made only while touches are held, it would lose the scroll to the top. */}
      <View style={styles.fill} collapsable={false} pointerEvents={touchesHeld ? 'none' : 'auto'}>
        {layout === 'focus' ? (
          <FocusView
            session={session}
            editor={editorFor}
            bottomInset={dockHeight}
            onMore={setMenuFor}
            onTyping={(open) => {
              if (!open) settleTouches()
              setTyping(open)
            }}
            footer={
              <>
                <Button variant="secondary" title="Add exercise" onPress={() => setAdding(true)} />
                <SessionNote
                  note={session.workout.note}
                  onSave={(text) =>
                    settle(setSessionNote(engine, workoutId, text, opts()), 'Note saved')
                  }
                />
              </>
            }
          />
        ) : (
          <ScrollView
            ref={scroll}
            style={styles.fill}
            contentContainerStyle={[styles.list, { paddingBottom: dockHeight + spacing.xl }]}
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
                  partners={partnersOf(session, group)}
                  unit={unit}
                  warmup={warmupPrompt(view, workoutId, group.key, drafts, store)}
                  onAddWarmups={() => {
                    const result = addWarmups(
                      engine,
                      workoutId,
                      group.key,
                      { newId: newRowId },
                      opts(),
                    )
                    if (result.status === 'none') refreshDrafts()
                    else settle(result, `Warm-ups added to ${group.name}`)
                  }}
                  onWhy={setWhy}
                  currentSetId={session.currentSetId}
                  first={index === 0}
                  last={index === session.groups.length - 1}
                  onEdit={openEditor}
                  onRetry={(set) => void complete(set, group, 'as_prescribed')}
                  onMove={(direction) => move(group, direction)}
                  onSetCurrent={(setId) => {
                    setPointer(setId)
                    announcer.say(`${group.name} is current`)
                  }}
                  onAddSet={(setId) =>
                    settle(
                      addSet(engine, setId, { newId: newRowId }, opts()),
                      `Set added to ${group.name}`,
                    )
                  }
                  onMore={() => setMenuFor(group)}
                />
              </View>
            ))}
            <Button variant="secondary" title="Add exercise" onPress={() => setAdding(true)} />
            <SessionNote
              note={session.workout.note}
              onSave={(text) =>
                settle(setSessionNote(engine, workoutId, text, opts()), 'Note saved')
              }
            />
            <Button variant="destructive" title="Discard session" onPress={() => void discard()} />
          </ScrollView>
        )}
        <View
          style={styles.docks}
          onLayout={(event) => setDockHeight(event.nativeEvent.layout.height)}
        >
          {last !== null && !typing && (
            <View style={styles.undo}>
              <Text variant="secondary" tone="secondary" style={styles.fill} numberOfLines={2}>
                {last.label}
              </Text>
              <Button
                variant="secondary"
                title="Undo"
                accessibilityHint={`Undoes: ${last.label}`}
                onPress={() => {
                  // S1: values typed in the open editor (Focus) are kept as its draft.
                  const result = undo(
                    engine,
                    last.token,
                    { newId: newRowId },
                    { ...opts(), editor: editorValues.current },
                  )
                  // Gone: the rows it would touch were removed, so it can never apply.
                  if (result.status === 'gone') setLast(null)
                  if (settle(result, `Undone: ${last.label}`)) {
                    setLast(null)
                    // The marker goes back to the set the undo reopened (or to the cursor rule).
                    setPointer(undoneLogOf(last.token))
                  }
                }}
              />
            </View>
          )}
          {alertsOff && !typing && (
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
          {layout === 'list' && (
            <PrimarySlot
              action={primaryAction(view, workoutId, drafts, pointer)}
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
                else if (action.kind === 'enter') openEditor(action.setId)
                else if (action.kind === 'finish') void finish()
              }}
            />
          )}
        </View>
      </View>

      <Sheet
        visible={editingSet !== null && layout === 'list'}
        title={editingSet ? `${editingSet.group.name}, ${setName(editingSet.set)}` : 'Set'}
        onClose={closeEditor}
        // The editor's own Done logs the set; this one only closes the sheet.
        closeLabel="Close"
      >
        {editingSet !== null && editorFor(editingSet)}
      </Sheet>

      <ExerciseMenu
        group={menuFor}
        session={session}
        onClose={() => setMenuFor(null)}
        onSuperset={(group) => {
          const first = group.sets[0]
          if (first === undefined) return
          const result = supersetWithNext(engine, workoutId, first.id, { newId: newRowId }, opts())
          if (settle(result, `${group.name} in a superset with the next exercise`)) setMenuFor(null)
        }}
        onLeave={(group) => {
          const first = group.sets[0]
          if (first === undefined) return
          if (
            settle(leaveSuperset(engine, workoutId, first.id, opts()), `${group.name} on its own`)
          )
            setMenuFor(null)
        }}
        onWithin={(group, direction) => {
          const first = group.sets[0]
          if (first === undefined) return
          const result = moveExercise(engine, workoutId, first.id, direction, opts(), true)
          if (result.status === 'moved')
            settle(
              { status: 'saved', undo: result.undo },
              `${group.name} moved ${direction === 'up' ? 'earlier' : 'later'} in its superset`,
            )
          else settle(result, '')
        }}
        onNote={(group) => {
          setMenuFor(null)
          setNoteFor(group)
        }}
        onSwap={(group) => {
          setMenuFor(null)
          setSwapFor(group)
        }}
        stationsFor={(group) =>
          group.sets.some((set) => set.done) ? [] : stationChoices(view, group.exerciseId)
        }
        onStation={(group) => {
          setMenuFor(null)
          setStationFor(group)
        }}
        onRemove={(group) => {
          setMenuFor(null)
          void removeGroup(group)
        }}
        onHowTo={(group) => {
          afterMenu.later(() => nav.push(<ExerciseDetailScreen exerciseId={group.exerciseId} />))
          setMenuFor(null)
        }}
        onDismissed={afterMenu.dismissed}
      />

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

      <ReplacementSheet
        source={swapFor}
        onClose={() => setSwapFor(null)}
        onPick={(toId, stationId) => {
          if (swapFor !== null) void swap(swapFor, toId, stationId)
        }}
      />

      <Sheet
        visible={stationFor !== null}
        title={stationFor === null ? 'Station' : `${stationFor.name} station`}
        onClose={() => setStationFor(null)}
      >
        {stationFor !== null && (
          <View style={styles.sheet}>
            {[
              ...stationChoices(view, stationFor.exerciseId),
              { id: null as string | null, name: 'No station', gymName: null },
            ].map((station) => (
              <ListRow
                key={station.id ?? 'none'}
                title={station.name}
                detail={station.gymName === null ? undefined : `At ${station.gymName}`}
                onPress={() => {
                  const first = stationFor.sets[0]
                  if (first === undefined) return
                  const result = setStation(engine, workoutId, first.id, station.id, opts())
                  if (result.status === 'locked') {
                    const message = 'A set is logged, so the station is fixed. Swap to change it.'
                    announcer.say(message)
                    setError(message)
                    setStationFor(null)
                    return
                  }
                  if (settle(result, `${stationFor.name} at ${station.name}`)) setStationFor(null)
                }}
              />
            ))}
          </View>
        )}
      </Sheet>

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

/** The names of the other exercises in this one's superset. */
function partnersOf(session: SessionView, group: ExerciseGroup): string[] {
  if (group.superset === null) return []
  return session.groups
    .filter((g) => g.superset === group.superset && g.key !== group.key)
    .map((g) => g.name)
}

function readLayout(store: ReturnType<typeof useSessionStore>, workoutId: string) {
  try {
    return sessionLayout(store, workoutId)
  } catch {
    return 'list' as const
  }
}

function readPrefs(store: ReturnType<typeof useSessionStore>) {
  try {
    return store.prefs()
  } catch {
    return { showSteppers: true, sessionView: 'list' as const, voice: false }
  }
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
  // S17: the dock asks for the other side by name.
  const side = set.side === null ? '' : `${set.side} side, `
  return (
    <Button
      title={`Done: ${side}${setRowText(shown.load, shown.reps, unit, set.basis)}`}
      accessibilityLabel={doneLabel({
        load: spokenLoad(shown.load, unit, set.basis),
        basis: set.basis,
        reps: shown.reps,
        side: set.side,
      })}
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
      accessibilityLabel={elapsedLabel(ms)}
      accessibilityRole="timer"
    >
      {clockText(ms)}
    </Text>
  )
}

function ExerciseCard({
  group,
  partners,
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
  onSetCurrent,
  onAddSet,
  onMore,
}: {
  group: ExerciseGroup
  /** S12: the other exercises in this one's superset. */
  partners: string[]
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
  /** S19: make this exercise's next set the current one. */
  onSetCurrent: (setId: string) => void
  onAddSet: (setId: string) => void
  onMore: () => void
}) {
  const lastSet = group.sets[group.sets.length - 1]
  // Step 3d: the warm-up prompt reads its loads the way the block's sets do.
  const basis = group.sets[0]?.basis ?? null
  const finished = group.sets.every((set) => set.done)
  const [open, setOpen] = useState(false)
  const holdsCurrent = group.sets.some((set) => set.id === currentSetId)
  // C1: the station planned for this exercise, stamped on its sets when the session started.
  const view = useView()
  const firstRow = view.read('sets', group.sets[0]?.id ?? '')
  const stationId = firstRow?.stationId
  const station = stationName(view, typeof stationId === 'string' ? stationId : null)
  // Step 3e: a block on a machine with no history of its own says where its loads came from.
  const otherMachine =
    finished || typeof stationId !== 'string'
      ? null
      : machineNote(view, String(firstRow?.workoutId ?? ''), group.exerciseId, stationId)
  const nextUndone = group.sets.find((set) => !set.done)
  const superset =
    partners.length === 0 ? null : (
      <Text variant="caption" tone="accent">
        {`Superset with ${partners.join(' and ')}`}
      </Text>
    )
  // S19: a finished exercise folds to one line; it opens again to correct a set.
  const unsaved = group.sets.some((set) => set.correction !== null)
  if (finished && !open)
    return (
      <Card>
        <Tap
          onPress={() => setOpen(true)}
          accessibilityLabel={`${group.name}, done, ${setsText(group.sets.length)}${unsaved ? ', edit not saved' : ''}`}
          accessibilityHint="Shows its sets"
          style={styles.folded}
        >
          <Text variant="headline" style={styles.fill}>
            {group.name}
          </Text>
          <CheckIcon color={colors.accentDone} />
          <Text variant="secondary" tone="secondary">
            {`${setsText(group.sets.length)} done`}
          </Text>
        </Tap>
        {unsaved && (
          <Text variant="caption" tone="secondary">
            Edit not saved. Open the exercise to save it.
          </Text>
        )}
        {superset}
      </Card>
    )
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        {group.name}
      </Text>
      {superset}
      {station !== null && (
        <Text variant="caption" tone="secondary">
          {`At ${station}`}
        </Text>
      )}
      {otherMachine !== null && (
        <Text variant="caption" tone="secondary">
          {otherMachine}
        </Text>
      )}
      {!finished && <TimeOffNote group={group} />}
      {holdsCurrent && (
        <Text variant="caption" tone="accent">
          Current exercise
        </Text>
      )}
      {group.item?.note != null && (
        <Text variant="secondary" tone="secondary">
          {group.item.note}
        </Text>
      )}
      {warmup !== null && (
        <View style={styles.warmup}>
          <Text
            variant="secondary"
            accessibilityLabel={warmupLabel(
              warmup.map((w) => ({ load: spokenLoad(w.load, unit, basis), reps: w.reps })),
              basis,
            )}
          >
            Warm up first:{' '}
            {warmup.map((w) => `${loadText(w.load, unit, basis)} × ${w.reps}`).join(', ')}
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
        const child = set.kind === 'drop' || set.kind === 'burst'
        const label = setRowLabel({
          index: set.number,
          load: spokenLoad(shown.load, unit, set.basis),
          basis: set.basis,
          reps: shown.reps,
          state,
          warmup: set.kind === 'warmup',
          rir: set.done ? set.rir : null,
          child:
            (set.kind === 'drop' || set.kind === 'burst') && set.sub !== null
              ? { kind: set.kind, index: set.sub }
              : null,
          side: set.side,
        })
        const draftWords =
          set.draft === null ? '' : set.draft.notSaved ? ', not saved' : ', draft, not logged'
        const cues = rowCues(
          state,
          set.draft === null ? null : set.draft.notSaved ? 'not_saved' : 'draft',
        )
        return (
          <View key={set.id} style={styles.setBlock}>
            <Tap
              onPress={() => onEdit(set.id)}
              onLongPress={() => onEdit(set.id)}
              accessibilityLabel={`${label}${draftWords}`}
              accessibilityHint="Opens the set to edit"
              style={[
                styles.row,
                child && styles.child,
                state === 'active' && styles.active,
                set.draft !== null && styles.draft,
              ]}
            >
              <Text variant="number" tone="secondary" style={styles.index}>
                {rowTag(set)}
              </Text>
              <Text variant="number" style={styles.fill}>
                {setRowText(shown.load, shown.reps, unit, set.basis)}
              </Text>
              {set.done && set.rir !== null && (
                <Text variant="caption" tone="secondary">
                  RIR {set.rir >= 5 ? '5+' : set.rir}
                </Text>
              )}
              {cues.map((cue) =>
                cue === 'tick' ? (
                  <FadeIn key={cue} motion="quick" pop>
                    <CheckIcon color={colors.accentDone} />
                  </FadeIn>
                ) : (
                  <Text
                    key={cue}
                    variant="caption"
                    tone={cue === 'Next' ? 'accent' : cue === 'Not saved' ? 'danger' : 'secondary'}
                  >
                    {cue}
                  </Text>
                ),
              )}
            </Tap>
            {set.correction !== null && (
              <Text variant="caption" tone="secondary">
                Edit not saved. Open the set to save it.
              </Text>
            )}
            {set.draft?.notSaved === true && (
              <Button
                variant="secondary"
                title="Retry"
                accessibilityLabel={`Retry logging ${group.name}, ${setName(set)}`}
                onPress={() => onRetry(set)}
              />
            )}
          </View>
        )
      })}
      <View style={styles.actions}>
        {!holdsCurrent && nextUndone !== undefined && (
          <Button
            variant="secondary"
            title="Set current"
            accessibilityLabel={`Make ${group.name} current`}
            onPress={() => onSetCurrent(nextUndone.id)}
          />
        )}
        {lastSet !== undefined && (
          <Button variant="secondary" title="Add set" onPress={() => onAddSet(lastSet.id)} />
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
        <Button
          variant="secondary"
          title="More"
          accessibilityLabel={`More for ${group.name}`}
          accessibilityHint="How to, history, supersets, swap, station, note and remove"
          onPress={onMore}
        />
        {finished && <Button variant="secondary" title="Fold" onPress={() => setOpen(false)} />}
      </View>
    </Card>
  )
}

/** The per-exercise actions that do not fit on the card: supersets (S12), note, remove. */
function ExerciseMenu({
  group,
  session,
  onClose,
  onSuperset,
  onLeave,
  onWithin,
  onNote,
  onSwap,
  stationsFor,
  onStation,
  onRemove,
  onHowTo,
  onDismissed,
}: {
  group: ExerciseGroup | null
  session: SessionView
  onClose: () => void
  onSuperset: (group: ExerciseGroup) => void
  onLeave: (group: ExerciseGroup) => void
  onWithin: (group: ExerciseGroup, direction: 'up' | 'down') => void
  onNote: (group: ExerciseGroup) => void
  /** C2: swap the sets not yet done for another exercise. */
  onSwap: (group: ExerciseGroup) => void
  /** C1: stations that can take this exercise; empty once a set is logged (then it is fixed). */
  stationsFor: (group: ExerciseGroup) => readonly unknown[]
  onStation: (group: ExerciseGroup) => void
  onRemove: (group: ExerciseGroup) => void
  /** The exercise's steps, media and history (ExerciseDetailScreen). */
  onHowTo: (group: ExerciseGroup) => void
  /** Once the menu has closed; a screen it opens is pushed then (useAfterDismiss). */
  onDismissed: () => void
}) {
  const at = group === null ? -1 : session.groups.findIndex((g) => g.key === group.key)
  const sameGroup = (g: ExerciseGroup | undefined) =>
    group?.superset != null && g?.superset === group.superset
  // "Superset with next": there is an exercise after this one's superset.
  let end = at + 1
  while (sameGroup(session.groups[end])) end += 1
  const hasNext = at !== -1 && session.groups[end] !== undefined
  return (
    <Sheet
      visible={group !== null}
      title={group?.name ?? 'Exercise'}
      onClose={onClose}
      onDismissed={onDismissed}
    >
      {group !== null && (
        <View style={styles.sheet}>
          <Button
            variant="secondary"
            title="How to and history"
            accessibilityLabel={`How to and history for ${group.name}`}
            accessibilityHint="Opens its steps, media and past sets; the session stays open"
            onPress={() => onHowTo(group)}
          />
          {hasNext && (
            <Button
              variant="secondary"
              title="Superset with next"
              accessibilityHint="Alternates its sets with the next exercise, resting after the round"
              onPress={() => onSuperset(group)}
            />
          )}
          {group.superset !== null && (
            <>
              <Button
                variant="secondary"
                title="Earlier in superset"
                disabled={!sameGroup(session.groups[at - 1])}
                onPress={() => onWithin(group, 'up')}
              />
              <Button
                variant="secondary"
                title="Later in superset"
                disabled={!sameGroup(session.groups[at + 1])}
                onPress={() => onWithin(group, 'down')}
              />
              <Button variant="secondary" title="Leave superset" onPress={() => onLeave(group)} />
            </>
          )}
          {group.item !== null && (
            <Button
              variant="secondary"
              title="Note"
              accessibilityHint="Pins a note to this exercise in the routine"
              onPress={() => onNote(group)}
            />
          )}
          {group.sets.some((set) => !set.done) && (
            <Button
              variant="secondary"
              title="Swap exercise"
              accessibilityHint="Replaces it for the sets not yet done; logged sets keep it"
              onPress={() => onSwap(group)}
            />
          )}
          {stationsFor(group).length > 0 && (
            <Button
              variant="secondary"
              title="Change station"
              accessibilityHint="Fixed once a set is logged"
              onPress={() => onStation(group)}
            />
          )}
          <Button variant="destructive" title="Remove exercise" onPress={() => onRemove(group)} />
        </View>
      )}
    </Sheet>
  )
}

/** About what fits on one line of title type beside More. */
const LONG_NAME = 20

/** What the Focus view gives its inline editor. */
interface FocusControls {
  /** Skip: move on without logging. */
  skip: () => void
  /** The keypad opened on a field this far down the editor, or closed (null). */
  typing: (top: number | null) => void
}

/**
 * S19 Focus: one set at a time with large controls, Done and Skip, a set pager and Prev and Next
 * exercise. It opens on the current set (or the last one when all are done). The pointer lives in
 * this view only and is not persisted.
 */
function FocusView({
  session,
  editor,
  bottomInset,
  onMore,
  onTyping,
  footer,
}: {
  session: SessionView
  editor: (target: { group: ExerciseGroup; set: SessionSet }, focus: FocusControls) => ReactNode
  /** The docks' height, so the last controls scroll clear of them. */
  bottomInset: number
  /** Opens the shown exercise's menu (the same one List uses). */
  onMore: (group: ExerciseGroup) => void
  onTyping: (typing: boolean) => void
  /** Add exercise and the session note, below the pager. */
  footer: ReactNode
}) {
  const [pointer, setPointer] = useState<string | null>(() => focusStart(session))
  const scroll = useRef<ScrollViewInstance>(null)
  const editorTop = useRef(0)
  const target = findSet(session, pointer) ?? findSet(session, focusStart(session))
  if (target === null)
    return (
      <View style={styles.list}>
        <Empty title="No exercises yet" message="Add the first exercise to start logging." />
        {footer}
      </View>
    )
  const { group, set } = target
  const index = session.order.indexOf(set.id)
  const controls: FocusControls = {
    skip: () => setPointer(focusStep(session, set.id, 1)),
    // The typed field goes to the top, so its whole keypad shows; closing it goes back.
    typing: (top) => {
      onTyping(top !== null)
      scroll.current?.scrollTo({ y: top === null ? 0 : editorTop.current + top, animated: false })
    },
  }
  const total = Math.max(0, ...group.sets.filter((s) => s.kind !== 'warmup').map((s) => s.number))
  return (
    <ScrollView
      ref={scroll}
      style={styles.fill}
      contentContainerStyle={[styles.list, { paddingBottom: bottomInset + spacing.xl }]}
    >
      <View style={styles.focusHead}>
        <View style={styles.fill}>
          <Text
            // A long name in large type takes two lines, which push Done under the docks.
            variant={group.name.length > LONG_NAME ? 'headline' : 'title'}
            accessibilityRole="header"
          >
            {group.name}
          </Text>
          <Text variant="secondary" tone="secondary">
            {`${setName(set)}${set.kind === 'warmup' || total === 0 ? '' : ` of ${total}`}`}
            {set.done ? ', done' : ''}
          </Text>
        </View>
        <Button
          variant="secondary"
          title="More"
          accessibilityLabel={`More for ${group.name}`}
          accessibilityHint="How to, history, supersets, swap, station, note and remove"
          onPress={() => onMore(group)}
        />
      </View>
      <TimeOffNote group={group} />
      <FocusAdvance key={set.id} session={session} setId={set.id} onMove={setPointer} />
      <View
        onLayout={(event) => {
          editorTop.current = event.nativeEvent.layout.y
        }}
      >
        {editor(target, controls)}
      </View>
      <View style={styles.actions}>
        <Button
          variant="secondary"
          title="Previous set"
          disabled={index <= 0}
          onPress={() => setPointer(focusStep(session, set.id, -1))}
        />
        <Button
          variant="secondary"
          title="Next set"
          disabled={index >= session.order.length - 1}
          onPress={() => setPointer(focusStep(session, set.id, 1))}
        />
      </View>
      <View style={styles.actions}>
        <Button
          variant="secondary"
          title="Previous exercise"
          disabled={session.groups[0]?.key === group.key}
          onPress={() => setPointer(focusExercise(session, set.id, -1))}
        />
        <Button
          variant="secondary"
          title="Next exercise"
          disabled={session.groups.at(-1)?.key === group.key}
          onPress={() => setPointer(focusExercise(session, set.id, 1))}
        />
      </View>
      {footer}
    </ScrollView>
  )
}

/** Why the loads are lighter, or did not go up, after time away from the lift. */
function TimeOffNote({ group }: { group: ExerciseGroup }) {
  const view = useView()
  const store = useSessionStore()
  const ids = group.sets.map((set) => set.id)
  const workoutId = view.read('sets', ids[0] ?? '')?.workoutId
  const note = typeof workoutId === 'string' ? timeOffNote(view, store, workoutId, ids) : null
  if (note === null) return null
  return (
    <Text variant="caption" tone="secondary">
      {note}
    </Text>
  )
}

/** After the shown set is logged, Focus moves on to the next set in round order. */
function FocusAdvance({
  session,
  setId,
  onMove,
}: {
  session: SessionView
  setId: string
  onMove: (setId: string) => void
}) {
  const done = findSet(session, setId)?.set.done === true
  // Keyed by set, so paging onto a done set starts from its own state and never moves on.
  const previous = useRef<{ setId: string; done: boolean }>({ setId, done })
  useEffect(() => {
    const now = { setId, done }
    if (shouldAdvance(previous.current, now)) {
      const next = advanceAfter(session, setId)
      if (next !== null) onMove(next)
    }
    previous.current = now
  }, [done, session, setId, onMove])
  return null
}

function SessionNote({ note, onSave }: { note: string | null; onSave: (text: string) => void }) {
  const [text, setText, latestText] = useLatest(note ?? '')
  useEffect(() => setText(note ?? ''), [note, setText])
  return (
    <TextField
      label="Session note"
      value={text}
      onChangeText={setText}
      onEndEditing={() => {
        const typed = latestText()
        if (typed.trim() !== (note ?? '')) onSave(typed)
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
  const [text, setText, latestText] = useLatest('')
  useEffect(() => setText(group?.item?.note ?? ''), [group, setText])
  return (
    <Sheet
      visible={group !== null}
      title={group ? `${group.name} note` : 'Note'}
      onClose={onClose}
      liftForKeyboard
    >
      <View style={styles.sheet}>
        <Text variant="secondary" tone="secondary">
          Saved to the routine, so it shows next time too.
        </Text>
        <TextField label="Note" value={text} onChangeText={setText} multiline autoFocus />
        <Button
          title="Save note"
          onPress={() => {
            const itemId = group?.item?.id
            if (itemId !== undefined) onSave(itemId, latestText())
          }}
        />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  status: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  list: { gap: spacing.lg },
  /**
   * Undo, rest and the primary action, pinned over the end of the scroll content on an opaque
   * background; the content carries a bottom inset of their measured height.
   */
  docks: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    gap: spacing.lg,
    paddingTop: spacing.sm,
    backgroundColor: colors.background,
  },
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
  index: { minWidth: sizes.key },
  /** A drop or burst sits under its set. */
  child: { marginLeft: spacing.lg },
  folded: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: sizes.field },
  focusHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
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
