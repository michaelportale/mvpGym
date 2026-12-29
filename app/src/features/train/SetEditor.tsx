import {
  defaultStep,
  type Exercise,
  type Load,
  RIR_CHIPS,
  type RirChip,
  type VoiceContext,
  type VoiceOutcome,
} from '@mvpgym/core'
import { useEffect, useReducer, useRef, useState } from 'react'
import { type LayoutChangeEvent, StyleSheet, useWindowDimensions, View } from 'react-native'
import { loadWords, repsWords, rirChipLabel } from '../../a11y/labels.ts'
import { WhyLink, WhyThisInline } from '../../components/WhyThis.tsx'
import {
  colors,
  LINE_HEIGHT,
  radii,
  scaledFontSize,
  sizes,
  spacing,
  textStyles,
} from '../../theme/tokens.ts'
import { Button, CheckIcon, Stepper, Tap, Text } from '../../ui/index.ts'
import { VoiceBar } from '../voice/VoiceBar.tsx'
import { type FilledValues, fillTracker, fitFill, saidLoad } from '../voice/voice-model.ts'
import { largeLoad, loadText, typedLoadText } from './format.ts'
import { Keypad } from './Keypad.tsx'
import type { SessionSet, SetEdit } from './session-model.ts'
import {
  editorActions,
  editorBlocker,
  editorEntry,
  editorReducer,
  initialEditor,
  loadLines,
  shownLoadText,
} from './set-editor-model.ts'

/** The plate line's room while a weight is typed; a long one takes two lines. */
const HELD_LINES = 2

export interface EditorEntry {
  load: Load | null
  reps: number | null
  /** Present only when a RIR chip was touched (S9). */
  rir?: number | null
}

/**
 * Load, reps and (on working sets) RIR for one set, in the settings unit: steppers to nudge (hold
 * to repeat), the keypad to type (S16), RIR chips. It starts from the set's draft when it has
 * one. An undone set can be logged (Done waits for a load, then reps) or kept as a draft (never
 * synced); a done set can be corrected or marked not done. Why? opens inside the editor, so typed
 * values are kept (S11). A half-done per-side pair locks what is shared (S17).
 */
