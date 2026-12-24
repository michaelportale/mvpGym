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

it('rests after slow work for as long as it took, one request at a time', async () => {
  const timed = createAccountTime()
  const block = (ms: number) => {
    const end = performance.now() + ms
    while (performance.now() < end);
  }
  timed('busy', () => block(40))
  timed('busy', () => {}) // quick work does not cut the rest short
  const ran: number[] = []
  let others = 0
  const other = setInterval(() => others++, 5)
  const began = performance.now()
  await Promise.all(
    [1, 2, 3].map(async (n) => {
      await timed.turn('busy')
      timed('busy', () => block(40))
      ran.push(n)
    }),
  )
  clearInterval(other)
  expect(ran).toHaveLength(3)
  // Three rests of 40 ms and three pieces of work, with room for others in every rest.
  expect(performance.now() - began).toBeGreaterThanOrEqual(235)
  expect(others).toBeGreaterThanOrEqual(6)
  // Short work needs no rest, and nobody else ever waits for it.
  timed('quick', () => {})
  const free = performance.now()
  await timed.turn('quick')
  await timed.turn('other')
  expect(performance.now() - free).toBeLessThan(20)
})

it('lets a few requests of an account wait and refuses the rest at once', async () => {
  const timed = createAccountTime()
  timed('busy', () => {
    const end = performance.now() + 30
    while (performance.now() < end);
  })
  const waits = Array.from({ length: 20 }, () => timed.turn('busy'))
  const settled = await Promise.allSettled(waits)
  expect(settled.filter(({ status }) => status === 'fulfilled')).toHaveLength(8)
  await timed.turn('busy') // the places are free again
})
