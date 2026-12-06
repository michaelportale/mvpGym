import { describe, expect, it } from 'vitest'
import { START_FAILED, tryStart } from './session-model.ts'
import { BENCH, onDb, routine, start } from './train-fixtures.ts'

describe('starting a session reports its real reason (Plan, Routine, Today and Train)', () => {
  it('names an open workout only when one is open, and any other failure as a failed start', () => {
    const s = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: BENCH }])
    expect(tryStart(s.engine, () => start(s.engine, 'no-such-routine'))).toEqual({
      status: 'failed',
      message: START_FAILED.failed,
    })
    expect(tryStart(s.engine, () => start(s.engine, routineId))).toEqual({ status: 'started' })
    expect(tryStart(s.engine, () => start(s.engine, routineId))).toEqual({
      status: 'open',
      message: START_FAILED.open,
    })
    expect(START_FAILED).toEqual({
      open: 'Finish or discard the open workout first.',
      failed: 'Could not start the session. Try again.',
    })
  })
})
