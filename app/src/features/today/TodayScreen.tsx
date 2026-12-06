import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useAnnouncer, useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { fetchAppAgentChanges } from '../../platform.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, Chip, ListRow, Screen, Text, TextField } from '../../ui/index.ts'
import { deviceNow } from '../train/clock.ts'
import { newRowId, useSessionStore, useStartSession, useUnit } from '../train/use-train.ts'
import { AdjustScreen } from './AdjustScreen.tsx'
import { type AgentChange, agentBanner } from './agent-model.ts'
import { CoverageScreen } from './CoverageScreen.tsx'
import { homeView, tapChip } from './home-model.ts'
import { useHomeCtx } from './use-today.ts'
import { saveTodayWeighIn, todayWeighIn } from './weigh-in-model.ts'

/**
 * Today (§6): resume or next session, loop chips, today's weigh-in, what was done today, the
 * week tally and the coverage glance, plus a notice when an agent changed something.
 */
export function TodayScreen() {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const announcer = useAnnouncer()
  const start = useStartSession()
  const ctx = useHomeCtx()
  const home = homeView(view, ctx)
  const [error, setError] = useState<string | null>(null)

  function run(action: () => void) {
    try {
      action()
      setError(null)
    } catch {
      const message = 'Could not start the session. Try again.'
      setError(message)
      announcer.failure(message)
    }
  }

  return (
    <Screen title="Today" sync>
      <AgentBanner />
      {error !== null && (
        <Text tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
      {home.resume !== null && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Session in progress
          </Text>
          <Text>{home.resume.title}</Text>
          <Button title="Resume" onPress={() => nav.switchTab('train')} />
        </Card>
      )}
      {home.next !== null && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            {home.next.title}
          </Text>
          {home.next.kind === 'start' && (
            <>
              {[home.next.detail, home.next.estimate]
                .filter((line) => line !== null && line !== '')
                .map((line) => (
                  <Text key={line} variant="secondary" tone="secondary">
                    {line}
                  </Text>
                ))}
              <Button
                title="Start"
                accessibilityHint="Starts this session in Train"
                onPress={() => {
                  const next = home.next
                  if (next?.kind === 'start') run(() => start.fromRoutine(next.routineId))
                }}
              />
            </>
          )}
          {home.next.kind === 'first' && (
            <Button
              variant="secondary"
              title="Open Plan"
              accessibilityHint="Make a routine in the Plan tab"
              onPress={() => nav.switchTab('plan')}
            />
          )}
          {home.chips.length > 0 && (
            <View style={styles.chips}>
              {home.chips.map((chip) => (
                <Chip
                  key={chip.routineId}
                  label={
                    chip.done ? `${chip.name}, done` : chip.next ? `${chip.name}, next` : chip.name
                  }
                  selected={chip.done}
                  onPress={() =>
                    run(() => {
                      const result = tapChip(host.engine, home, chip.routineId, {
                        now: deviceNow,
                        newId: newRowId,
                      })
                      if (result.status === 'started') nav.switchTab('train')
                    })
                  }
                />
              ))}
            </View>
          )}
          {home.chips.length > 0 && (
            <Button
              variant="secondary"
              title="Adjust ahead"
              accessibilityHint="Lay the rest of this loop on the dates you have"
              onPress={() => nav.push(<AdjustScreen />)}
            />
          )}
        </Card>
      )}
      <WeighInCard ctx={ctx} />
      <Card>
        <Text variant="headline" accessibilityRole="header">
          {home.summary.title}
        </Text>
        {home.summary.kind === 'done' && (
          <>
            {home.summary.lines.map((line) => (
              <Text key={line} variant="secondary">
                {line}
              </Text>
            ))}
            {home.summary.prs.length > 0 && (
              <Text variant="secondary" tone="accent">
                {`New best: ${home.summary.prs.join(', ')}`}
              </Text>
            )}
          </>
        )}
        {home.tally !== null && (
          <Text variant="secondary" tone="secondary">
            {home.tally}
          </Text>
        )}
      </Card>
      {home.glance !== null && (
        <Card>
          <Text variant="headline" accessibilityRole="header">
            Coverage, last 7 days
          </Text>
          {home.glance.rows.map((row) => (
            <Text key={row.muscle} variant="secondary">
              {row.text}
            </Text>
          ))}
          {home.glance.onAim !== null && (
            <Text variant="secondary" tone="secondary">
              {home.glance.onAim}
            </Text>
          )}
          <ListRow
            title="Full report and aims"
            accessibilityHint="Opens coverage per muscle and the aims you can edit"
            onPress={() => nav.push(<CoverageScreen />)}
          />
        </Card>
      )}
    </Screen>
  )
}

function WeighInCard({ ctx }: { ctx: { nowIso: string; today: string } }) {
  const host = useHost()
  const view = useView()
  const unit = useUnit()
  const announcer = useAnnouncer()
  const logged = todayWeighIn(view, ctx.today, unit)
  const [editing, setEditing] = useState(false)
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string | null>(null)

  function save() {
    const result = saveTodayWeighIn(host.engine, typed, unit, ctx, { newId: newRowId })
    if (result.status === 'saved') {
      setTyped('')
      setEditing(false)
      setError(null)
      announcer.success('Weight saved')
      return
    }
    const message =
      result.status === 'refused' ? result.reason : 'Not saved. Your phone could not store it.'
    setError(message)
    announcer.failure(message)
  }

  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Today's weight
      </Text>
      {logged !== null && !editing ? (
        <ListRow
          title={logged}
          accessibilityHint="Change today's weight"
          onPress={() => setEditing(true)}
        />
      ) : (
        <>
          <TextField
            label={`Weight in ${unit}`}
            value={typed}
            onChangeText={setTyped}
            keyboardType="decimal-pad"
            {...(error === null ? {} : { error })}
          />
          <Button title="Save weight" disabled={typed.trim() === ''} onPress={save} />
        </>
      )}
    </Card>
  )
}

/** A read-only notice of agent changes not yet seen; review and revert come later. */
function AgentBanner() {
  const store = useSessionStore()
  const [changes, setChanges] = useState<AgentChange[]>([])
  const [seen, setSeen] = useState(() => store.agentSeenSeq())
  useEffect(() => {
    let live = true
    void fetchAppAgentChanges().then((list) => {
      if (live && list !== null) setChanges(list)
    })
    return () => {
      live = false
    }
  }, [])
  const banner = agentBanner(changes, seen)
  if (banner === null) return null
  return (
    <Card>
      <Text accessibilityLiveRegion="polite">{banner.text}</Text>
      <Button
        variant="secondary"
        title="Got it"
        accessibilityHint="Hides this notice until an agent changes something else"
        onPress={() => {
          try {
            store.setAgentSeenSeq(banner.latestSeq)
          } catch {
            // Seen is a convenience; the notice simply shows again next time.
          }
          setSeen(banner.latestSeq)
        }}
      />
    </Card>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
