import { expect, it } from 'vitest'
import { createAccountTime } from './account-time.ts'

it('holds back an account that keeps the server busy, and nobody else, until its tally drains', () => {
  let now = 0
  const timed = createAccountTime(() => now)
  const slow = () => {
    now += 500
    return 'done'
  }
  const refused = expect.objectContaining({ status: 429, code: 'too_many_requests' })
  let ran = 0
  expect(() => {
    for (; ran < 100; ran++) timed('greedy', slow)
  }).toThrow(refused)
  expect(ran).toBeLessThanOrEqual(14)
  expect(timed('other', slow)).toBe('done')
  // Being refused costs nothing more, and waiting lets it back in.
  now += 4_000
  expect(timed('greedy', slow)).toBe('done')
})

it('never holds back quick requests, and charges for work that throws', () => {
  let now = 0
  const timed = createAccountTime(() => now)
  for (let n = 0; n < 10_000; n++) {
    timed('normal', () => {
      now += 5
    })
    now += 15
  }
  const fail = () => {
    now += 10_000
    throw new Error('refused write')
  }
  expect(() => timed('failing', fail)).toThrow('refused write')
  expect(() => timed('failing', fail)).toThrow(expect.objectContaining({ status: 429 }))
})

it('counts time spent for an account elsewhere toward the same share', () => {
  let now = 0
  const timed = createAccountTime(() => now)
  timed.charge('busy', 4_000)
  timed('busy', () => {})
  timed.charge('busy', 2_000)
  expect(() => timed('busy', () => {})).toThrow(expect.objectContaining({ status: 429 }))
  timed('other', () => {})
  now += 4_001 // drains a quarter of that
  expect(() => timed('busy', () => {})).not.toThrow()
})
