import { mkdtempSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './app.ts'
import { type Actor, can, createAuth, TOKEN_SCOPES } from './auth.ts'
import { openDatabase } from './db.ts'
import { buildCardNow, createFriends, FRIEND_CODE_TTL_MS, refreshFriendCard } from './friends.ts'
import { tokenHash } from './secrets.ts'

const uid = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
const password = 'synthetic password for tests'
const DAY = 24 * 60 * 60 * 1000

let dir: string
let db: DatabaseSync
let server: Server
let base: string
let alice: string
let bob: string
let carol: string
let aliceId: string
let bobId: string
let carolId: string
let next = 100
const newId = () => uid(next++)

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gym-friends-'))
  db = openDatabase(join(dir, 'app.db'))
  server = createApp({ db, version: 'test' })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = createAuth(db)
  aliceId = (await auth.provision({ login: 'alice', displayName: 'Alice', password })).userId
  bobId = (await auth.provision({ login: 'bob', displayName: 'Bob', password })).userId
  carolId = (await auth.provision({ login: 'carol', displayName: 'Carol', password })).userId
  alice = auth.issueSession(aliceId, 'Phone').token
  bob = auth.issueSession(bobId, 'Phone').token
  carol = auth.issueSession(carolId, 'Phone').token
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  db.exec(`
    DELETE FROM friendships; DELETE FROM friend_cards; DELETE FROM friend_codes;
    DELETE FROM mutation_effects; DELETE FROM mutations; DELETE FROM sets; DELETE FROM workouts;
    DELETE FROM changes WHERE table_name IN ('workouts', 'sets');
    UPDATE users SET disabled_at = NULL;
  `)
})

