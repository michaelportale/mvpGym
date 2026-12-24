import type { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { type BuildCard, type BuiltCard, buildCardNow } from './friends.ts'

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
 * One card is built at a time and an account waits in line at most once, so the queue is never
 * longer than the number of accounts. A database in memory has no file for a second connection,
 * so its cards are built in place.
 */
export function createCardBuilder(db: DatabaseSync): { build: BuildCard; close(): void } {
  const file = db.location()
  if (file === null)
    return { build: async (userId, nowMs) => buildCardNow(db, userId, nowMs), close() {} }

  let worker: Worker | null = null
  let running: Job | null = null
  const queue: Job[] = []

  function finish(built: BuiltCard | null) {
    const job = running
    running = null
    if (built === null) job?.reject(new Error('A friend card could not be built'))
    else job?.resolve(built)
    next()
  }

  function start(): Worker {
    const started = new Worker(new URL('./card-worker.ts', import.meta.url), {
      workerData: file,
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
    })
    started.unref()
    started.on('message', ({ built }: { built: BuiltCard | null }) => finish(built))
    started.on('error', () => console.error('mvpGym restarts its friend card worker'))
    started.on('exit', () => {
      if (worker !== started) return
      worker = null
      if (running !== null) finish(null)
    })
    return started
  }

  function next() {
    if (running !== null) return
    const job = queue.shift()
    if (job === undefined) return
    running = job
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
    close() {
      const stopped = worker
      worker = null
      for (const job of [running, ...queue.splice(0)]) job?.reject(new Error('Server closed'))
      running = null
      void stopped?.terminate()
    },
  }
}
