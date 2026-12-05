import { defaultStep, type Exercise, type Load, stepLoad, stepReps } from '@gym-next/core'
import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { loadWords, repsWords } from '../../a11y/labels.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Stepper, Text, TextField } from '../../ui/index.ts'
import { displayLoad, editedLoad } from './format.ts'
import type { SessionSet, SetEdit } from './session-model.ts'

export interface EditorEntry {
  load: Load | null
  reps: number | null
}

/**
 * Load and reps for one set, in the settings unit: steppers to nudge, a field to type the weight.
 * It starts from the set's draft when it has one. An undone set can be logged or kept as a draft
 * (never synced); a done set can be corrected or marked not done.
 */
export function SetEditor({
  set,
  exercise,
  unit,
  onChange,
  onComplete,
  onKeepDraft,
  onSave,
  onDelete,
}: {
  set: SessionSet
  exercise: Exercise | null
  unit: 'kg' | 'lb'
  /** Every change, so leaving the app can keep the typed values as a draft (S1). */
  onChange: (entry: EditorEntry) => void
  onComplete: (entry: EditorEntry) => void
  onKeepDraft: (entry: EditorEntry) => void
  onSave: (edit: SetEdit, label: string) => void
  onDelete: () => void
}) {
  const start = set.draft ?? set
  const [load, setLoad] = useState<number | null>(displayLoad(start.load, unit)?.value ?? null)
  const [typed, setTyped] = useState(load === null ? '' : String(load))
  const [reps, setReps] = useState<number | null>(start.reps)
  const step = defaultStep(exercise ?? { primary: [] }, unit).value
  const loadMeans = exercise?.loadMeans ?? null
  // The base for "unchanged": the draft's load when editing a draft, else the row's.
  const entry = (): EditorEntry => ({ load: editedLoad(start.load, load, unit), reps })

  // biome-ignore lint/correctness/useExhaustiveDependencies: report the values whenever they change
  useEffect(() => onChange(entry()), [load, reps])

  const changeLoad = (value: number | null) => {
    setLoad(value)
    setTyped(value === null ? '' : String(value))
  }
  const typedError = typed.trim() !== '' && load === null ? 'Enter a weight like 60 or 62.5.' : null
  const invalid = typedError !== null

  return (
    <View style={styles.editor}>
      {set.draft?.notSaved === true && (
        <Text tone="danger">These values were not saved. Log the set again to retry.</Text>
      )}
      <Stepper
        label="Weight"
        valueText={loadWords(load === null ? null : { value: load, unit }, loadMeans)}
        display={load === null ? 'No weight' : `${load} ${unit}`}
        onIncrement={() => changeLoad(stepLoad(load, step, 1))}
        onDecrement={() => changeLoad(stepLoad(load, step, -1))}
      />
      <TextField
        label={`Weight in ${unit === 'kg' ? 'kilograms' : 'pounds'}`}
        value={typed}
        keyboardType="decimal-pad"
        returnKeyType="done"
        onChangeText={(text) => {
          setTyped(text)
          const value = Number(text.trim().replace(',', '.'))
          setLoad(text.trim() === '' || !Number.isFinite(value) || value < 0 ? null : value)
        }}
        error={typedError}
      />
      <Stepper
        label="Reps"
        valueText={repsWords(reps)}
        display={reps === null ? 'Not set' : String(reps)}
        onIncrement={() => setReps(stepReps(reps, 1))}
        onDecrement={() => setReps(stepReps(reps, -1))}
      />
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

const styles = StyleSheet.create({
  editor: { gap: spacing.md },
})
