// Settings > Friends and Today's friend activity (F13). Owner session calls over the HTTP API
// (the token goes through the session-tokens choke point inside `Api`). Your own card comes from
// the server, which alone knows which sets an agent wrote and you have not confirmed; offline the
// phone builds it from the local replica with core's rules and says it may include those sets.
import {
  buildFriendCard,
  cleanNumber,
  convert,
  exerciseLookup,
  FRIEND_CARD_MAIN_LIFTS,
  type FriendCard,
  friendCardWorkouts,
  isoAtOffset,
  type PrMetric,
  type RowReader,
  roundToIncrement,
  type Unit,
} from '@gym-next/core'
import { loadWords } from '../../a11y/labels.ts'
import type { Api } from '../../api/api-client.ts'
import { failureWords, type Outcome } from '../../api/api-words.ts'
import { workoutsOf } from '../train/session-model.ts'

export interface FriendEntry {
  /** The friendship id, for ending it. */
  id: string
  displayName: string
  since: string
  card: FriendCard | null
}

type Failed = { kind: 'failed'; message: string }

const CODE_LENGTH = 10
/** The server's alphabet (no U), plus O, I and L, which it reads as 0 and 1. */
const CODE_SYMBOLS = /^[0-9A-TV-Z]+$/
const CODE_HELP = 'Enter the 10-character code your friend sent.'

/** Short names for the four main lifts; other exercises keep their own name. */
const LIFT_NAMES: Readonly<Record<string, string>> = {
  Barbell_Squat: 'Squat',
  'Barbell_Bench_Press_-_Medium_Grip': 'Bench Press',
  Barbell_Deadlift: 'Deadlift',
  Standing_Military_Press: 'Overhead Press',
}

const PR_WORDS: Readonly<Record<PrMetric, string>> = {
  e1rm: 'estimated 1-rep max',
  load: 'heaviest load',
  assistance: 'least assistance',
  reps: 'most reps',
  volume: 'most volume',
}

const REFUSED: Readonly<Record<string, string>> = {
  invalid_code: 'That code is wrong, used or expired. Ask your friend for a new one.',
  own_code: 'That is your own code. Send it to your friend instead.',
  too_many_attempts: 'Too many wrong codes. Wait 15 minutes and try again.',
}

function refusedWords(result: Parameters<typeof failureWords>[0]): string {
  return (
    (result.kind === 'refused' && result.code !== null && REFUSED[result.code]) ||
    failureWords(result)
  )
}

/** The code as the server expects it ("ABCDE-12345"), or null when it cannot be one. */
function canonicalCode(text: string): string | null {
  const code = text.toUpperCase().replace(/[\s-]/g, '')
  return code.length === CODE_LENGTH && CODE_SYMBOLS.test(code)
    ? `${code.slice(0, 5)}-${code.slice(5)}`
    : null
}

/** Why a typed code cannot be sent yet, or null when it can. */
export function codeError(text: string): string | null {
  return canonicalCode(text) === null ? CODE_HELP : null
}

/** A new single-use code (valid 15 minutes) to send to a friend. */
export async function makeCode(
  api: Api,
): Promise<{ kind: 'ok'; code: string; expiresAt: string } | Failed> {
  const result = await api.post('/v1/friends/codes')
  if (result.kind !== 'ok') return { kind: 'failed', message: refusedWords(result) }
  const body = result.body as { code?: unknown; expiresAt?: unknown } | null
  if (typeof body?.code !== 'string' || typeof body.expiresAt !== 'string')
    return { kind: 'failed', message: 'The server sent an unreadable code. Try again.' }
  return { kind: 'ok', code: body.code, expiresAt: body.expiresAt }
}

/** Accept a friend's code. Nothing is sent until the code has the right shape. */
export async function acceptCode(
  api: Api,
  text: string,
): Promise<{ kind: 'ok'; displayName: string } | Failed> {
  const code = canonicalCode(text)
  if (code === null) return { kind: 'failed', message: CODE_HELP }
  const result = await api.post('/v1/friends/accept', { code })
  if (result.kind !== 'ok') return { kind: 'failed', message: refusedWords(result) }
  const name = (result.body as { displayName?: unknown } | null)?.displayName
  return { kind: 'ok', displayName: typeof name === 'string' ? name : 'your friend' }
}

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

