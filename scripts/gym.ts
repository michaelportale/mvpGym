import { randomBytes } from 'node:crypto'
import {
  createHttpTransport,
  createMemoryReplicaStorage,
  createSyncEngine,
  login,
  type SyncEngine,
  uuidv7,
} from '@gym-next/core'

const MAX_PASSWORD_BYTES = 1024

async function readPassword(): Promise<string> {
  if (process.stdin.isTTY) throw new Error('password_pipe_required')
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    const buffer = chunk as Buffer
    bytes += buffer.length
    if (bytes > MAX_PASSWORD_BYTES) throw new Error('invalid_input')
    chunks.push(buffer)
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(Buffer.concat(chunks))
    .replace(/\r?\n$/, '')
}

const newId = () => uuidv7(Date.now(), randomBytes(10))

function newEngine(baseUrl: string, session: { token: string; userId: string }): SyncEngine {
  const engine = createSyncEngine({
    storage: createMemoryReplicaStorage(),
    transport: createHttpTransport({ baseUrl, token: () => session.token, fetch }),
    now: () => Date.now(),
    random: () => randomBytes(10),
  })
  check(engine.bindUser(session.userId) === 'ok', 'bind')
  return engine
}

class StepError extends Error {}
const check = (ok: boolean, step: string) => {
  if (!ok) throw new StepError(step)
}

async function smoke(baseUrl: string, user: string, password: string): Promise<void> {
  let step = 'login'
  try {
    const session = await login({ baseUrl, fetch, login: user, password, device: 'gym-smoke' })
    step = 'bind'
    const engine = newEngine(baseUrl, session)
    step = 'mutate'
    const workoutId = newId()
    const startedAt = new Date().toISOString()
    engine.mutate('startWorkout', {
      id: workoutId,
      routineId: null,
      startedAt,
      endedAt: null,
      name: 'smoke',
      note: null,
    })
    const setIds = [newId(), newId(), newId()]
    setIds.forEach((id, position) => {
      engine.mutate('logSet', {
        id,
        workoutId,
        position,
        exerciseId: 'Barbell_Bench_Press_-_Medium_Grip',
        kind: 'working',
        load: { value: 100, unit: 'kg' },
        reps: 5,
        rir: null,
        completedAt: startedAt,
      })
    })
    engine.mutate('updateSet', { id: setIds[0] as string, patch: { reps: 6 } })
    engine.mutate('deleteWorkout', { id: workoutId })
    step = 'sync'
    const report = await engine.sync()
    check(report.outcome === 'synced' && report.quarantined.length === 0, 'sync')
    check(engine.pending().length === 0, 'sync')
    step = 'verify'
    const fresh = newEngine(baseUrl, session)
    check((await fresh.sync()).outcome === 'synced', 'verify')
    check(
      !fresh
        .view()
        .list('workouts')
        .some((w) => 'name' in w && w.name === 'smoke'),
      'verify',
    )
  } catch (error) {
    throw error instanceof StepError ? error : new StepError(step)
  }
}

const [, , command, baseUrl, user, ...extra] = process.argv
if (command !== 'smoke' || !baseUrl || !user || extra.length > 0) {
  console.error('Usage: node scripts/gym.ts smoke <baseUrl> <login> (password on stdin)')
  process.exitCode = 1
} else {
  try {
    await smoke(baseUrl, user, await readPassword())
    console.log('smoke ok')
  } catch (error) {
    console.error(`smoke failed: ${error instanceof StepError ? error.message : 'password'}`)
    process.exitCode = 1
  }
}
