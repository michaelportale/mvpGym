import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { buildCardNow } from './friends.ts'

/** Builds friend cards on its own read-only connection, off the thread that serves requests. */
const db = new DatabaseSync(String(workerData), { readOnly: true, timeout: 5_000 })

parentPort?.on('message', ({ userId, nowMs }: { userId: string; nowMs: number }) => {
  try {
    parentPort?.postMessage({ built: buildCardNow(db, userId, nowMs) })
  } catch {
    parentPort?.postMessage({ built: null }) // the reason could quote training data: not passed on
  }
})
