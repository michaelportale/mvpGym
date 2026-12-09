// The Apple Health pass runner (B2): workouts out, manual weigh-ins out, body mass in. One pass at
// a time; a request during a pass schedules exactly one follow-up. Off takes effect at once: a
// pass in flight makes no further Health call after its current one. Local saving never waits on
// any of this.
import {
  InvalidMutationError,
  localDate,
  type RowReader,
  type TrainingMutationName,
  TrainingStoreError,
  type Unit,
  weighInRow,
} from '@gym-next/core'
import { type BodyMassPage, HealthAnchorError, type HealthPort } from '../../native/health.ts'
import type { CardioImporter } from './cardio-import.ts'
import {
  type ExportAction,
  type ExportItem,
  exportPlan,
  weightExportItems,
  workoutExportItems,
} from './export-plan.ts'
import { type HealthStatus, statusOf } from './health-status.ts'
import type { HealthLink, HealthStore, LinkKind } from './health-store.ts'
import { type DayEntry, planImport } from './import-plan.ts'

export interface HealthEngineDeps {
  port: HealthPort
  store: HealthStore
  sync: {
    view(): RowReader
    mutate(name: TrainingMutationName, args: unknown): unknown
  }
  nowMs(): number
  /** The device's current UTC offset, resolved at each pass. */
  offsetMinutes(): number
  /** The settings unit imported weigh-ins are stored in. */
  unit(): Unit
  newId(): string
  /**
   * True only while the replica is known complete: the last sync finished cleanly and none is
   * running. A missing row deletes its Health copy only then, since a history reset empties the
   * replica and refills it page by page (offline in between, every row looks deleted).
   */
  replicaComplete(): boolean
  /** Runs, rides and swims in (step 5c); absent, nothing of the kind is read. */
  cardio?: CardioImporter
}

export interface HealthEngine {
  /** Asks for access, then turns Health on and runs a pass. A failure leaves it off. */
  enable(): Promise<void>
  /** Off at once; with remove, deletes everything this app wrote to Health. */
  disable(options: { remove: boolean }): Promise<void>
  /** A pass now, or one follow-up after the pass in flight. */
  run(): Promise<void>
  status(): Promise<HealthStatus>
  /** Fires when a pass ends (cleanly or not) and when Health is turned on or off. */
  subscribe(listener: () => void): () => void
}

