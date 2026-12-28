import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useHost, useView } from '../../app-context.tsx'
import { useNav } from '../../nav/nav-context.ts'
import { appApi, fetchAppAgentChanges } from '../../platform.ts'
import { spacing } from '../../theme/tokens.ts'
import { Button, Card, Chip, ListRow, Screen, Text } from '../../ui/index.ts'
import { AgentChangesScreen } from '../agents/AgentChangesScreen.tsx'
import { CardioScreen } from '../cardio/CardioScreen.tsx'
import { CoachTodayCard } from '../coach/CoachTodayCard.tsx'
import { FriendsScreen } from '../friends/FriendsScreen.tsx'
import { type FriendEntry, friendActivity, listFriends } from '../friends/friends-model.ts'
import { EffortTodayCard } from '../load/EffortTodayCard.tsx'
import { RunsTodayCard } from '../running/RunsTodayCard.tsx'
import { accountFrom } from '../settings/account.ts'
import { deviceNow } from '../train/clock.ts'
import type { StartOutcome } from '../train/session-model.ts'
import { newRowId, useSessionStore, useStartSession } from '../train/use-train.ts'
import { WhoopTodayCard } from '../whoop/WhoopTodayCard.tsx'
import { AdjustScreen } from './AdjustScreen.tsx'
import { type AgentChange, agentBanner } from './agent-model.ts'
import { CoverageScreen } from './CoverageScreen.tsx'
import { GoalsTodayCard } from './GoalsTodayCard.tsx'
import { chipText, homeView, tapChip } from './home-model.ts'
import { NutritionTodayCard } from './NutritionTodayCard.tsx'
import { useHomeCtx } from './use-today.ts'
import { WeighInCard } from './WeighInCard.tsx'

/**
 * Today (§6): resume or next session, loop chips, today's weigh-in and nutrition, what was done
 * today, the week tally and the coverage glance, plus a notice when an agent changed something.
 */
export function TodayScreen() {
  const host = useHost()
  const view = useView()
  const nav = useNav()
  const start = useStartSession()
  const sessionStore = useSessionStore()
  const ctx = useHomeCtx()
  const home = homeView(view, ctx)
  const [error, setError] = useState<string | null>(null)

  function show(outcome: StartOutcome) {
    setError(outcome.status === 'started' ? null : outcome.message)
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
                  if (next?.kind === 'start') show(start.fromRoutine(next.routineId))
                }}
              />
            </>
          )}
          {(home.next.kind === 'first' || home.next.kind === 'nothing') && (
            <>
              {home.next.detail !== null && (
                <Text variant="secondary" tone="secondary">
                  {home.next.detail}
                </Text>
              )}
              <Button
                title={home.next.action}
                accessibilityHint="Opens the Plan tab"
                onPress={() => nav.switchTab('plan')}
              />
            </>
          )}
          {home.chips.length > 0 && (
            <View style={styles.chips}>
              {home.chips.map((chip) => (
                <Chip
                  key={chip.routineId}
                  {...chipText(chip)}
                  onPress={() =>
                    show(
                      start.run(
                        () =>
                          tapChip(host.engine, home, chip.routineId, {
                            now: deviceNow,
                            newId: newRowId,
                            store: sessionStore,
                          }).status === 'started',
                      ),
                    )
                  }
                />
              ))}
            </View>
          )}
        </Card>
      )}
      {home.adjust && (
        <Button
          variant="secondary"
          title="Adjust ahead"
          accessibilityHint="Mark past planned days, or lay the rest of your rotation on the dates you have"
          onPress={() => nav.push(<AdjustScreen />)}
        />
      )}
      <EffortTodayCard today={ctx.today} />
      <WeighInCard ctx={ctx} />
      <NutritionTodayCard today={ctx.today} />
      <GoalsTodayCard nowIso={ctx.nowIso} />
      <RunsTodayCard />
      <CoachTodayCard />
      <ListRow
        title="Cardio"
        detail="Log a gym machine session, or see your runs, rides and swims"
        onPress={() => nav.push(<CardioScreen />)}
      />
      <WhoopTodayCard />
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
      <FriendsCard />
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

/** A notice of agent changes not yet seen, linking to the review screen (F10). */
function AgentBanner() {
  const store = useSessionStore()
  const nav = useNav()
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
        title="Review changes"
        accessibilityHint="Lists what agents changed, with Undo"
        onPress={() => nav.push(<AgentChangesScreen />)}
      />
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

/** Friend activity (F13): each friend's streak and newest best, from their precomputed card. */
function FriendsCard() {
  const view = useView()
  const nav = useNav()
  const [friends, setFriends] = useState<FriendEntry[]>([])
  useEffect(() => {
    let live = true
    void listFriends(appApi()).then((result) => {
      if (live && result.kind === 'ok') setFriends(result.friends)
    })
    return () => {
      live = false
    }
  }, [])
  const lines = friendActivity(friends, accountFrom(view.list('settings'))?.unit ?? 'kg')
  if (lines.length === 0) return null
  return (
    <Card>
      <Text variant="headline" accessibilityRole="header">
        Friends
      </Text>
      {lines.map((line) => (
        <Text key={line.id} variant="secondary">
          {`${line.name}: ${line.text}`}
        </Text>
      ))}
      <ListRow title="All friends and your card" onPress={() => nav.push(<FriendsScreen />)} />
    </Card>
  )
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
})