export function SetEditor({
  set,
  targetRir,
  exercise,
  unit,
  steppers,
  plates,
  loadHint = null,
  onChange,
  onComplete,
  onKeepDraft,
  onSave,
  onDelete,
  onAddDrop,
  onAddBurst,
  onSkip,
  onTyping,
  large = false,
  message = null,
  history = false,
  voice,
}: {
  set: SessionSet
  /** The routine item's target RIR, shown as a hint only (never as the selected chip). */
  targetRir: number | null
  exercise: Exercise | null
  unit: 'kg' | 'lb'
  /** S16 device setting: show the minus and plus keys. */
  steppers: boolean
  /** S15: the plate line for a load, or null (not a barbell, or a finished workout). */
  plates: (load: Load | null) => string | null
  /** S20: "Last on Barbell Bench Press: 80 kg" when the load is empty for want of comparable history. */
  loadHint?: string | null
  /** Every change, so leaving the app can keep the typed values as a draft (S1). */
  onChange: (entry: EditorEntry) => void
  /** Log an open set; absent in `history`, which never logs. */
  onComplete?: (entry: EditorEntry) => void
  /** Keep typed values as a draft; absent in `history`, which has no session. */
  onKeepDraft?: (entry: EditorEntry) => void
  onSave: (edit: SetEdit, label: string) => void
  onDelete: () => void
  /** S13 "+ Drop", when this set can take one. */
  onAddDrop?: () => void
  /** S14 "+ Burst", when this set can take one. */
  onAddBurst?: () => void
  /** S19 Focus: move on without logging. */
  onSkip?: () => void
  /** The keypad opened on a field this far down the editor, or closed (null). */
  onTyping?: (top: number | null) => void
  /** S19 Focus: large load and reps. */
  large?: boolean
  /** A refusal or failure from this editor's last action, shown here rather than behind the sheet. */
  message?: string | null
  /** A set of a finished workout (Progress): Save and Delete only (editorActions). */
  history?: boolean
  /**
   * Step 9: voice on an open set. What is heard fills this editor, which is the confirm step;
   * Done is still the only write. `onOutcome` counts how each utterance ended (never its words).
   */
  voice?: { context: VoiceContext; onOutcome: (outcome: VoiceOutcome) => void }
}) {
  const [state, dispatch] = useReducer(editorReducer, set, (s) =>
    initialEditor({ ...s, targetRir }, unit),
  )
  // The voice fill waiting for Done: what it set, to count the fixes made by hand after it.
  const [heard, setHeard] = useState<{
    text: string
    notes: string[]
    values: FilledValues
  } | null>(null)
  // A weight said in the other unit. It outlives `heard`: a Done that did not log (a cancelled
  // "Log this set?", a refused write) leaves the editor open and must still save it as said.
  const [said, setSaid] = useState<Load | undefined>(undefined)
  const shownValues = () => ({
    load: state.load,
    reps: state.reps,
    rir: state.rirTouched ? state.rir : null,
  })
  // Each fill is counted once: saved, said again, or dropped when this editor goes away.
  const onOutcome = useRef(voice?.onOutcome)
  onOutcome.current = voice?.onOutcome
  const fills = useRef(fillTracker((outcome) => onOutcome.current?.(outcome))).current
  useEffect(() => () => fills.dropped(), [fills])
  const step = defaultStep(exercise ?? { primary: [] }, unit).value
  const basis = set.basis
  const entry = (): EditorEntry => {
    const typed = editorEntry(state, set, unit)
    // A weight said in the other unit is saved as said while it is still the one shown.
    const kept = saidLoad(said, state.load, unit)
    return kept === null ? typed : { ...typed, load: kept }
  }
  const blocker = editorBlocker(state, exercise?.loadKind ?? 'external')
  const shownLoad = state.load === null ? null : { value: state.load, unit }
  const typedText = shownLoadText(state)
  const plateLine = set.done ? null : plates(shownLoad)
  // Whether any load gets a plate line (a barbell in an open workout), probed with a sample load.
  const takesPlates = !set.done && plates({ value: 100, unit }) !== null
  const typing = state.keypad?.field === 'load'
  const lines = loadLines({
    typing,
    empty: shownLoad === null,
    takesPlates,
    plateLine,
    hint: loadHint,
  })
  const heldLines =
    HELD_LINES * LINE_HEIGHT * scaledFontSize(textStyles.secondary, useWindowDimensions().fontScale)
  // Typed in the sheet too, the figure stands alone: with its unit, large text would wrap.
  const big = large || typing ? largeLoad(typedText, unit, basis) : null
  const otherSide = set.side === 'left' ? 'right' : 'left'
  const actions = editorActions(set.done, history ? 'history' : 'session')

  // biome-ignore lint/correctness/useExhaustiveDependencies: report the values whenever they change
  useEffect(() => onChange(entry()), [state.load, state.reps, state.rir])

  const field = state.keypad?.field ?? null
  const fieldTop = useRef({ load: 0, reps: 0 })
  // The other field's keypad may have stood above this one, so its place is told again when it moves.
  const placed = (name: 'load' | 'reps') => (event: LayoutChangeEvent) => {
    fieldTop.current[name] = event.nativeEvent.layout.y
    if (field === name) onTyping?.(fieldTop.current[name])
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: only opening a field is reported
  useEffect(() => {
    if (field !== null) onTyping?.(fieldTop.current[field])
  }, [field])
  // biome-ignore lint/correctness/useExhaustiveDependencies: closing, not moving to the other field
  useEffect(() => {
    if (field === null) return
    return () => onTyping?.(null)
  }, [field !== null])

  // In Focus these go below the buttons, so the weight, the reps and Done fit on one screen.
  const aboutSteps = !set.locked.load && (
    <WhyLink
      title={`About load steps (${step} ${unit})`}
      onPress={() => dispatch({ type: 'why', id: 'load-increments' })}
    />
  )
  const aboutRir = state.rirShown && (
    <WhyLink
      title="Why reps in reserve?"
      onPress={() => dispatch({ type: 'why', id: 'effort-gate' })}
    />
  )

  if (state.why !== null)
    return <WhyThisInline id={state.why} onBack={() => dispatch({ type: 'closeWhy' })} />

  return (
    <View style={styles.editor}>
      {message !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {message}
        </Text>
      )}
      {set.draft?.notSaved === true && (
        <Text tone="danger">These values were not saved. Log the set again to retry.</Text>
      )}
      {set.locked.load ? (
        <View style={styles.locked} accessible>
          <Text variant="number" accessibilityLabel={`Weight, ${loadWords(shownLoad, basis)}`}>
            {`Weight ${loadText(shownLoad, unit, basis)}`}
          </Text>
          <Text variant="secondary" tone="secondary">
            {set.locked.reps
              ? 'This side is logged. To change it, mark this side not done.'
              : `Same weight as the ${otherSide} side, which is logged. To change it, mark the ${otherSide} side not done.`}
          </Text>
        </View>
      ) : (
        <View onLayout={placed('load')}>
          <Stepper
            label="Weight"
            valueText={loadWords(shownLoad, basis)}
            caption={big?.label}
            display={big?.figure ?? typedLoadText(typedText, unit, basis)}
            buttons={steppers}
            large={large}
            onIncrement={() => dispatch({ type: 'step', step, direction: 1 })}
            onDecrement={() => dispatch({ type: 'step', step, direction: -1 })}
            onPressValue={() => dispatch({ type: 'openKeypad', field: 'load' })}
            valueHint="Double tap to type the weight"
          />
        </View>
      )}
      {state.keypad?.field === 'load' && (
        <Keypad
          mode="load"
          step={step}
          unit={unit}
          onKey={(key) => dispatch({ type: 'key', key })}
          onChip={(steps) => dispatch({ type: 'chip', step, steps })}
          onClose={() => dispatch({ type: 'closeKeypad' })}
        />
      )}
      {lines.plates !== null && (
        <View style={typing && { minHeight: heldLines }}>
          <Text
            variant="secondary"
            numberOfLines={typing ? HELD_LINES : undefined}
            accessibilityLiveRegion="polite"
          >
            {lines.plates}
          </Text>
        </View>
      )}
      {lines.hint !== null && (
        <Text variant="secondary" tone="secondary">
          {`${lines.hint}. Enter today's weight; it is not copied across.`}
        </Text>
      )}
      {!large && aboutSteps}
      {set.locked.reps ? (
        <Text variant="number">{`Reps ${state.reps ?? '–'}`}</Text>
      ) : (
        <View onLayout={placed('reps')}>
          <Stepper
            label="Reps"
            valueText={repsWords(state.reps)}
            display={state.reps === null ? 'Not set' : String(state.reps)}
            buttons={steppers}
            large={large}
            onIncrement={() => dispatch({ type: 'stepReps', direction: 1 })}
            onDecrement={() => dispatch({ type: 'stepReps', direction: -1 })}
            onPressValue={() => dispatch({ type: 'openKeypad', field: 'reps' })}
            valueHint="Double tap to type the reps"
          />
        </View>
      )}
      {state.keypad?.field === 'reps' && (
        <Keypad
          mode="reps"
          step={step}
          unit={unit}
          onKey={(key) => dispatch({ type: 'key', key })}
          onChip={() => undefined}
          onClose={() => dispatch({ type: 'closeKeypad' })}
        />
      )}
      {state.rirShown && (
        <View style={styles.rir}>
          <Text variant="secondary" tone="secondary">
            Reps in reserve (optional)
            {state.rirTarget === null ? '' : `, target ${state.rirTarget}`}
          </Text>
          <View style={styles.chips} accessibilityRole="radiogroup">
            {RIR_CHIPS.map((chip) => (
              <RirChipButton
                key={String(chip)}
                chip={chip}
                selected={state.rirChip === chip}
                onPress={() => dispatch({ type: 'rir', chip })}
              />
            ))}
          </View>
          {!large && aboutRir}
          {state.farFromFailure && (
            <View style={styles.note} accessibilityLiveRegion="polite">
              <Text variant="secondary">
                Far from failure: this set may build a little less muscle, and guesses this far out
                are rough. Just for information.
              </Text>
              <WhyLink
                title="What this means"
                onPress={() => dispatch({ type: 'why', id: 'effort-proximity' })}
              />
            </View>
          )}
        </View>
      )}
      {actions.includes('save') && (
        <Button
          title="Save"
          disabled={set.done && blocker === 'load' && !set.locked.load}
          onPress={() => onSave(entry(), 'saved')}
        />
      )}
      {actions.includes('markNotDone') && (
        <Button
          variant="secondary"
          title="Mark not done"
          onPress={() => onSave({ ...entry(), done: false }, 'marked not done')}
        />
      )}
      {actions.includes('complete') && (
        <>
          {voice && (
            <VoiceBar
              context={voice.context}
              unit={unit}
              heard={heard}
              onRejected={() => voice.onOutcome('rejected')}
              onFill={(fill, text) => {
                const fit = fitFill(fill, {
                  load: state.load,
                  lockedLoad: set.locked.load,
                  rirShown: state.rirShown,
                })
                // Saying it again is a fix to the fill before it.
                fills.filled(fit.values, shownValues())
                dispatch({ type: 'fill', ...fit.values })
                setHeard({ text, notes: fit.notes, values: fit.values })
                setSaid(fit.said)
              }}
            />
          )}
          <Button
            title={
              blocker === 'load'
                ? 'Enter the weight'
                : blocker === 'reps'
                  ? 'Enter the reps'
                  : 'Done'
            }
            disabled={blocker !== null}
            accessibilityHint={blocker === null ? undefined : 'Logs the set once it is entered'}
            onPress={() => {
              fills.saved(shownValues())
              setHeard(null)
              onComplete?.(entry())
            }}
          />
          {onSkip && <Button variant="secondary" title="Skip" onPress={onSkip} />}
        </>
      )}
      {actions.includes('keepDraft') && (
        <Button
          variant="secondary"
          title="Keep as draft"
          accessibilityHint="Keeps these values on this phone without logging the set"
          onPress={() => onKeepDraft?.(entry())}
        />
      )}
      {(onAddDrop || onAddBurst) && (
        <View style={styles.chips}>
          {onAddDrop && (
            <Button
              variant="secondary"
              title="+ Drop"
              accessibilityLabel="Add a drop set"
              onPress={onAddDrop}
            />
          )}
          {onAddBurst && (
            <Button
              variant="secondary"
              title="+ Burst"
              accessibilityLabel="Add a rest-pause burst"
              onPress={onAddBurst}
            />
          )}
        </View>
      )}
      {large && aboutSteps}
      {large && aboutRir}
      <Button variant="destructive" title="Delete set" onPress={onDelete} />
    </View>
  )
}

/** One RIR chip: selected shows a tick and a filled chip, not colour alone. */
function RirChipButton({
  chip,
  selected,
  onPress,
}: {
  chip: RirChip
  selected: boolean
  onPress: () => void
}) {
  return (
    <Tap
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={rirChipLabel(chip)}
      accessibilityState={{ selected, checked: selected }}
      accessibilityHint={selected ? 'Clears it' : undefined}
      style={[styles.chip, selected && styles.chipSelected]}
    >
      {selected && <CheckIcon color={colors.onAccent} size={sizes.iconSmall} />}
      <Text variant="number" tone={selected ? 'onAccent' : 'primary'}>
        {String(chip)}
      </Text>
    </Tap>
  )
}

const styles = StyleSheet.create({
  editor: { gap: spacing.md },
  rir: { gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: {
    minHeight: sizes.field,
    minWidth: sizes.field,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xxs,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.sm,
    borderWidth: sizes.border,
    borderColor: colors.separator,
    backgroundColor: colors.surfaceRaised,
  },
  chipSelected: { backgroundColor: colors.accent, borderColor: colors.accent },
  note: { gap: spacing.xs },
  locked: { gap: spacing.xxs },
})