/** A card as the server sent it, or null when any part of it is not a card. */
function parseCard(value: unknown): FriendCard | null {
  const c = value as Record<string, unknown> | null
  if (
    typeof c !== 'object' ||
    c === null ||
    typeof c.computedAt !== 'string' ||
    !Array.isArray(c.mainLifts) ||
    !Array.isArray(c.recentPrs) ||
    !isNumber(c.weeklyStreak) ||
    !isNumber(c.sessionsPerWeek) ||
    !isNumber(c.totalWorkouts)
  )
    return null
  const lifts = c.mainLifts as Record<string, unknown>[]
  const prs = c.recentPrs as Record<string, unknown>[]
  const named = (l: Record<string, unknown>) =>
    typeof l?.exerciseId === 'string' &&
    typeof l.exerciseName === 'string' &&
    typeof l.achievedAt === 'string'
  if (!lifts.every((l) => named(l) && isNumber(l.e1rmKg))) return null
  if (
    !prs.every(
      (p) => named(p) && isNumber(p.value) && typeof p.metric === 'string' && p.metric in PR_WORDS,
    )
  )
    return null
  return value as FriendCard
}

/** Your friends and their cards, by name, and your own card as they see it (null if unreadable). */
export async function listFriends(
  api: Api,
): Promise<{ kind: 'ok'; friends: FriendEntry[]; own: FriendCard | null } | Failed> {
  const result = await api.get('/v1/friends/cards')
  if (result.kind !== 'ok') return { kind: 'failed', message: refusedWords(result) }
  const body = result.body as { friends?: unknown; own?: unknown } | null
  const list = body?.friends
  const friends = (Array.isArray(list) ? list : []).flatMap((value): FriendEntry[] => {
    const f = value as Record<string, unknown>
    if (
      typeof f?.id !== 'string' ||
      typeof f.displayName !== 'string' ||
      typeof f.since !== 'string'
    )
      return []
    return [{ id: f.id, displayName: f.displayName, since: f.since, card: parseCard(f.card) }]
  })
  return { kind: 'ok', friends, own: parseCard(body?.own) }
}

/** End a friendship: from now on neither of you sees the other's card. */
export async function endFriendship(api: Api, friend: FriendEntry): Promise<Outcome> {
  const result = await api.del(`/v1/friends/${encodeURIComponent(friend.id)}`)
  if (result.kind === 'refused' && result.status === 404)
    return { kind: 'failed', message: 'That friendship was already ended.' }
  if (result.kind !== 'ok') return { kind: 'failed', message: refusedWords(result) }
  return { kind: 'done' }
}

/**
 * Your own card from this phone's history, by the same rules the server uses for friends, except
 * one: the replica does not record who wrote a set, so every set counts as confirmed.
 */
export function ownCard(view: RowReader, nowIso: string): FriendCard {
  const lookup = exerciseLookup(view.list('exercises'))
  return buildFriendCard(
    friendCardWorkouts(workoutsOf(view), () => false, lookup),
    lookup,
    {
      now: nowIso,
      mainLiftIds: FRIEND_CARD_MAIN_LIFTS,
    },
  )
}

export const LOCAL_CARD_NOTE =
  'Built on this phone because the server did not send your card. It may include sets an agent ' +
  'logged that you have not confirmed; friends do not see those.'

export const LOADING_CARD_NOTE =
  'Checking with the server; this may include sets an agent logged that you have not confirmed.'

/**
 * The card to show as yours: the server's when it sent one, else this phone's with a note that
 * says whether the server is still being asked or did not send it.
 */
export function shownOwnCard(
  fromServer: FriendCard | null,
  view: RowReader,
  nowIso: string,
  loading = false,
): { card: FriendCard; note: string | null } {
  if (fromServer !== null) return { card: fromServer, note: null }
  return { card: ownCard(view, nowIso), note: loading ? LOADING_CARD_NOTE : LOCAL_CARD_NOTE }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function dayText(iso: string, offsetMinutes: number): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const day = isoAtOffset(ms, offsetMinutes)
  return `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1] ?? ''}`
}

