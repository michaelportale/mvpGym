import { useReducer } from 'react'
import { useAnnouncer } from '../../app-context.tsx'
import { Card, ListRow, Text } from '../../ui/index.ts'
import type { TrainPrefs } from './session-store.ts'
import { useSessionStore } from './use-train.ts'

/**
 * Training settings kept on this phone only (never synced): the stepper keys (S16) and the
 * session layout new sessions open in (S19). A session can still switch from its header.
 */
export function TrainPrefsCard() {
  const store = useSessionStore()
  const announcer = useAnnouncer()
  const [, refresh] = useReducer((n: number) => n + 1, 0)
  let prefs: TrainPrefs
  try {
    prefs = store.prefs()
  } catch {
    prefs = { showSteppers: true, sessionView: 'list' }
  }
  const set = (patch: Partial<TrainPrefs>, done: string) => {
    try {
      store.setPrefs(patch)
      announcer.success(done)
    } catch {
      announcer.failure('Could not save that change.')
    }
    refresh()
  }
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Training on this phone
      </Text>
      <ListRow
        title="Show minus and plus keys"
        detail="The weight and reps can always be typed"
        selected={prefs.showSteppers}
        onPress={() =>
          set(
            { showSteppers: !prefs.showSteppers },
            prefs.showSteppers ? 'Minus and plus keys hidden' : 'Minus and plus keys shown',
          )
        }
      />
      <Text variant="secondary" tone="secondary">
        Sessions open in
      </Text>
      <ListRow
        title="List"
        detail="Every exercise, scrollable"
        selected={prefs.sessionView === 'list'}
        onPress={() => set({ sessionView: 'list' }, 'Sessions open in the list')}
      />
      <ListRow
        title="Focus"
        detail="One set at a time"
        selected={prefs.sessionView === 'focus'}
        onPress={() => set({ sessionView: 'focus' }, 'Sessions open in focus')}
      />
    </Card>
  )
}
