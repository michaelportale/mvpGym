import { describe, expect, it } from 'vitest'
import { nodeSqlDb } from '../storage/node-sql-db.ts'
import { clearSquawks, exportSquawks, listSquawks, recordSquawk } from './squawk.ts'

const ctx = { workoutId: null, pending: 0, appVersion: '1.0.0 (7)' }

describe('squawk log', () => {
  it('records and exports newest first', () => {
    const db = nodeSqlDb(':memory:')
    recordSquawk(db, {
      at: '2026-12-05T10:00:00.000Z',
      screen: 'Train',
      note: 'first',
      context: ctx,
    })
    recordSquawk(db, { at: '2026-12-05T11:00:00.000Z', screen: 'Progress', note: '', context: ctx })
    const md = exportSquawks(db)
    expect(md.indexOf('2026-12-05T11:00')).toBeLessThan(md.indexOf('2026-12-05T10:00'))
    expect(md).toContain('first')
    expect(md).toContain('(no note)')
    expect(listSquawks(db).map((s) => s.screen)).toEqual(['Progress', 'Train'])
  })

  it('export of empty log says no squawks', () => {
    expect(exportSquawks(nodeSqlDb(':memory:'))).toBe('# Squawks\n\nNo squawks.\n')
  })

  it('squawk captures pending count and app version', () => {
    const db = nodeSqlDb(':memory:')
    recordSquawk(db, {
      at: '2026-12-05T10:00:00.000Z',
      screen: 'Train',
      note: 'rest timer cut off',
      context: { workoutId: 'w-1', pending: 3, appVersion: '1.0.0 (7)' },
    })
    expect(listSquawks(db)[0]?.context).toEqual({
      workoutId: 'w-1',
      pending: 3,
      appVersion: '1.0.0 (7)',
    })
    const md = exportSquawks(db)
    expect(md).toContain('3 pending')
    expect(md).toContain('1.0.0 (7)')
    expect(md).toContain('workout w-1')
  })

  it('clear requires confirmation', () => {
    const db = nodeSqlDb(':memory:')
    recordSquawk(db, { at: '2026-12-05T10:00:00.000Z', screen: 'Train', note: 'x', context: ctx })
    expect(clearSquawks(db, { confirmed: false })).toBe('needs_confirmation')
    expect(listSquawks(db)).toHaveLength(1)
    expect(clearSquawks(db, { confirmed: true })).toBe('cleared')
    expect(listSquawks(db)).toEqual([])
  })

  it('never exports a pasted secret', () => {
    const db = nodeSqlDb(':memory:')
    recordSquawk(db, {
      at: '2026-12-05T10:00:00.000Z',
      screen: 'Settings',
      note: 'pasted gnt_AbCdEf0123456789xyzxyz here',
      context: ctx,
    })
    expect(exportSquawks(db)).not.toContain('gnt_AbCd')
  })
})
