import { useState } from 'react'
import { useHaptics, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, confirm, Sheet, Text, useAfterDismiss } from '../../ui/index.ts'
import { ExercisePickerList } from '../exercises/ExerciseSearch.tsx'
import { toggleTick } from '../exercises/exercises-model.ts'
import { lookupOf } from '../train/session-model.ts'
import { newRowId, useUnit } from '../train/use-train.ts'
import { CustomExerciseScreen } from './CustomExerciseScreen.tsx'
import { addExerciseItems, exerciseCountText, routineOf } from './plan-model.ts'
import { createSubmitGuard, type SubmitGuard } from './plan-sheet-model.ts'
import { useWriteFeedback } from './use-plan.ts'

interface Picking {
  open: boolean
  /** In the order ticked, which is the order they are added in. */
  ticked: readonly string[]
  submit: SubmitGuard
}

/** "Add exercises": ticks several in the Exercises list, across searches, and adds them at once. */
export function AddExercises({ routineId }: { routineId: string }) {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const haptics = useHaptics()
  const unit = useUnit()
  const feedback = useWriteFeedback()
  const after = useAfterDismiss()
  const [{ open, ticked, submit }, setPicking] = useState<Picking>(() => ({
    open: false,
    ticked: [],
    submit: createSubmitGuard(),
  }))
  const already = routineOf(view, routineId)?.items.map((item) => item.exerciseId) ?? []

  function add(ids: readonly string[]): boolean {
    const [only] = ids
    const said =
      ids.length === 1 && only !== undefined
        ? (lookupOf(host.engine.view())(only)?.name ?? 'Exercise')
        : exerciseCountText(ids.length)
    const result = addExerciseItems(host.engine, routineId, ids, unit, { newId: newRowId })
    if (!feedback.report(result, `${said} added`)) return false
    haptics.play('saved')
    return true
  }

  function close() {
    feedback.clear()
    setPicking((p) => ({ ...p, open: false }))
  }

  /** Closes the sheet, asking first when that drops ticks. */
  async function leave(then?: () => void): Promise<boolean> {
    const ok =
      ticked.length === 0 ||
      (await confirm({
        title: `Discard ${exerciseCountText(ticked.length)}?`,
        message: 'What you ticked has not been added yet.',
        confirmLabel: 'Discard',
        destructive: true,
      }))
    if (!ok) return false
    if (then !== undefined) after.later(then)
    close()
    return true
  }

  return (
    <>
      {feedback.error !== null && !open && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {feedback.error}
        </Text>
      )}
      <Button
        variant="secondary"
        title="Add exercises"
        onPress={() => {
          feedback.clear()
          setPicking({ open: true, ticked: [], submit: createSubmitGuard() })
        }}
      />
      <Sheet
        visible={open}
        title="Add exercises"
        closeLabel="Close"
        error={feedback.error}
        liftForKeyboard
        onClose={() => submit(leave)}
        onDismissed={after.dismissed}
        footer={
          <Button
            title={ticked.length === 0 ? 'Tick exercises to add' : `Add ${ticked.length}`}
            accessibilityLabel={
              ticked.length === 0
                ? 'Tick exercises to add'
                : `Add ${exerciseCountText(ticked.length)}`
            }
            disabled={ticked.length === 0}
            onPress={() =>
              submit(() => {
                if (!add(ticked)) return false
                close()
                return true
              })
            }
          />
        }
      >
        {open && (
          <ExercisePickerList
            ticked={ticked}
            already={already}
            onPick={(id) => setPicking((p) => ({ ...p, ticked: toggleTick(p.ticked, id) }))}
            blankHeader={
              <Button
                variant="secondary"
                title="New exercise"
                onPress={() =>
                  submit(() =>
                    leave(() =>
                      nav.push(
                        <CustomExerciseScreen exerciseId={null} onCreated={(id) => add([id])} />,
                      ),
                    ),
                  )
                }
              />
            }
          />
        )}
      </Sheet>
    </>
  )
}
