// How long an ordinary account waits while another keeps the server busy. Starts the real server
// on a throwaway database, fills one account close to its storage limit, then has it ask for
// expensive work without pause while a second account pushes and pulls once a second.
//   node scripts/bench-busy-account.ts [seconds per trial, default 300] [trials, default 3]
// Never point it at a real server: it makes its own.
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { cpus, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { createAuth } from '../server/src/auth.ts'
import { openDatabase } from '../server/src/db.ts'
import { createFriends } from '../server/src/friends.ts'
import { storageUsed } from '../server/src/storage-budget.ts'
import { pushMutations } from '../server/src/sync.ts'

const seconds = Number(process.argv[2] ?? 300)
const trials = Number(process.argv[3] ?? 3)
const HEAP_MB = 1024
// So full that deleting the huge workout is done, refused for its size and rolled back: the most
// work one request can ask for, and it can be asked again.
const FILL_BYTES = 99 * 1024 * 1024
const BUSY_LOOPS = 12
const HUGE_SETS = 4_900
const SUPPLEMENTS = 4_900
const PROPOSALS = 100
const T = '2026-11-30T12:00:00Z'
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'

let next = 1
const id = () => `019adc44-0000-7000-8000-${String(next++).padStart(12, '0')}`
const op = (name: string, args: object) => ({ id: id(), name, args })
const workout = (rowId: string) =>
  op('startWorkout', {
    id: rowId,
    routineId: null,
    startedAt: T,
    endedAt: '2026-11-30T13:00:00Z',
    name: 'Day',
    note: null,
    rpe: null,
  })
const set = (workoutId: string, position: number) =>
  op('logSet', {
    id: id(),
    workoutId,
    position,
    exerciseId: BENCH,
    kind: 'working',
    load: { value: 60 + (position % 9) * 5, unit: 'kg' },
    reps: 5,
    rir: null,
    completedAt: T,
  })
const supplement = () => {
  const supplementId = id()
  return op('createSupplement', { id: supplementId, name: `Supplement ${supplementId}` })
}
const propose = (proposalId: string, exerciseId: string) =>
  op('proposeChange', {
    id: proposalId,
    title: 't',
    why: 'w',
    citation: 'c',
    changes: Array.from({ length: 20 }, (_, n) => ({
      name: 'updateExercise',
      args: { id: exerciseId, patch: { name: `Name ${n}` } },
    })),
    supersedes: null,
  })
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function seed(file: string) {
  const db = openDatabase(file)
  const auth = createAuth(db)
  const account = async (login: string) => {
    const { userId } = await auth.provision({
      login,
      displayName: login,
      password: 'long enough synthetic password',
    })
    const { token } = auth.issueSession(userId, 'bench')
    return { token, actor: auth.authenticate(token) }
  }
  const busy = await account('busy')
  const ordinary = await account('ordinary')
  const friends = createFriends(db)
  friends.accept(ordinary.actor, friends.createCode(busy.actor).code)
  const workouts: string[] = []
  // One workout with about as many sets as one push may change: deleting it changes them all.
  const huge = id()
  pushMutations(db, busy.actor, [workout(huge)])
  for (let position = 0; position < HUGE_SETS; position += 100)
    pushMutations(
      db,
      busy.actor,
      Array.from({ length: 100 }, (_, n) => set(huge, position + n)),
    )
  // Every new supplement is compared with all of these.
  for (let n = 0; n < SUPPLEMENTS; n += 100)
    pushMutations(
      db,
      busy.actor,
      Array.from({ length: 100 }, () => supplement()),
    )
  // Approving one of these rewrites a 240 KB row 20 times.
  const large = id()
  const proposals = Array.from({ length: PROPOSALS }, id)
  pushMutations(db, busy.actor, [
    op('createExercise', {
      id: large,
      name: 'Large',
      primary: [],
      secondary: [],
      equipment: 'barbell',
      mechanic: null,
      loadKind: 'external',
      perSide: false,
      instructions: Array.from({ length: 60_000 }, () => 'a'),
      images: [],
    }),
    ...proposals.slice(1).map((proposal) => propose(proposal, large)),
  ])
  pushMutations(db, busy.actor, [propose(proposals[0] as string, large)])
  while (storageUsed(db, busy.actor.userId) < FILL_BYTES) {
    const batch = []
    for (let n = 0; n < 40; n++) {
      const rowId = id()
      workouts.push(rowId)
      batch.push(workout(rowId))
      for (let position = 0; position < 24; position++) batch.push(set(rowId, position))
    }
    for (let i = 0; i < batch.length && storageUsed(db, busy.actor.userId) < FILL_BYTES; i += 100)
      pushMutations(db, busy.actor, batch.slice(i, i + 100))
  }
  const used = storageUsed(db, busy.actor.userId)
  db.close()
  return { busy: busy.token, ordinary: ordinary.token, workouts, huge, proposals, used }
}

async function start(file: string): Promise<{ child: ChildProcess; base: string }> {
  const child = spawn(
    process.execPath,
    [`--max-old-space-size=${HEAP_MB}`, new URL('../server/src/main.ts', import.meta.url).pathname],
    {
      env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', DATABASE_PATH: file },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  const base = await new Promise<string>((resolve, reject) => {
    child.once('exit', () => reject(new Error('the server stopped')))
    child.stdout?.on('data', (chunk: Buffer) => {
      const port = /listening on .*:(\d+)/.exec(String(chunk))?.[1]
      if (port !== undefined) resolve(`http://127.0.0.1:${port}`)
    })
  })
  return { child, base }
}

async function call(base: string, token: string, visitor: string, path: string, body?: object) {
  try {
    const res = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'x-forwarded-for': visitor,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  } catch {
    return { status: 0, body: {} }
  }
}

/** One push and one pull a second, each timed from when it was due, so waiting in line counts. */
async function ordinaryTrial(base: string, token: string, cycles: number) {
  const begun = performance.now()
  let cursor = 0
  let failures = 0
  let throttles = 0
  const ms = await Promise.all(
    Array.from({ length: cycles }, async (_, n) => {
      const due = begun + n * 1000
      await sleep(Math.max(0, due - performance.now()))
      const pushed = await call(base, token, '198.51.100.4', '/v1/sync/push', {
        mutations: [workout(id())],
      })
      const pulled = await call(
        base,
        token,
        '198.51.100.4',
        `/v1/sync/pull?cursor=${cursor}&limit=100`,
      )
      for (const { status } of [pushed, pulled]) {
        if (status === 429) throttles++
        else if (status !== 200) failures++
      }
      if (typeof pulled.body.cursor === 'number') cursor = Math.max(cursor, pulled.body.cursor)
      return performance.now() - due
    }),
  )
  const sorted = [...ms].sort((a, b) => a - b)
  const at = (share: number) =>
    Math.round(sorted[Math.ceil(share * sorted.length) - 1] ?? Number.NaN)
  return {
    cycles,
    medianMs: at(0.5),
    p95Ms: at(0.95),
    p99Ms: at(0.99),
    maxMs: at(1),
    failures,
    throttles,
  }
}

/** Expensive work a real client could ask for, as fast as the server answers it. */
function keepBusy(
  base: string,
  token: string,
  { workouts, huge, proposals }: { workouts: string[]; huge: string; proposals: string[] },
) {
  const answers: Record<string, number> = {}
  let slowest = 0
  let stopped = false
  const jobs = [
    () => call(base, token, '203.0.113.7', '/v1/friends/cards'),
    () => call(base, token, '203.0.113.7', '/v1/sync/pull?cursor=0&limit=100'),
    () => {
      const rowId = workouts[Math.floor(Math.random() * workouts.length)] as string
      return call(base, token, '203.0.113.7', '/v1/sync/push', {
        mutations: Array.from({ length: 100 }, (_, n) => set(rowId, 1000 + n)),
      })
    },
    () =>
      call(base, token, '203.0.113.7', '/v1/sync/push', {
        mutations: [op('deleteWorkout', { id: huge })],
      }),
    () => call(base, token, '203.0.113.7', '/v1/agent-mutations?limit=100'),
    () =>
      call(base, token, '203.0.113.7', '/v1/sync/push', {
        mutations: Array.from({ length: 100 }, () => supplement()),
      }),
    () =>
      call(base, token, '203.0.113.7', '/v1/sync/push', {
        mutations: proposals.map((proposal) =>
          op('decideProposal', { id: proposal, decision: 'approve' }),
        ),
      }),
  ]
  const loops = Array.from({ length: BUSY_LOOPS }, async (_, loop) => {
    for (let n = loop; !stopped; n++) {
      const began = performance.now()
      const { status } = await (jobs[n % jobs.length] as (typeof jobs)[number])()
      slowest = Math.max(slowest, Math.round(performance.now() - began))
      answers[status] = (answers[status] ?? 0) + 1
      if (status !== 200) await sleep(20)
    }
  })
  return async () => {
    stopped = true
    await Promise.all(loops)
    return { answers, slowest }
  }
}

const dir = mkdtempSync(join(tmpdir(), 'gym-bench-'))
try {
  const file = join(dir, 'bench.db')
  const { busy, ordinary, workouts, huge, proposals, used } = await seed(file)
  console.log(
    JSON.stringify({
      node: process.version,
      cpu: cpus()[0]?.model,
      cores: cpus().length,
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      serverHeapMb: HEAP_MB,
      busyAccountMb: Math.round(used / 1024 / 1024),
      busyLoops: BUSY_LOOPS,
    }),
  )
  const { child, base } = await start(file)
  try {
    console.log('idle ', JSON.stringify(await ordinaryTrial(base, ordinary, Math.min(20, seconds))))
    for (let trial = 1; trial <= trials; trial++) {
      const stop = keepBusy(base, busy, { workouts, huge, proposals })
      const result = await ordinaryTrial(base, ordinary, seconds)
      const { answers, slowest } = await stop()
      const passed =
        result.failures === 0 &&
        result.throttles === 0 &&
        result.p95Ms <= 250 &&
        result.p99Ms <= 500 &&
        result.maxMs <= 1000 &&
        (answers[200] ?? 0) > 0 &&
        (answers[429] ?? 0) > 0
      // Its share comes back once it stops asking.
      await sleep(21_000)
      const recovered = (await call(base, busy, '203.0.113.7', '/v1/friends/cards')).status === 200
      console.log(
        `trial ${trial}`,
        JSON.stringify({ ...result, busyAnswers: answers, busySlowestMs: slowest, recovered }),
        passed && recovered ? 'PASS' : 'FAIL',
      )
      if (!passed || !recovered) process.exitCode = 1
    }
  } finally {
    child.kill()
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