const liftName = (exerciseId: string, name: string) => LIFT_NAMES[exerciseId] ?? name

function weight(kg: number, unit: Unit): { text: string; words: string } {
  const shown = { value: cleanNumber(roundToIncrement(convert(kg, 'kg', unit), 0.1)), unit }
  return { text: `${shown.value} ${shown.unit}`, words: loadWords(shown, null) }
}

function prValue(metric: PrMetric, value: number, unit: Unit): { text: string; words: string } {
  if (metric === 'reps') {
    const reps = `${value} ${value === 1 ? 'rep' : 'reps'}`
    return { text: reps, words: reps }
  }
  return weight(value, unit)
}

export interface CardView {
  title: string
  lifts: { name: string; value: string }[]
  stats: string[]
  prs: string[]
  /** One VoiceOver stop for the whole card, in words. */
  label: string
}

/** A card as text in the viewer's unit. */
export function cardView(card: FriendCard, unit: Unit, name: string, offsetMinutes = 0): CardView {
  const lifts = card.mainLifts.map((l) => ({
    name: liftName(l.exerciseId, l.exerciseName),
    ...weight(l.e1rmKg, unit),
  }))
  const stats = [
    card.weeklyStreak > 0 ? `${card.weeklyStreak}-week streak` : 'No streak yet',
    `${card.sessionsPerWeek} ${card.sessionsPerWeek === 1 ? 'session' : 'sessions'} a week`,
    `${card.totalWorkouts} ${card.totalWorkouts === 1 ? 'workout' : 'workouts'}`,
  ]
  const prs = card.recentPrs.map((p) => {
    const value = prValue(p.metric, p.value, unit)
    const head = `${liftName(p.exerciseId, p.exerciseName)}: ${PR_WORDS[p.metric]}`
    const day = dayText(p.achievedAt, offsetMinutes)
    return { text: `${head} ${value.text}, ${day}`, words: `${head} ${value.words}, ${day}` }
  })
  const label = [
    `${name}'s card.`,
    ...lifts.map((l) => `${l.name} estimated 1-rep max ${l.words}.`),
    `${stats.join(', ')}.`,
    ...(prs.length > 0 ? [`Recent best: ${prs.map((p) => p.words).join('; ')}.`] : []),
  ].join(' ')
  return {
    title: `${name}'s card`,
    lifts: lifts.map(({ name: liftLabel, text }) => ({ name: liftLabel, value: text })),
    stats,
    prs: prs.map((p) => p.text),
    label,
  }
}

/** A friend code as plain text for the share sheet. */
export function codeShareText(code: string): string {
  return `My mvpGym friend code: ${code}`
}

/** Your card as plain text for the share sheet. */
export function shareText(card: FriendCard, unit: Unit, name: string, offsetMinutes = 0): string {
  const view = cardView(card, unit, name, offsetMinutes)
  return [
    `${name}'s training card`,
    ...view.lifts.map((l) => `${l.name}: ${l.value} estimated 1-rep max`),
    view.stats.join(' · '),
    ...(view.prs.length > 0 ? [`Recent best: ${view.prs.join('; ')}`] : []),
  ].join('\n')
}

/** Today: one line per friend with a card, their streak (or pace) and newest best. */
export function friendActivity(
  friends: readonly FriendEntry[],
  unit: Unit,
): { id: string; name: string; text: string }[] {
  return friends.flatMap((f) => {
    const card = f.card
    if (card === null) return []
    const pace =
      card.weeklyStreak > 0
        ? `${card.weeklyStreak}-week streak`
        : `${card.sessionsPerWeek} ${card.sessionsPerWeek === 1 ? 'session' : 'sessions'} a week`
    const newest = card.recentPrs[0]
    const best =
      newest === undefined
        ? []
        : [
            `New best: ${liftName(newest.exerciseId, newest.exerciseName)}, ${PR_WORDS[newest.metric]} ${prValue(newest.metric, newest.value, unit).text}`,
          ]
    return [{ id: f.id, name: f.displayName, text: [pace, ...best].join(' · ') }]
  })
}
