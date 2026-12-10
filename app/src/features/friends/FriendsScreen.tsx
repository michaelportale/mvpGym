import type { FriendCard } from '@gym-next/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ViewInstance } from 'react-native'
import { friendCodeLabel } from '../../a11y/labels.ts'
import { useAnnouncer, useNow, useView } from '../../app-context.tsx'
import { shareText, shareViewImage } from '../../native/share.ts'
import { appApi } from '../../platform.ts'
import { deviceOffset, whenText } from '../../time-words.ts'
import { Button, Card, confirm, Empty, Screen, Text, TextField, useLatest } from '../../ui/index.ts'
import { accountFrom } from '../settings/account.ts'
import {
  acceptCode,
  shareText as cardShareText,
  cardView,
  codeError,
  codeShareText,
  endFriendship,
  type FriendEntry,
  listFriends,
  makeCode,
  shownOwnCard,
} from './friends-model.ts'
import { ShareCard } from './ShareCard.tsx'

type Load =
  | { kind: 'loading' }
  | { kind: 'ok'; friends: FriendEntry[]; own: FriendCard | null }
  | { kind: 'failed'; message: string }

/**
 * Settings > Friends (F13): your own card with Share, make a code, accept a friend's code, and
 * your friends' cards, each with End friendship. Friends see only the card, never your sets.
 */
export function FriendsScreen() {
  const view = useView()
  const now = useNow(60_000)
  const announcer = useAnnouncer()
  const account = accountFrom(view.list('settings'))
  const unit = account?.unit ?? 'kg'
  const name = account?.displayName || 'Me'
  const offset = deviceOffset(now)
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null)
  const [typed, setTyped, latestTyped] = useLatest('')
  const [typedError, setTypedError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const cardRef = useRef<ViewInstance>(null)
  const refresh = useCallback(() => {
    void listFriends(appApi()).then(setLoad)
  }, [])
  useEffect(refresh, [refresh])

  // Until the server answers (or when it cannot), the phone's own build stands in, with a note.
  const shown = shownOwnCard(
    load.kind === 'ok' ? load.own : null,
    view,
    new Date(now).toISOString(),
    load.kind === 'loading',
  )
  const mine = shown.card
  const codeLive = code !== null && Date.parse(code.expiresAt) > now

  async function make() {
    setBusy(true)
    const result = await makeCode(appApi())
    setBusy(false)
    if (result.kind === 'ok') {
      setCode(result)
      announcer.success('Code made')
    } else announcer.failure(result.message)
  }

  async function accept() {
    const typedCode = latestTyped()
    const error = codeError(typedCode)
    setTypedError(error)
    if (error !== null) return
    setBusy(true)
    const result = await acceptCode(appApi(), typedCode)
    setBusy(false)
    if (result.kind === 'ok') {
      setTyped('')
      announcer.success(`You and ${result.displayName} are friends`)
      refresh()
    } else {
      setTypedError(result.message)
      announcer.failure(result.message)
    }
  }

  async function end(friend: FriendEntry) {
    const ok = await confirm({
      title: `End friendship with ${friend.displayName}?`,
      message: 'Neither of you will see the other’s card any more. You can add each other again.',
      confirmLabel: 'End friendship',
      destructive: true,
    })
    if (!ok) return
    const result = await endFriendship(appApi(), friend)
    if (result.kind === 'done') announcer.success('Friendship ended')
    else announcer.failure(result.message)
    refresh()
  }

  return (
    <Screen title="Friends">
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Your card
        </Text>
        <Text variant="secondary" tone="secondary">
          Friends see this card and nothing else: no sets, notes or body data.
        </Text>
        <ShareCard ref={cardRef} view={cardView(mine, unit, name, offset)} />
        {shown.note !== null && (
          <Text variant="caption" tone="secondary">
            {shown.note}
          </Text>
        )}
        <Button
          variant="secondary"
          title="Share card"
          accessibilityHint="Opens the share sheet with a picture of your card"
          onPress={() => void shareViewImage(cardRef, cardShareText(mine, unit, name, offset))}
        />
      </Card>
      <Card>
        <Text variant="headline" accessibilityRole="header">
          Add a friend
        </Text>
        <Text variant="secondary" tone="secondary">
          Make a code and send it to your friend, or type the code they sent you. A code works once,
          for 15 minutes.
        </Text>
        {codeLive && code !== null && (
          <>
            <Text variant="title" selectable accessibilityLabel={friendCodeLabel(code.code)}>
              {code.code}
            </Text>
            <Text variant="secondary" tone="secondary">
              {`Works once, until ${whenText(code.expiresAt, offset)}`}
            </Text>
            <Button
              variant="secondary"
              title="Share code"
              onPress={() => void shareText(codeShareText(code.code))}
            />
          </>
        )}
        <Button
          variant="secondary"
          title={codeLive ? 'Make a new code' : 'Make a code'}
          disabled={busy}
          accessibilityHint={codeLive ? 'Your current code stops working' : undefined}
          onPress={() => void make()}
        />
        <TextField
          label="Friend's code"
          value={typed}
          onChangeText={(text) => {
            setTyped(text)
            setTypedError(null)
          }}
          error={typedError}
          autoCapitalize="characters"
          autoCorrect={false}
          placeholder="ABCDE-12345"
        />
        <Button
          variant="secondary"
          title="Accept code"
          disabled={busy || typed.trim() === ''}
          onPress={() => void accept()}
        />
      </Card>
      {load.kind === 'loading' && <Text tone="secondary">Loading friends…</Text>}
      {load.kind === 'failed' && (
        <Empty
          title="Friends not loaded"
          message={load.message}
          action={{ title: 'Try again', onPress: refresh }}
        />
      )}
      {load.kind === 'ok' && load.friends.length === 0 && (
        <Empty title="No friends yet" message="Make a code above and send it to a friend." />
      )}
      {load.kind === 'ok' &&
        load.friends.map((friend) => (
          <Card key={friend.id}>
            {friend.card === null ? (
              <>
                <Text variant="headline">{friend.displayName}</Text>
                <Text tone="secondary">No card yet.</Text>
              </>
            ) : (
              <ShareCard view={cardView(friend.card, unit, friend.displayName, offset)} />
            )}
            <Text variant="caption" tone="secondary">
              {`Friends since ${whenText(friend.since, offset)}`}
            </Text>
            <Button
              variant="destructive"
              title="End friendship"
              accessibilityLabel={`End friendship with ${friend.displayName}`}
              onPress={() => void end(friend)}
            />
          </Card>
        ))}
    </Screen>
  )
}