const STOP = Symbol('health-stopped')
/** The store rejected the mutation itself (validation), as opposed to failing to store it. */
const refused = (error: unknown) =>
  error instanceof InvalidMutationError ||
  error instanceof TrainingStoreError ||
  (error instanceof Error && error.name === 'ZodError')
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createHealthEngine(deps: HealthEngineDeps): HealthEngine {
  const { port, store } = deps
  let generation = 0
  let running: Promise<void> | null = null
  let again = false
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // A listener's failure never breaks a pass.
      }
    }
  }
  /** Adapter saves still in flight; remove-all waits for them so none lands after it. */
  const saving = new Set<Promise<void>>()
  const tracked = (p: Promise<void>): Promise<void> => {
    const done = p.catch(() => {})
    saving.add(done)
    void done.finally(() => saving.delete(done))
    return p
  }

  const live = (gen: number) => gen === generation && store.state().enabled
  const guard = (gen: number) => {
    if (!live(gen)) throw STOP
  }
  const today = () => localDate(deps.nowMs(), deps.offsetMinutes())

  async function exportKind<P>(
    gen: number,
    kind: LinkKind,
    items: ExportItem<P>[],
    save: (action: Extract<ExportAction<P>, { kind: 'save' }>) => Promise<void>,
  ): Promise<void> {
    const links = new Map(store.links(kind).map((l) => [l.key, l]))
    for (const action of exportPlan(kind, items, [...links.values()], deps.nowMs())) {
      guard(gen)
      const updatedAtMs = deps.nowMs()
      // A missing row is not proof of a deletion until the replica is complete; keep the link.
      const gone = action.kind === 'drop' || (action.kind === 'remove' && action.next === 'drop')
      if (gone && !deps.replicaComplete()) continue
      if (action.kind === 'drop') {
        store.dropLink(kind, action.key)
      } else if (action.kind === 'skip') {
        store.putLink(skipped(kind, action.key, action.syncId, action.hash, updatedAtMs))
      } else if (action.kind === 'save') {
        const link: HealthLink = {
          kind,
          key: action.key,
          syncId: action.syncId,
          version: action.version,
          hash: action.item.hash,
          state: 'pending',
          error: null,
          updatedAtMs,
        }
        store.putLink(link) // before the adapter call, so a retry reuses this version
        try {
          await tracked(save(action))
          if (gen === generation) store.putLink({ ...link, state: 'exported' })
        } catch (error) {
          if (gen === generation) store.putLink({ ...link, error: message(error) })
        }
      } else {
        try {
          await port.deleteBySyncId(action.syncId)
          if (gen !== generation) continue
          if (action.next === 'drop') store.dropLink(kind, action.key)
          else store.putLink(skipped(kind, action.key, action.syncId, action.hash, updatedAtMs))
        } catch (error) {
          const link = links.get(action.key)
          if (gen === generation && link !== undefined)
            store.putLink({ ...link, error: message(error), updatedAtMs })
        }
      }
    }
  }

  async function importIn(gen: number, sinceDay: string): Promise<void> {
    guard(gen)
    let anchor = store.state().anchor
    let page: BodyMassPage
    try {
      page = await port.readBodyMass({ anchor, sinceDay })
    } catch (error) {
      if (!(error instanceof HealthAnchorError)) throw error
      guard(gen)
      anchor = null
      page = await port.readBodyMass({ anchor, sinceDay })
    }
    if (!live(gen)) return
    const entries: DayEntry[] = deps.sync
      .view()
      .list('weigh_ins')
      .map((raw) => {
        const row = weighInRow.parse(raw)
        return {
          day: row.day,
          source: row.source,
          healthSampleId: row.healthSampleId,
          measuredAt: row.measuredAt,
        }
      })
    const plan = planImport({
      cache: store.readings(),
      page,
      fullRead: anchor === null,
      entries,
      unit: deps.unit(),
      ownBundle: port.ownBundle(),
      offsetMinutes: deps.offsetMinutes(),
      today: today(),
    })
    if (plan.blind) return
    for (const action of plan.actions) {
      try {
        if (action.kind === 'set')
          deps.sync.mutate('setWeighIn', {
            id: deps.newId(),
            day: action.day,
            load: action.load,
            measuredAt: action.measuredAt,
            source: 'health',
            healthSampleId: action.sampleId,
          })
        else
          deps.sync.mutate('removeWeighIn', {
            day: action.day,
            onlyHealthSampleId: action.sampleId,
          })
      } catch (error) {
        // A reading the store refuses is skipped (its cache entry is already marked imported,
        // so it is not retried) and the anchor still moves; any other failure (storage) stops
        // the pass so the next one retries from the same anchor.
        if (!refused(error)) throw error
      }
    }
    // The anchor moves only once the resulting mutations are queued.
    store.transaction(() => {
      for (const id of plan.drop) store.dropReading(id)
      for (const reading of plan.put) store.putReading(reading)
      store.setState({ anchor: page.anchor, lastError: null })
    })
  }

  async function pass(): Promise<void> {
    const gen = generation
    if (!live(gen)) return
    const sinceDay = store.state().sinceDay ?? today()
    const view = deps.sync.view()
    try {
      await exportKind(gen, 'w', workoutExportItems(view, sinceDay), (a) =>
        port.saveWorkout({ syncId: a.syncId, version: a.version, ...a.item.payload }),
      )
      await exportKind(gen, 'bw', weightExportItems(deps.sync.view(), sinceDay), (a) =>
        port.saveBodyMass({ syncId: a.syncId, version: a.version, ...a.item.payload }),
      )
      await importIn(gen, sinceDay)
      if (deps.cardio !== undefined && store.state().cardio) await deps.cardio.run(() => live(gen))
    } catch (error) {
      if (error === STOP) return
      if (gen === generation) store.setState({ lastError: message(error) })
    }
  }

  function run(): Promise<void> {
    if (running !== null) {
      again = true
      return running
    }
    running = (async () => {
      try {
        do {
          again = false
          try {
            await pass()
          } finally {
            notify()
          }
        } while (again)
      } finally {
        running = null
      }
    })()
    return running
  }

  return {
    async enable() {
      const gen = ++generation
      try {
        await port.requestAccess()
      } catch (error) {
        if (gen === generation) store.setState({ enabled: false, lastError: message(error) })
        notify()
        return
      }
      if (gen !== generation) return
      const state = store.state()
      store.setState({
        enabled: true,
        sinceDay: state.sinceDay ?? today(),
        lastError: null,
        removeError: null,
        // The request above asked for the workout and heart-rate reads.
        cardio: deps.cardio !== undefined,
      })
      await run()
    },

    async disable({ remove }) {
      ++generation
      store.setState({ enabled: false })
      notify()
      if (!remove) return
      try {
        // A save already handed to Health could land after the delete and be left behind.
        await Promise.all([...saving])
        await port.deleteAllOwn()
        store.transaction(() => {
          store.clearLinks()
          store.setState({ removeError: null })
        })
      } catch (error) {
        // What is left in Health is unknown: turning on again re-saves each item once.
        store.transaction(() => {
          for (const link of store.links())
            if (link.state === 'exported') store.putLink({ ...link, state: 'pending' })
          store.setState({ removeError: message(error) })
        })
      }
      notify()
    },

    run,

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async status() {
      const state = store.state()
      let access: HealthStatus['access'] = { workouts: 'unknown', bodyMass: 'unknown' }
      if (state.enabled) {
        try {
          access = await port.writeAccess()
        } catch {
          // Unknown, not off: the status read never throws.
        }
      }
      return statusOf(state, store.links(), access)
    },
  }
}

function skipped(
  kind: LinkKind,
  key: string,
  syncId: string,
  hash: string,
  updatedAtMs: number,
): HealthLink {
  return { kind, key, syncId, version: 0, hash, state: 'skipped', error: null, updatedAtMs }
}
