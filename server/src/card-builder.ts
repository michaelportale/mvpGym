import type { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { type BuildCard, type BuiltCard, buildCardNow } from './friends.ts'

/** A build is stopped after this long. The largest ordinary account takes a fraction of a second. */
const BUILD_MS = 5_000

interface Job {
  userId: string
  nowMs: number
  done: Promise<BuiltCard>
  resolve: (built: BuiltCard) => void
  reject: (error: Error) => void
}

/**
 * Builds friend cards in a worker thread. A card reads every workout of an account, which for a
 * large one takes a good part of a second: on the main thread nobody else is served meanwhile.
 * One card is built at a time, for at most `buildMs`, and an account waits in line at most once, so
 * the queue is never longer than the number of accounts. `spent` is told how long each build took,
 * finished or not, for the share of the account whose card it is. A database in memory has no file
 * for a second connection, so its cards are built in place.
 */
export function createCardBuilder(
  db: DatabaseSync,
  spent: (userId: string, ms: number) => void = () => {},
  buildMs = BUILD_MS,
): { build: BuildCard; close(): Promise<void> } {
  const file = db.location()
  if (file === null)
    return {
      async build(userId, nowMs) {
        const started = performance.now()
        try {
          return buildCardNow(db, userId, nowMs)
        } finally {
          spent(userId, performance.now() - started)
        }
      },
      async close() {},
    }

  let worker: Worker | null = null
  let running: { job: Job; started: number; timer: NodeJS.Timeout } | null = null
  const queue: Job[] = []

  function finish(built: BuiltCard | null) {
    if (running === null) return
    const { job, started, timer } = running
    running = null
    clearTimeout(timer)
    spent(job.userId, performance.now() - started)
    if (built === null) job.reject(new Error('A friend card could not be built'))
    else job.resolve(built)
    next()
  }

  /** Ends the worker; the next build starts another. */
  async function drop() {
    const stopped = worker
    worker = null
    await stopped?.terminate()
  }

  function start(): Worker {
    const started = new Worker(new URL('./card-worker.ts', import.meta.url), {
      workerData: file,
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
    })
    started.unref()
    started.on('message', ({ built }: { built: BuiltCard | null }) => {
      if (worker === started) finish(built)
    })
    started.on('error', () => console.error('mvpGym restarts its friend card worker'))
    started.on('exit', () => {
      if (worker !== started) return
      worker = null
      finish(null)
    })
    return started
  }

  function next() {
    if (running !== null) return
    const job = queue.shift()
    if (job === undefined) return
    const timer = setTimeout(() => {
      void drop()
      finish(null)
    }, buildMs)
    timer.unref()
    running = { job, started: performance.now(), timer }
    worker ??= start()
    worker.postMessage({ userId: job.userId, nowMs: job.nowMs })
  }

  return {
    build(userId, nowMs) {
      // Only a build that has not started is shared: a running one may have missed a write.
      const waiting = queue.find((job) => job.userId === userId)
      if (waiting) return waiting.done
      const { promise, resolve, reject } = Promise.withResolvers<BuiltCard>()
      queue.push({ userId, nowMs, done: promise, resolve, reject })
      next()
      return promise
    },
    /** Resolves once the worker has let go of the database file. */
    async close() {
      const stopped = drop()
      const waiting = queue.splice(0)
      finish(null)
      for (const job of waiting) job.reject(new Error('Server closed'))
      await stopped
    },
  }
}
