import type { FriendCard, RowReader, TrainingRow, TrainingTable } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { fakeApi } from '../../test-support/fake-api.ts'
import {
  acceptCode,
  cardView,
  codeError,
  codeShareText,
  endFriendship,
  type FriendEntry,
  friendActivity,
  LOADING_CARD_NOTE,
  LOCAL_CARD_NOTE,
  listFriends,
  makeCode,
  ownCard,
  shareText,
  shownOwnCard,
} from './friends-model.ts'

const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`

const card: FriendCard = {
  computedAt: '2026-12-05T10:00:00.000Z',
  mainLifts: [
    {
      exerciseId: BENCH,
      exerciseName: 'Barbell Bench Press - Medium Grip',
      e1rmKg: 116.66666,
      achievedAt: '2026-12-04T10:00:00.000Z',
    },
  ],
  recentPrs: [
    {
      exerciseId: BENCH,
      exerciseName: 'Barbell Bench Press - Medium Grip',
      metric: 'load',
      value: 100,
      achievedAt: '2026-12-04T10:00:00.000Z',
    },
  ],
  weeklyStreak: 3,
  sessionsPerWeek: 2.5,
  totalWorkouts: 12,
}

const friend = (id: string, displayName: string, value: unknown = card) => ({
  id,
  displayName,
  since: '2026-12-01T10:00:00.000Z',
  card: value,
})

describe('friends codes', () => {
  it('making a code shows it with when it expires', async () => {
    const api = fakeApi({
      'POST /v1/friends/codes': {
        kind: 'ok',
        status: 201,
        body: { code: 'ABCDE-12345', expiresAt: '2026-12-05T10:15:00.000Z' },
      },
    })
    expect(await makeCode(api)).toEqual({
      kind: 'ok',
      code: 'ABCDE-12345',
      expiresAt: '2026-12-05T10:15:00.000Z',
    })
    const offline = fakeApi({ 'POST /v1/friends/codes': { kind: 'offline' } })
    expect(await makeCode(offline)).toMatchObject({ kind: 'failed' })
  })

  it('a typed code is checked before it is sent, forgiving case, spaces and dashes', () => {
    expect(codeError('abcde 12345')).toBeNull()
    expect(codeError('ABCDE-12345')).toBeNull()
    expect(codeError('')).toBe('Enter the 10-character code your friend sent.')
    expect(codeError('ABC')).toBe('Enter the 10-character code your friend sent.')
    expect(codeError('ABCDE-1234!')).toBe('Enter the 10-character code your friend sent.')
    // Codes never contain U, so one is a typo: refused here rather than spent as a wrong guess.
    expect(codeError('ABCDU-12345')).toBe('Enter the 10-character code your friend sent.')
    // O, I and L are read as 0 and 1 by the server, so they stay allowed.
    expect(codeError('ABCDO-1IL45')).toBeNull()
  })

  it('accepting a code names the new friend; refusals are plain words', async () => {
    const api = fakeApi({
      'POST /v1/friends/accept': (body) =>
        (body as { code: string }).code === 'ABCDE-12345'
          ? { kind: 'ok', status: 200, body: friend('f1', 'Bob', undefined) }
          : (body as { code: string }).code === 'OWNOW-NCODE'
            ? { kind: 'refused', status: 409, code: 'own_code' }
            : (body as { code: string }).code === 'SLOWW-DOWNN'
              ? { kind: 'refused', status: 429, code: 'too_many_attempts' }
              : { kind: 'refused', status: 404, code: 'invalid_code' },
    })
    expect(await acceptCode(api, ' abcde-12345 ')).toEqual({ kind: 'ok', displayName: 'Bob' })
    expect(api.calls.at(-1)?.body).toEqual({ code: 'ABCDE-12345' })
    expect(await acceptCode(api, 'ZZZZZ-ZZZZZ')).toEqual({
      kind: 'failed',
      message: 'That code is wrong, used or expired. Ask your friend for a new one.',
    })
    expect(await acceptCode(api, 'OWNOW-NCODE')).toEqual({
      kind: 'failed',
      message: 'That is your own code. Send it to your friend instead.',
    })
    expect(await acceptCode(api, 'SLOWW-DOWNN')).toEqual({
      kind: 'failed',
      message: 'Too many wrong codes. Wait 15 minutes and try again.',
    })
    const calls = api.calls.length
    expect(await acceptCode(api, 'nope')).toEqual({
      kind: 'failed',
      message: 'Enter the 10-character code your friend sent.',
    })
    expect(api.calls.length).toBe(calls)
  })
})

describe('friends list', () => {
  it('lists friends with their cards and drops malformed rows and cards', async () => {
    const api = fakeApi({
      'GET /v1/friends/cards': {
        kind: 'ok',
        status: 200,
        body: {
          friends: [
            friend('f1', 'Bob'),
            friend('f2', 'Carol', null),
            friend('f3', 'Dan', { mainLifts: 'x' }),
            { id: 4 },
          ],
          own: card,
        },
      },
    })
    const listed = await listFriends(api)
    if (listed.kind !== 'ok') throw new Error('not listed')
    expect(listed.own).toEqual(card)
    for (const own of [undefined, { mainLifts: 'x' }]) {
      const older = await listFriends(
        fakeApi({
          'GET /v1/friends/cards': { kind: 'ok', status: 200, body: { friends: [], own } },
        }),
      )
      expect(older).toEqual({ kind: 'ok', friends: [], own: null })
    }
    expect(listed.friends.map((f) => [f.displayName, f.card === null])).toEqual([
      ['Bob', false],
      ['Carol', true],
      ['Dan', true],
    ])
    const failed = await listFriends(fakeApi({ 'GET /v1/friends/cards': { kind: 'signed_out' } }))
    expect(failed).toEqual({ kind: 'failed', message: 'Sign in again to do this.' })
  })

  it('ending a friendship calls the server once; already ended reads plainly', async () => {
    const api = fakeApi({
      'DELETE /v1/friends/f1': { kind: 'ok', status: 204, body: null },
    })
    const entry = (await listFriendsOf([friend('f1', 'Bob')]))[0] as FriendEntry
    expect(await endFriendship(api, entry)).toEqual({ kind: 'done' })
    expect(api.calls).toEqual([{ method: 'DELETE', path: '/v1/friends/f1', body: undefined }])
    expect(await endFriendship(api, { ...entry, id: 'gone' })).toEqual({
      kind: 'failed',
      message: 'That friendship was already ended.',
    })
  })
})

async function listFriendsOf(rows: unknown[]): Promise<FriendEntry[]> {
  const listed = await listFriends(
    fakeApi({ 'GET /v1/friends/cards': { kind: 'ok', status: 200, body: { friends: rows } } }),
  )
  if (listed.kind !== 'ok') throw new Error('not listed')
  return listed.friends
}

describe('cards', () => {
  it('a card reads in the viewer unit, with a VoiceOver label in words', () => {
    const kg = cardView(card, 'kg', 'Bob')
    expect(kg.lifts).toEqual([{ name: 'Bench Press', value: '116.7 kg' }])
    expect(kg.stats).toEqual(['3-week streak', '2.5 sessions a week', '12 workouts'])
    expect(kg.prs).toEqual(['Bench Press: heaviest load 100 kg, 4 Dec'])
    const assisted = cardView(
      {
        ...card,
        recentPrs: [
          {
            exerciseId: 'custom-dip',
            exerciseName: 'Assisted Dip',
            metric: 'assistance',
            value: 30,
            achievedAt: '2026-12-04T10:00:00.000Z',
          },
        ],
      },
      'kg',
      'Bob',
    )
    expect(assisted.prs).toEqual(['Assisted Dip: least assistance 30 kg, 4 Dec'])
    const lb = cardView(card, 'lb', 'Bob')
    expect(lb.lifts).toEqual([{ name: 'Bench Press', value: '257.2 lb' }])
    expect(lb.label).toBe(
      "Bob's card. Bench Press estimated 1-rep max 257.2 pounds. 3-week streak, 2.5 sessions a week, 12 workouts. Recent best: Bench Press: heaviest load 220.5 pounds, 4 Dec.",
    )
    const empty = cardView(
      {
        ...card,
        mainLifts: [],
        recentPrs: [],
        weeklyStreak: 0,
        sessionsPerWeek: 0,
        totalWorkouts: 0,
      },
      'kg',
      'Bob',
    )
    expect(empty.lifts).toEqual([])
    expect(empty.stats).toEqual(['No streak yet', '0 sessions a week', '0 workouts'])
  })

  it('your own card is built on the phone, without warm-ups or unfinished sessions', () => {
    const rows: Partial<Record<TrainingTable, TrainingRow[]>> = {
      workouts: [
        {
          id: id(1),
          routineId: null,
          startedAt: '2026-12-04T10:00:00.000Z',
          endedAt: '2026-12-04T11:00:00.000Z',
          name: null,
          note: null,
        },
        {
          id: id(2),
          routineId: null,
          startedAt: '2026-12-05T09:00:00.000Z',
          endedAt: null,
          name: null,
          note: null,
        },
      ],
      sets: [
        setRow(id(11), id(1), 0, 'warmup', 140),
        setRow(id(12), id(1), 1, 'working', 100),
        setRow(id(13), id(2), 0, 'working', 200),
      ],
    }
    const view: RowReader = {
      list: (table) => rows[table] ?? [],
      read: (table, id) => rows[table]?.find((row) => row.id === id),
      readArchived: (table, id) => rows[table]?.find((row) => row.id === id),
    }
    const own = ownCard(view, '2026-12-05T12:00:00.000Z')
    expect(own.totalWorkouts).toBe(1)
    expect(own.mainLifts).toEqual([expect.objectContaining({ exerciseId: BENCH })])
    expect(own.mainLifts[0]?.e1rmKg).toBeCloseTo(100 * (1 + 5 / 30))

    // The server's card (which leaves out unconfirmed agent sets) wins; offline the phone's own
    // build stands in, and says it may include them.
    expect(shownOwnCard(card, view, '2026-12-05T12:00:00.000Z')).toEqual({ card, note: null })
    expect(shownOwnCard(null, view, '2026-12-05T12:00:00.000Z')).toEqual({
      card: own,
      note: LOCAL_CARD_NOTE,
    })
    expect(LOCAL_CARD_NOTE).toContain('may include sets an agent logged')
    // While the server is still being asked, the note must not claim it failed.
    const loading = shownOwnCard(null, view, '2026-12-05T12:00:00.000Z', true)
    expect(loading).toEqual({ card: own, note: LOADING_CARD_NOTE })
    expect(LOADING_CARD_NOTE).toMatch(/^Checking with the server/)
    expect(LOADING_CARD_NOTE).not.toContain('did not send')
    expect(shownOwnCard(card, view, '2026-12-05T12:00:00.000Z', true)).toEqual({ card, note: null })
  })

  it('a shared friend code names the app', () => {
    expect(codeShareText('ABCD-EFGH')).toBe('My mvpGym friend code: ABCD-EFGH')
  })

  it('the share text carries the card and nothing else', () => {
    const text = shareText(card, 'kg', 'Alex')
    expect(text).toBe(
      [
        "Alex's training card",
        'Bench Press: 116.7 kg estimated 1-rep max',
        '3-week streak · 2.5 sessions a week · 12 workouts',
        'Recent best: Bench Press: heaviest load 100 kg, 4 Dec',
      ].join('\n'),
    )
  })

  it('Today shows one line of friend activity per friend with a card', () => {
    const lines = friendActivity(
      [
        { id: 'f1', displayName: 'Bob', since: card.computedAt, card },
        { id: 'f2', displayName: 'Carol', since: card.computedAt, card: null },
      ],
      'kg',
    )
    expect(lines).toEqual([
      {
        id: 'f1',
        name: 'Bob',
        text: '3-week streak · New best: Bench Press, heaviest load 100 kg',
      },
    ])
  })
})

function setRow(id: string, workoutId: string, position: number, kind: string, load: number) {
  return {
    id,
    workoutId,
    position,
    exerciseId: BENCH,
    kind,
    load: { value: load, unit: 'kg' },
    reps: 5,
    rir: null,
    completedAt: '2026-12-04T10:30:00.000Z',
  } as TrainingRow
}
