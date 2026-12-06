import { useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { Button, Card, Empty, ListRow, Screen } from '../../ui/index.ts'
import { CustomExerciseScreen } from './CustomExerciseScreen.tsx'
import { EQUIPMENT_NAMES, ownExercises, words } from './custom-exercise-model.ts'

/** Your own exercises, by name; tap one to edit it. */
export function CustomExercisesScreen() {
  const view = useView()
  const nav = useNav()
  const own = ownExercises(view)
  return (
    <Screen title="Your exercises">
      <Button
        title="New exercise"
        onPress={() => nav.push(<CustomExerciseScreen exerciseId={null} />)}
      />
      {own.length === 0 ? (
        <Empty
          title="No exercises of your own yet"
          message="Add a lift the library doesn't have."
        />
      ) : (
        <Card>
          {own.map((exercise) => (
            <ListRow
              key={exercise.id}
              title={exercise.name}
              detail={[
                exercise.primary[0] === undefined ? null : words(exercise.primary[0]),
                EQUIPMENT_NAMES[exercise.equipment],
              ]
                .filter((part) => part !== null)
                .join(' · ')}
              onPress={() => nav.push(<CustomExerciseScreen exerciseId={exercise.id} />)}
            />
          ))}
        </Card>
      )}
    </Screen>
  )
}
