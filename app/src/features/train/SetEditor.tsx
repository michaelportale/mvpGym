import { defaultStep, type Exercise, type Load, RIR_CHIPS, type RirChip } from '@gym-next/core'
import { useEffect, useReducer } from 'react'
import { StyleSheet, View } from 'react-native'
import { loadWords, repsWords, rirChipLabel } from '../../a11y/labels.ts'
import { WhyLink, WhyThisInline } from '../../components/WhyThis.tsx'
import { colors, radii, sizes, spacing } from '../../theme/tokens.ts'
import { Button, CheckIcon, Stepper, Tap, Text, TextField } from '../../ui/index.ts'
import type { SessionSet, SetEdit } from './session-model.ts'
import { editorEntry, editorReducer, initialEditor } from './set-editor-model.ts'

export interface EditorEntry {
  load: Load | null
  reps: number | null
  /** Present only when a RIR chip was touched (S9). */
  rir?: number | null
}

/**
 * Load, reps and (on working sets) RIR for one set, in the settings unit: steppers to nudge, a
 * field to type the weight, RIR chips. It starts from the set's draft when it has one. An undone
 * set can be logged or kept as a draft (never synced); a done set can be corrected or marked not
 * done. Why? opens inside the editor, so typed values are kept (S11).
 */
export function SetEditor({
  set,
  targetRir,
  exercise,
  unit,
  onChange,
  onComplete,
  onKeepDraft,
  onSave,
  onDelete,
}: {
  set: SessionSet
  /** The routine item's target RIR, shown as a hint only (never as the selected chip). */
  targetRir: number | null
  exercise: Exercise | null
  unit: 'kg' | 'lb'
  /** Every change, so leaving the app can keep the typed values as a draft (S1). */
  onChange: (entry: EditorEntry) => void
  onComplete: (entry: EditorEntry) => void
  onKeepDraft: (entry: EditorEntry) => void
  onSave: (edit: SetEdit, label: string) => void
  onDelete: () => void
}) {
  const [state, dispatch] = useReducer(editorReducer, set, (s) =>
    initialEditor({ ...s, targetRir }, unit),
  )
  const step = defaultStep(exercise ?? { primary: [] }, unit).value
  const loadMeans = exercise?.loadMeans ?? null
  const entry = (): EditorEntry => editorEntry(state, set, unit)
  const invalid = state.typedError !== null

  // biome-ignore lint/correctness/useExhaustiveDependencies: report the values whenever they change
  useEffect(() => onChange(entry()), [state.load, state.reps, state.rir])

  if (state.why !== null)
    return <WhyThisInline id={state.why} onBack={() => dispatch({ type: 'closeWhy' })} />

  return (
    <View style={styles.editor}>
      {set.draft?.notSaved === true && (
        <Text tone="danger">These values were not saved. Log the set again to retry.</Text>
      )}
      <Stepper
        label="Weight"
        valueText={loadWords(state.load === null ? null : { value: state.load, unit }, loadMeans)}
        display={state.load === null ? 'No weight' : `${state.load} ${unit}`}
        onIncrement={() => dispatch({ type: 'step', step, direction: 1 })}
        onDecrement={() => dispatch({ type: 'step', step, direction: -1 })}
      />
      <WhyLink
        title={`About load steps (${step} ${unit})`}
        onPress={() => dispatch({ type: 'why', id: 'load-increments' })}
      />
      <TextField
        label={`Weight in ${unit === 'kg' ? 'kilograms' : 'pounds'}`}
        value={state.typed}
        keyboardType="decimal-pad"
        returnKeyType="done"
        onChangeText={(text) => dispatch({ type: 'typed', text })}
        error={state.typedError}
      />
      <Stepper
        label="Reps"
        valueText={repsWords(state.reps)}
        display={state.reps === null ? 'Not set' : String(state.reps)}
        onIncrement={() => dispatch({ type: 'stepReps', direction: 1 })}
        onDecrement={() => dispatch({ type: 'stepReps', direction: -1 })}
      />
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
          <WhyLink
            title="Why reps in reserve?"
            onPress={() => dispatch({ type: 'why', id: 'effort-gate' })}
          />
          {state.farFromFailure && (
            <View style={styles.note} accessibilityLiveRegion="polite">
              <Text variant="secondary">This looks far from failure.</Text>
              <WhyLink
                title="What this means"
                onPress={() => dispatch({ type: 'why', id: 'effort-proximity' })}
              />
            </View>
          )}
        </View>
      )}
      {set.done ? (
        <>
          <Button title="Save" disabled={invalid} onPress={() => onSave(entry(), 'saved')} />
          <Button
            variant="secondary"
            title="Mark not done"
            disabled={invalid}
            onPress={() => onSave({ ...entry(), done: false }, 'marked not done')}
          />
        </>
      ) : (
        <>
          <Button title="Done" disabled={invalid} onPress={() => onComplete(entry())} />
          <Button
            variant="secondary"
            title="Keep as draft"
            disabled={invalid}
            accessibilityHint="Keeps these values on this phone without logging the set"
            onPress={() => onKeepDraft(entry())}
          />
        </>
      )}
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
})