async function call(method: string, path: string, token?: string | null, body?: unknown) {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

async function befriend(a: string, b: string): Promise<string> {
  const made = await call('POST', '/v1/friends/codes', a)
  expect(made.status).toBe(201)
  const accepted = await call('POST', '/v1/friends/accept', b, { code: made.body.code })
  expect(accepted.status).toBe(200)
  return accepted.body.id as string
}

const mutate = (token: string, name: string, args: object) =>
  call('POST', `/v1/mutations/${name}`, token, { id: newId(), args })

const iso = (ms: number) => new Date(ms).toISOString()

async function workout(
  token: string,
  sets: { load: number; kind?: string; exerciseId?: string }[],
  startMs = Date.now() - DAY,
  finish = true,
) {
  const id = newId()
  expect(
    (
      await mutate(token, 'startWorkout', {
        id,
        routineId: null,
        startedAt: iso(startMs),
        endedAt: null,
        name: 'Private name',
        note: 'Private note',
      })
    ).status,
  ).toBe(200)
  const setIds: string[] = []
  for (const [position, set] of sets.entries()) {
    const setId = newId()
    setIds.push(setId)
    const res = await mutate(token, 'logSet', {
      id: setId,
      workoutId: id,
      position,
      exerciseId: set.exerciseId ?? BENCH,
      kind: set.kind ?? 'working',
      load: { value: set.load, unit: 'kg' },
      reps: 5,
      rir: null,
      completedAt: iso(startMs + 60_000 * (position + 1)),
    })
    expect(res.status).toBe(200)
  }
  if (finish)
    expect(
      (await mutate(token, 'updateWorkout', { id, patch: { endedAt: iso(startMs + 3_600_000) } }))
        .status,
    ).toBe(200)
  return { id, setIds }
}

async function cardsOf(token: string) {
  const res = await call('GET', '/v1/friends/cards', token)
  expect(res.status).toBe(200)
  return res.body.friends as {
    id: string
    displayName: string
    since: string
    card: { mainLifts: { exerciseId: string; e1rmKg: number }[]; totalWorkouts: number } | null
  }[]
}

const bodyOfSet = (id: string) => {
  const row = db.prepare('SELECT body, deleted_at FROM sets WHERE id = ?').get(id)
  return row && { ...JSON.parse(String(row.body)), deletedAt: row.deleted_at }
}

const benchOf = (card: { mainLifts: { exerciseId: string; e1rmKg: number }[] } | null) =>
  card?.mainLifts.find((lift) => lift.exerciseId === BENCH)?.e1rmKg ?? null

async function mintToken(owner: string, scopes: readonly string[]) {
  const res = await call('POST', '/v1/tokens', owner, { name: 'coach', scopes })
  expect(res.status).toBe(201)
  return res.body.token as string
}

describe('F13 friends', () => {
  it('a code is crypto random, short, shown once and stored only as its hash', async () => {
    const codes = new Set<string>()
    for (let i = 0; i < 20; i++) {
      const res = await call('POST', '/v1/friends/codes', alice)
      expect(res.status).toBe(201)
      expect(res.body.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/)
      const ttl = Date.parse(res.body.expiresAt) - Date.now()
      expect(ttl).toBeGreaterThan(FRIEND_CODE_TTL_MS - 60_000)
      expect(ttl).toBeLessThanOrEqual(FRIEND_CODE_TTL_MS)
      codes.add(res.body.code)
    }
    expect(codes.size).toBe(20)
    const last = [...codes].at(-1) as string
    const stored = JSON.stringify(db.prepare('SELECT * FROM friend_codes').all())
    expect(stored).not.toContain(last)
    expect(stored).toContain(tokenHash(last.replace('-', '')))
    // Making a new code retires the older unused ones: one live code per person.
    expect(
      db
        .prepare('SELECT count(*) AS n FROM friend_codes WHERE user_id = ? AND used_at IS NULL')
        .get(aliceId)?.n,
    ).toBe(1)
  })

  it('a pending friendship grants no card access and cannot be ended as a friend', async () => {
    const [a, b] = aliceId < bobId ? [aliceId, bobId] : [bobId, aliceId]
    const id = newId()
    db.prepare(
      "INSERT INTO friendships (id, user_a, user_b, status, created_at) VALUES (?, ?, ?, 'pending', ?)",
    ).run(id, a, b, iso(Date.now()))
    expect(await cardsOf(alice)).toEqual([])
    expect(await cardsOf(bob)).toEqual([])
    refreshFriendCard(db, aliceId, Date.now())
    expect(db.prepare('SELECT 1 FROM friend_cards WHERE user_id = ?').get(aliceId)).toBeUndefined()
    expect((await call('DELETE', `/v1/friends/${id}`, alice)).status).toBe(404)
  })

  it('code expires', async () => {
    let time = Date.parse('2026-12-01T12:00:00.000Z')
    const friends = createFriends(db, () => time)
    const actor: Actor = { kind: 'session', userId: aliceId, sessionHash: 'x' }
    const other: Actor = { kind: 'session', userId: bobId, sessionHash: 'y' }
    const { code, expiresAt } = friends.createCode(actor)
    expect(Date.parse(expiresAt)).toBe(time + FRIEND_CODE_TTL_MS)
    time += FRIEND_CODE_TTL_MS
    expect(() => friends.accept(other, code)).toThrow(
      expect.objectContaining({ status: 404, code: 'invalid_code' }),
    )
    expect(await friends.cards(other)).toEqual([])
  })

  it('code single use', async () => {
    const made = await call('POST', '/v1/friends/codes', alice)
    expect((await call('POST', '/v1/friends/accept', bob, { code: made.body.code })).status).toBe(
      200,
    )
    const again = await call('POST', '/v1/friends/accept', carol, { code: made.body.code })
    expect(again).toEqual({ status: 404, body: { error: 'invalid_code' } })
    expect((await cardsOf(carol)).length).toBe(0)
    expect((await cardsOf(alice)).map((f) => f.displayName)).toEqual(['Bob'])
  })

  it('accepts a code typed in lower case, with spaces and look-alike letters', async () => {
    const made = await call('POST', '/v1/friends/codes', alice)
    const typed = ` ${String(made.body.code).toLowerCase().replace('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l')} `
    const res = await call('POST', '/v1/friends/accept', bob, { code: typed })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ displayName: 'Alice' })
  })

  it('your own code cannot be accepted and is not used up', async () => {
    const made = await call('POST', '/v1/friends/codes', alice)
    const own = await call('POST', '/v1/friends/accept', alice, { code: made.body.code })
    expect(own).toEqual({ status: 409, body: { error: 'own_code' } })
    expect((await call('POST', '/v1/friends/accept', bob, { code: made.body.code })).status).toBe(
      200,
    )
  })

  it('wrong codes are rate limited per account, so codes cannot be guessed', async () => {
    let time = Date.parse('2026-12-01T12:00:00.000Z')
    const friends = createFriends(db, () => time)
    const guesser: Actor = { kind: 'session', userId: carolId, sessionHash: 'c' }
    const real = friends.createCode({ kind: 'session', userId: aliceId, sessionHash: 'a' })
    for (let i = 0; i < 5; i++)
      expect(() => friends.accept(guesser, 'AAAAA-AAAAA')).toThrow(
        expect.objectContaining({ code: 'invalid_code' }),
      )
    // Even the right code is refused while the account is locked out.
    expect(() => friends.accept(guesser, real.code)).toThrow(
      expect.objectContaining({ status: 429, code: 'too_many_attempts' }),
    )
    // Another account is not affected.
    const bobActor: Actor = { kind: 'session', userId: bobId, sessionHash: 'b' }
    expect(() => friends.accept(bobActor, 'AAAAA-AAAAA')).toThrow(
      expect.objectContaining({ code: 'invalid_code' }),
    )
    time += FRIEND_CODE_TTL_MS
    const fresh = friends.createCode({ kind: 'session', userId: aliceId, sessionHash: 'a' })
    expect(friends.accept(guesser, fresh.code)).toMatchObject({ displayName: 'Alice' })
  })

  it('card recomputed after logSet and finish', async () => {
    await befriend(alice, bob)
    const before = (await cardsOf(bob))[0]?.card
    expect(before).toMatchObject({ totalWorkouts: 0, mainLifts: [] })
    const open = await workout(alice, [{ load: 100 }], Date.now() - DAY, false)
    // An unfinished session does not reach the card.
    expect((await cardsOf(bob))[0]?.card).toMatchObject({ totalWorkouts: 0 })
    await mutate(alice, 'updateWorkout', {
      id: open.id,
      patch: { endedAt: iso(Date.now() - DAY + 3_600_000) },
    })
    const afterFinish = (await cardsOf(bob))[0]?.card ?? null
    expect(afterFinish).toMatchObject({ totalWorkouts: 1 })
    expect(benchOf(afterFinish)).toBeCloseTo(100 * (1 + 5 / 30))
    // A later logSet into a finished session is picked up as well.
    await mutate(alice, 'logSet', {
      id: newId(),
      workoutId: open.id,
      position: 1,
      exerciseId: BENCH,
      kind: 'working',
      load: { value: 105, unit: 'kg' },
      reps: 5,
      rir: null,
      completedAt: iso(Date.now() - DAY + 120_000),
    })
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(105 * (1 + 5 / 30))
    const stored = db.prepare('SELECT card FROM friend_cards WHERE user_id = ?').get(aliceId)
    expect(String(stored?.card)).not.toMatch(/Private|note/)
  })

  it('a card rebuild that throws still commits the push and leaves the card for later', async () => {
    await befriend(alice, bob)
    db.exec(`
      CREATE TEMP TRIGGER card_insert_fails BEFORE INSERT ON friend_cards
      BEGIN SELECT RAISE(ABORT, 'synthetic card failure'); END;
      CREATE TEMP TRIGGER card_update_fails BEFORE UPDATE ON friend_cards
      BEGIN SELECT RAISE(ABORT, 'synthetic card failure'); END;
    `)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { id, setIds } = await workout(alice, [{ load: 100 }])
      expect(db.prepare('SELECT 1 FROM workouts WHERE id = ?').get(id)).toBeDefined()
      expect(db.prepare('SELECT 1 FROM sets WHERE id = ?').get(String(setIds[0]))).toBeDefined()
      expect(logged).toHaveBeenCalled()
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(/Private/)
    } finally {
      logged.mockRestore()
      db.exec('DROP TRIGGER card_insert_fails; DROP TRIGGER card_update_fails;')
    }
  })

  it('a write during a build leaves the card stale, and an ended friendship hides it', async () => {
    await befriend(alice, bob)
    await workout(alice, [{ load: 100 }])
    const bobActor: Actor = { kind: 'session', userId: bobId, sessionHash: 'y' }
    let during = async () => {}
    const friends = createFriends(db, Date.now, async (userId, nowMs) => {
      const built = buildCardNow(db, userId, nowMs)
      await during()
      return built
    })
    during = async () => {
      await workout(alice, [{ load: 110 }], Date.now() - 2 * DAY)
    }
    const total = async () => (await friends.cards(bobActor)).map(({ card }) => card?.totalWorkouts)
    expect(await total()).toEqual([1])
    during = async () => {}
    expect(await total()).toEqual([2])

    await workout(alice, [{ load: 120 }], Date.now() - 3 * DAY)
    during = async () => {
      db.exec('DELETE FROM friendships')
    }
    expect(await friends.cards(bobActor)).toEqual([])
  })

  it('a card that cannot be built shows the last one, and is not tried on every read', async () => {
    await befriend(alice, bob)
    await workout(alice, [{ load: 100 }])
    expect((await cardsOf(bob))[0]?.card?.totalWorkouts).toBe(1)
    await workout(alice, [{ load: 110 }], Date.now() - 2 * DAY)
    let builds = 0
    let time = Date.now()
    const friends = createFriends(
      db,
      () => time,
      async () => {
        builds++
        throw new Error('synthetic')
      },
    )
    const bobActor: Actor = { kind: 'session', userId: bobId, sessionHash: 'y' }
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (let n = 0; n < 3; n++)
        expect((await friends.cards(bobActor))[0]?.card?.totalWorkouts).toBe(1)
      expect(builds).toBe(1)
      time += 61 * 60_000
      await friends.cards(bobActor)
      expect(builds).toBe(2)
    } finally {
      logged.mockRestore()
    }
  })

  it('a write during a failed build is not forgotten', async () => {
    await befriend(alice, bob)
    await workout(alice, [{ load: 100 }])
    const bobActor: Actor = { kind: 'session', userId: bobId, sessionHash: 'y' }
    const failing = createFriends(db, Date.now, async () => {
      await workout(alice, [{ load: 110 }], Date.now() - 2 * DAY)
      throw new Error('synthetic')
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await failing.cards(bobActor)
    } finally {
      logged.mockRestore()
    }
    expect((await cardsOf(bob))[0]?.card?.totalWorkouts).toBe(2)
  })

  it('card excludes warm-ups and unconfirmed implausible sets', async () => {
    await befriend(alice, bob)
    for (const days of [9, 8]) await workout(alice, [{ load: 100 }], Date.now() - days * DAY)
    // A warm-up heavier than any working set does not count.
    await workout(alice, [{ load: 140, kind: 'warmup' }, { load: 100 }], Date.now() - 7 * DAY)
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(100 * (1 + 5 / 30))
    // An agent's implausible set was never confirmed by Alice: off the card.
    const agent = await mintToken(alice, ['training:read', 'workouts:write'])
    await workout(agent, [{ load: 1000 }], Date.now() - 6 * DAY)
    const card = (await cardsOf(bob))[0]?.card ?? null
    expect(benchOf(card)).toBeCloseTo(100 * (1 + 5 / 30))
    expect(card?.totalWorkouts).toBe(4)
    // Alice's own jump, logged in the app after its plausibility question, counts.
    await workout(alice, [{ load: 130 }], Date.now() - 5 * DAY)
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(130 * (1 + 5 / 30))
  })

  it("a friend's card never carries a custom exercise's name or id", async () => {
    await befriend(alice, bob)
    const customId = newId()
    const created = await mutate(alice, 'createExercise', {
      id: customId,
      name: 'post-op left knee rehab press',
      equipment: 'machine',
      primary: ['quads'],
      secondary: [],
      mechanic: 'compound',
      loadKind: 'external',
      perSide: false,
      instructions: [],
      images: [],
    })
    expect(created.status).toBe(200)
    await workout(alice, [{ load: 100 }, { load: 40, exerciseId: customId }], Date.now() - 3 * DAY)
    await workout(alice, [{ load: 105 }, { load: 50, exerciseId: customId }], Date.now() - 2 * DAY)
    const res = await call('GET', '/v1/friends/cards', bob)
    const text = JSON.stringify(res.body)
    expect(text).toContain(BENCH)
    expect(text).not.toContain('rehab')
    expect(text).not.toContain(customId)
  })

  it('undoing an agent change rebuilds the card', async () => {
    await befriend(alice, bob)
    await workout(alice, [{ load: 100 }], Date.now() - 3 * DAY)
    const agent = await mintToken(alice, ['training:read', 'workouts:write'])
    const extra = await workout(agent, [{ load: 105 }], Date.now() - 2 * DAY)
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(105 * (1 + 5 / 30))
    const logged = db
      .prepare(
        "SELECT id FROM mutations WHERE user_id = ? AND name = 'logSet' AND args LIKE ? AND actor_kind = 'token'",
      )
      .get(aliceId, `%${extra.setIds[0]}%`)
    const undo = await call('POST', `/v1/agent-mutations/${String(logged?.id)}/revert`, alice)
    expect(undo.status).toBe(200)
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(100 * (1 + 5 / 30))
  })

  it('your own card leaves out unconfirmed agent sets, as your friends see it', async () => {
    const ownOf = async (token: string) => {
      const res = await call('GET', '/v1/friends/cards', token)
      expect(res.status).toBe(200)
      return res.body.own as { computedAt: string; mainLifts: unknown[]; totalWorkouts: number }
    }
    // Built even with no friend yet, and not stored for anyone.
    await workout(alice, [{ load: 100 }], Date.now() - 3 * DAY)
    const alone = await ownOf(alice)
    expect(benchOf(alone as never)).toBeCloseTo(100 * (1 + 5 / 30))
    expect(db.prepare('SELECT count(*) AS n FROM friend_cards').get()?.n).toBe(0)

    await befriend(alice, bob)
    const agent = await mintToken(alice, ['training:read', 'workouts:write'])
    const { setIds } = await workout(agent, [{ load: 1000 }], Date.now() - 2 * DAY)
    const mine = await ownOf(alice)
    const seen = (await cardsOf(bob))[0]?.card ?? null
    expect(benchOf(mine as never)).toBeCloseTo(100 * (1 + 5 / 30))
    expect({ ...mine, computedAt: null }).toEqual({ ...seen, computedAt: null })
    // The owner's own edit confirms the agent's set, on both cards.
    const setId = String(setIds[0])
    expect((await mutate(alice, 'updateSet', { id: setId, patch: { reps: 5 } })).status).toBe(200)
    expect(benchOf((await ownOf(alice)) as never)).toBeCloseTo(1000 * (1 + 5 / 30))
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(1000 * (1 + 5 / 30))
  })

  it('undoing an agent edit keeps the restored set attributed to the agent', async () => {
    await befriend(alice, bob)
    for (const days of [9, 8, 7]) await workout(alice, [{ load: 100 }], Date.now() - days * DAY)
    const agent = await mintToken(alice, ['training:read', 'workouts:write'])
    const { setIds } = await workout(agent, [{ load: 1000 }], Date.now() - 6 * DAY)
    const setId = String(setIds[0])
    const baseline = 100 * (1 + 5 / 30)
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(baseline)
    expect((await mutate(agent, 'updateSet', { id: setId, patch: { reps: 6 } })).status).toBe(200)
    const edit = db
      .prepare("SELECT id FROM mutations WHERE user_id = ? AND name = 'updateSet' AND args LIKE ?")
      .get(aliceId, `%${setId}%`)
    const undo = await call('POST', `/v1/agent-mutations/${String(edit?.id)}/revert`, alice)
    expect(undo.status).toBe(200)
    // The restored row is the agent's own logSet again: still unconfirmed, still off the card.
    expect(bodyOfSet(setId)).toMatchObject({ reps: 5, deletedAt: null })
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(baseline)
    // Only Alice's own edit confirms it.
    expect((await mutate(alice, 'updateSet', { id: setId, patch: { reps: 5 } })).status).toBe(200)
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(1000 * (1 + 5 / 30))
  })

  it('undoing an owner-confirmed set edited by an agent restores the owner attribution', async () => {
    await befriend(alice, bob)
    for (const days of [9, 8, 7]) await workout(alice, [{ load: 100 }], Date.now() - days * DAY)
    const { setIds } = await workout(alice, [{ load: 1000 }], Date.now() - 6 * DAY)
    const setId = String(setIds[0])
    const confirmed = 1000 * (1 + 5 / 30)
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(confirmed)
    const agent = await mintToken(alice, ['training:read', 'workouts:write'])
    expect((await mutate(agent, 'updateSet', { id: setId, patch: { reps: 6 } })).status).toBe(200)
    // The agent's edit is unconfirmed (and implausible), so the card falls back.
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(100 * (1 + 5 / 30))
    const edit = db
      .prepare("SELECT id FROM mutations WHERE user_id = ? AND name = 'updateSet' AND args LIKE ?")
      .get(aliceId, `%${setId}%`)
    expect(
      (await call('POST', `/v1/agent-mutations/${String(edit?.id)}/revert`, alice)).status,
    ).toBe(200)
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeCloseTo(confirmed)
  })

  it('undoing an agent create still archives the set', async () => {
    await befriend(alice, bob)
    const agent = await mintToken(alice, ['training:read', 'workouts:write'])
    const { setIds } = await workout(agent, [{ load: 100 }], Date.now() - 2 * DAY)
    const setId = String(setIds[0])
    const created = db
      .prepare("SELECT id FROM mutations WHERE user_id = ? AND name = 'logSet' AND args LIKE ?")
      .get(aliceId, `%${setId}%`)
    expect(
      (await call('POST', `/v1/agent-mutations/${String(created?.id)}/revert`, alice)).status,
    ).toBe(200)
    expect(bodyOfSet(setId)?.deletedAt).not.toBeNull()
    expect(benchOf((await cardsOf(bob))[0]?.card ?? null)).toBeNull()
  })

  it('a rebuild failure that rolls back the transaction fails the undo and records no audit', async () => {
    await befriend(alice, bob)
    const agent = await mintToken(alice, ['training:read', 'workouts:write'])
    const extra = await workout(agent, [{ load: 105 }], Date.now() - 2 * DAY)
    const logged = db
      .prepare(
        "SELECT id FROM mutations WHERE user_id = ? AND name = 'logSet' AND args LIKE ? AND actor_kind = 'token'",
      )
      .get(aliceId, `%${extra.setIds[0]}%`)
    // RAISE(ROLLBACK) ends the whole transaction, as a full disk or an I/O error would.
    db.exec(`
      CREATE TEMP TRIGGER card_insert_rolls_back BEFORE INSERT ON friend_cards
      BEGIN SELECT RAISE(ROLLBACK, 'synthetic rollback'); END;
      CREATE TEMP TRIGGER card_update_rolls_back BEFORE UPDATE ON friend_cards
      BEGIN SELECT RAISE(ROLLBACK, 'synthetic rollback'); END;
    `)
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const undo = await call('POST', `/v1/agent-mutations/${String(logged?.id)}/revert`, alice)
      expect(undo.status).toBe(500)
    } finally {
      quiet.mockRestore()
      db.exec('DROP TRIGGER card_insert_rolls_back; DROP TRIGGER card_update_rolls_back;')
    }
    const reverted = db
      .prepare('SELECT reverted_at FROM mutations WHERE user_id = ? AND id = ?')
      .get(aliceId, String(logged?.id))
    expect(reverted?.reverted_at).toBeNull()
    expect(
      db
        .prepare(
          "SELECT 1 FROM audit_events WHERE user_id = ? AND kind = 'mutation.reverted' AND detail LIKE ?",
        )
        .get(aliceId, `%${String(logged?.id)}%`),
    ).toBeUndefined()
  })

  it('friend can read card, cannot pull or read workouts or sets', async () => {
    await befriend(alice, bob)
    await workout(alice, [{ load: 100 }])
    // The can() table: a friendship opens the card and nothing else, and only to a session.
    const bobSession: Actor = { kind: 'session', userId: bobId, sessionHash: 'b' }
    const bobToken: Actor = { kind: 'token', userId: bobId, tokenId: 't', scopes: TOKEN_SCOPES }
    expect(can(bobSession, 'friend_card:read', aliceId, { friend: true })).toBe(true)
    expect(can(bobSession, 'friend_card:read', aliceId, { friend: false })).toBe(false)
    expect(can(bobSession, 'friend_card:read', aliceId)).toBe(false)
    expect(can(bobToken, 'friend_card:read', aliceId, { friend: true })).toBe(false)
    for (const action of [...TOKEN_SCOPES, 'friends:manage', 'agents:review', 'audit:read'])
      expect(can(bobSession, action, aliceId, { friend: true })).toBe(false)
    // Over HTTP: Bob's pull holds only his own rows; no route names Alice's rows.
    const pulled = await call('GET', '/v1/sync/pull', bob)
    expect(pulled.status).toBe(200)
    const tables = new Set(pulled.body.changes.map((c: { table: string }) => c.table))
    expect(tables.has('workouts') || tables.has('sets')).toBe(false)
    expect(JSON.stringify(pulled.body)).not.toContain('Private')
    const cards = await call('GET', '/v1/friends/cards', bob)
    expect(JSON.stringify(cards.body)).not.toMatch(/Private|workoutId|"sets"|"load"/)
    expect(Object.keys(cards.body.friends[0]).sort()).toEqual(
      ['card', 'displayName', 'id', 'since'].sort(),
    )
  })

  it('ending friendship removes card access both ways', async () => {
    const id = await befriend(alice, bob)
    await workout(alice, [{ load: 100 }])
    await workout(bob, [{ load: 90 }])
    expect((await cardsOf(alice)).length).toBe(1)
    expect((await cardsOf(bob)).length).toBe(1)
    // A stranger cannot end it.
    expect((await call('DELETE', `/v1/friends/${id}`, carol)).status).toBe(404)
    expect((await call('DELETE', `/v1/friends/${id}`, bob)).status).toBe(204)
    expect(await cardsOf(alice)).toEqual([])
    expect(await cardsOf(bob)).toEqual([])
    expect((await call('DELETE', `/v1/friends/${id}`, alice)).status).toBe(404)
    // Nobody left to see them: the stored cards are gone too.
    expect(db.prepare('SELECT count(*) AS n FROM friend_cards').get()?.n).toBe(0)
  })

  it('a disabled account leaves its friends’ cards and its codes stop working', async () => {
    await befriend(alice, bob)
    await workout(alice, [{ load: 100 }])
    const code = (await call('POST', '/v1/friends/codes', alice)).body.code as string
    expect((await cardsOf(bob)).map((f) => f.displayName)).toEqual(['Alice'])
    db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(iso(Date.now()), aliceId)
    expect(await cardsOf(bob)).toEqual([])
    const accepted = await call('POST', '/v1/friends/accept', carol, { code })
    expect(accepted).toMatchObject({ status: 404, body: { error: 'invalid_code' } })
    expect(
      db
        .prepare('SELECT count(*) AS n FROM friendships WHERE user_a = ? OR user_b = ?')
        .get(carolId, carolId)?.n,
    ).toBe(0)
  })

  it('a stranger sees no cards and cannot end or join anyone else’s friendship', async () => {
    const id = await befriend(alice, bob)
    expect(await cardsOf(carol)).toEqual([])
    expect((await call('DELETE', `/v1/friends/${id}`, carol)).status).toBe(404)
    expect((await cardsOf(alice)).map((f) => f.id)).toEqual([id])
  })

  it('agent tokens get no friends access at all, whatever they hold', async () => {
    const id = await befriend(alice, bob)
    const agent = await mintToken(alice, TOKEN_SCOPES)
    for (const [method, path, body] of [
      ['POST', '/v1/friends/codes', undefined],
      ['POST', '/v1/friends/accept', { code: 'AAAAA-AAAAA' }],
      ['DELETE', `/v1/friends/${id}`, undefined],
      ['GET', '/v1/friends/cards', undefined],
    ] as const) {
      const res = await call(method, path, agent, body)
      expect([path, res.status, res.body.error]).toEqual([path, 403, 'forbidden'])
    }
    expect((await cardsOf(alice)).length).toBe(1)
  })

  it('every friends route requires authentication', async () => {
    for (const [method, path] of [
      ['POST', '/v1/friends/codes'],
      ['POST', '/v1/friends/accept'],
      ['DELETE', `/v1/friends/${uid(1)}`],
      ['GET', '/v1/friends/cards'],
    ]) {
      for (const token of [null, 'x'.repeat(43), `gnt_${'x'.repeat(43)}`]) {
        const body = path === '/v1/friends/accept' ? { code: 'AAAAA-AAAAA' } : undefined
        const res = await call(method as string, path as string, token, body)
        expect([path, res.status]).toEqual([path, 401])
      }
    }
  })

  it('friendships are audited for both people', async () => {
    const id = await befriend(alice, bob)
    await call('DELETE', `/v1/friends/${id}`, alice)
    const kinds = (userId: string) =>
      db
        .prepare(
          "SELECT kind FROM audit_events WHERE user_id = ? AND kind LIKE 'friend.%' ORDER BY seq",
        )
        .all(userId)
        .map((row) => row.kind)
    expect(kinds(aliceId).slice(-2)).toEqual(['friend.added', 'friend.removed'])
    expect(kinds(bobId).slice(-2)).toEqual(['friend.added', 'friend.removed'])
  })
})
