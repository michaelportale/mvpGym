import { defaultStep, type Exercise, stepLoad, stepReps } from '@gym-next/core'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { loadWords, repsWords } from '../../a11y/labels.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Stepper, TextField } from '../../ui/index.ts'
import { displayLoad, editedLoad } from './format.ts'
import type { Entry, SessionSet, SetEdit } from './session-model.ts'

/**
 * Load and reps for one set, in the settings unit: steppers to nudge, a field to type the weight.
 * An undone set can be completed or saved; a done set can be corrected or marked not done.
 */
export function SetEditor({
  set,
  exercise,
  unit,
  onComplete,
  onSave,
  onDelete,
}: {
  set: SessionSet
  exercise: Exercise | null
  unit: 'kg' | 'lb'
  onComplete: (entry: Entry) => void
  onSave: (edit: SetEdit, label: string) => void
  onDelete: () => void
}) {
  const [load, setLoad] = useState<number | null>(displayLoad(set.load, unit)?.value ?? null)
  const [typed, setTyped] = useState(load === null ? '' : String(load))
  const [reps, setReps] = useState<number | null>(set.reps)
  const step = defaultStep(exercise ?? { primary: [] }, unit).value
  const loadMeans = exercise?.loadMeans ?? null

  const changeLoad = (value: number | null) => {
    setLoad(value)
    setTyped(value === null ? '' : String(value))
  }
  const values = () => ({ load: editedLoad(set.load, load, unit), reps })
  const typedError = typed.trim() !== '' && load === null ? 'Enter a weight like 60 or 62.5.' : null

  return (
    <View style={styles.editor}>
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
          const value = Number.parseFloat(text.replace(',', '.'))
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
          <Button title="Save" onPress={() => onSave(values(), 'saved')} />
          <Button
            variant="secondary"
            title="Mark not done"
            onPress={() => onSave({ ...values(), done: false }, 'marked not done')}
          />
        </>
      ) : (
        <>
          <Button title="Done" onPress={() => onComplete(values())} />
          <Button
            variant="secondary"
            title="Save without logging"
            onPress={() => onSave(values(), 'saved')}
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
