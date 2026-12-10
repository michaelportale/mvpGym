import { describe, expect, it } from 'vitest'
import {
  onDb as bare,
  newId,
  routine,
  type Session,
  withSettings,
} from '../train/train-fixtures.ts'
import {
  coachCards,
  decide,
  pendingProposals,
  proposalCards,
  readinessCards,
} from './coach-model.ts'

// The fixture clock reads 5 December 2026; a session cannot be logged after it.
const CTX = { today: '2026-11-25', nowIso: '2026-11-25T12:00:00.000+00:00', offsetMinutes: 0 }
const onDb = () => withSettings(bare(), {})

function run(s: Session, day: string, km: number) {
  s.engine.mutate('logCardioSession', {
    id: newId(),
    source: 'manual',
    sport: 'run',
    startedAt: `${day}T07:00:00.000+00:00`,
    endedAt: `${day}T08:00:00.000+00:00`,
    durationS: 3600,
    distanceM: km * 1000,
  })
}
function propose(s: Session, changes: unknown[], extra: Record<string, unknown> = {}) {
  const id = newId()
  s.engine.mutate('proposeChange', {
    id,
    title: 'Rename the leg day',
    why: 'Two leg days need different names.',
    citation: 'Owner preference',
    changes,
    ...extra,
  })
  return id
}
const names = (s: Session) =>
  s.engine
    .view()
    .list('routines')
    .map((row) => row.name)
    .sort()

describe('coach on the phone (step 8)', () => {
  it('shows nothing on a quiet account', () => {
    const s = onDb()
    expect(coachCards(s.engine.view(), CTX)).toEqual([])
    expect(proposalCards(s.engine.view())).toEqual({ pending: [], decided: [] })
  })

  it('words a suggestion with its numbers and its evidence tag', () => {
    const s = onDb()
    // Weeks of 20, 20 and 21 km, then 27 km by Wednesday of this one.
    for (const day of ['2026-11-03', '2026-11-10']) run(s, day, 20)
    run(s, '2026-11-17', 21)
    run(s, '2026-11-23', 14)
    run(s, '2026-11-25', 13)
    const [card] = coachCards(s.engine.view(), CTX)
    expect(card).toMatchObject({
      id: 'load-spike:week',
      title: 'This week’s running is a big jump',
    })
    expect(card?.reason).toContain('27.0 km')
    expect(card?.sources[0]).toMatch(/^Observed, not tested: /)
    // A lb account reads miles, as on the running plan.
    s.engine.mutate('updateSettings', {
      id: String(s.engine.view().list('settings')[0]?.id),
      patch: { unit: 'lb' },
    })
    expect(coachCards(s.engine.view(), CTX)[0]?.reason).toContain('16.8 mi')
    // The readiness card shows only what HRV and sleep fire, and nothing without a plan today.
    expect(readinessCards(s.engine.view(), CTX, { hrv: 'below', sleepHours: 5 })).toEqual([])
  })

  it('lists a pending proposal with each change in words', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const id = propose(s, [
      { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } },
      { name: 'createRoutine', args: { id: newId(), name: 'Push', note: null } },
      { name: 'deleteRoutine', args: { id: legs } },
    ])
    const { pending, decided } = proposalCards(s.engine.view())
    expect(decided).toEqual([])
    expect(pending).toEqual([
      {
        id,
        title: 'Rename the leg day',
        why: 'Two leg days need different names.',
        citation: 'Owner preference',
        status: 'pending',
        version: null,
        changes: [
          'Routine edit: Legs · name: Legs A',
          'New routine: Push · note: none',
          'Routine deletion: Legs',
        ],
        deletes: true,
      },
    ])
    expect(pendingProposals(s.engine.view())).toBe(1)
    expect(names(s)).toEqual(['Legs'])
  })

  it('declining applies nothing; approving applies every change', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const change = { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } }
    const first = propose(s, [change])
    expect(decide(s.engine, first, 'decline')).toEqual({ status: 'done' })
    expect(names(s)).toEqual(['Legs'])
    expect(proposalCards(s.engine.view()).decided.map((p) => p.status)).toEqual(['declined'])

    const second = propose(s, [
      change,
      { name: 'createRoutine', args: { id: newId(), name: 'Push', note: null } },
    ])
    expect(decide(s.engine, second, 'approve')).toEqual({ status: 'done' })
    expect(names(s)).toEqual(['Legs A', 'Push'])
    expect(pendingProposals(s.engine.view())).toBe(0)
    // Decided once: a second answer is refused and changes nothing.
    expect(decide(s.engine, second, 'decline').status).toBe('failed')
    expect(names(s)).toEqual(['Legs A', 'Push'])
  })

  it('an approval that no longer fits applies nothing and stays pending', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const gone = routine(s.engine, [], 'Old').routineId
    const id = propose(s, [
      { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } },
      { name: 'updateRoutine', args: { id: gone, patch: { name: 'Older' } } },
    ])
    s.engine.mutate('deleteRoutine', { id: gone })
    const result = decide(s.engine, id, 'approve')
    expect(result).toMatchObject({ status: 'failed' })
    expect(names(s)).toEqual(['Legs'])
    expect(pendingProposals(s.engine.view())).toBe(1)
  })

  it('a newer version takes the place of the one it replaces', () => {
    const s = onDb()
    const legs = routine(s.engine, [], 'Legs').routineId
    const change = { name: 'updateRoutine', args: { id: legs, patch: { name: 'Legs A' } } }
    const first = propose(s, [change])
    propose(s, [change], { supersedes: first })
    const { pending, decided } = proposalCards(s.engine.view())
    expect(pending.map((p) => p.version)).toEqual(['Version 2'])
    expect(decided).toEqual([])
  })
})
