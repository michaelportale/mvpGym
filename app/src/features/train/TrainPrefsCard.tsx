import { useReducer } from 'react'
import { useAnnouncer } from '../../app-context.tsx'
import { Card, confirm, ListRow, Text } from '../../ui/index.ts'
import { voiceLogLines } from '../voice/voice-model.ts'
import type { TrainPrefs, VoiceCounts } from './session-store.ts'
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
    prefs = { showSteppers: true, sessionView: 'list', voice: false }
  }
  let counts: VoiceCounts = { exact: 0, 'one-fix': 0, 'many-fixes': 0, rejected: 0 }
  try {
    counts = store.voiceCounts()
  } catch {
    // Shown as zero; the switch below still works.
  }
  const resetVoice = async () => {
    const yes = await confirm({
      title: 'Start the voice test again?',
      message: 'The counts go back to zero. Your logged sets are not touched.',
      confirmLabel: 'Start again',
    })
    if (!yes) return
    try {
      store.resetVoiceCounts()
      announcer.success('Voice test started again')
    } catch {
      announcer.failure('Could not save that change.')
    }
    refresh()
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
      <Text variant="secondary" tone="secondary">
        Voice (a test)
      </Text>
      <ListRow
        title="Say a set instead of typing it"
        detail="Listens on this phone only. You check every set before it is saved."
        selected={prefs.voice}
        onPress={() => set({ voice: !prefs.voice }, prefs.voice ? 'Voice off' : 'Voice on')}
      />
      {voiceLogLines(counts).map((line) => (
        <Text key={line} variant="secondary" tone="secondary">
          {line}
        </Text>
      ))}
      <Text variant="secondary" tone="secondary">
        Only how each use ended is counted. What you said is never kept.
      </Text>
      {counts.exact + counts['one-fix'] + counts['many-fixes'] + counts.rejected > 0 && (
        <ListRow title="Start the voice test again" onPress={() => void resetVoice()} />
      )}
    </Card>
  )
}
