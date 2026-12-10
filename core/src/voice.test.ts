import { describe, expect, it } from 'vitest'
import {
  parseVoice,
  resolveVoice,
  type VoiceContext,
  type VoiceParse,
  type VoiceRejection,
  voiceTally,
} from './voice.ts'

type Opts = { unit?: 'kg' | 'lb'; each?: boolean; rir?: number }
const set = (value: number, reps: number | null, o: Opts = {}): VoiceParse => ({
  kind: 'set',
  load: { value, unit: o.unit ?? null, each: o.each ?? false },
  reps,
  rir: o.rir ?? null,
})
const bw = (reps: number | null, rir: number | null = null): VoiceParse => ({
  kind: 'set',
  load: 'bodyweight',
  reps,
  rir,
})
const only = (reps: number | null, rir: number | null = null): VoiceParse => ({
  kind: 'set',
  load: null,
  reps,
  rir,
})
const same = (reps: number | null = null, rir: number | null = null): VoiceParse => ({
  kind: 'same',
  reps,
  rir,
})
const adj = (
  delta: number,
  o: { unit?: 'kg' | 'lb'; reps?: number; rir?: number } = {},
): VoiceParse => ({
  kind: 'adjust',
  delta,
  unit: o.unit ?? null,
  reps: o.reps ?? null,
  rir: o.rir ?? null,
})

// What a recogniser hands over: digits or words, with or without punctuation.
const SPOKEN: [string, VoiceParse][] = [
  // Load for reps.
  ['185 for 8', set(185, 8)],
  ['185 for 8.', set(185, 8)],
  ['185 For 8', set(185, 8)],
  ['one eighty five for eight', set(185, 8)],
  ['One eighty-five for eight', set(185, 8)],
  ['one hundred eighty five for eight', set(185, 8)],
  ['one hundred and eighty five for eight', set(185, 8)],
  ['225 for 5', set(225, 5)],
  ['two twenty five for five', set(225, 5)],
  ['two hundred twenty five for five', set(225, 5)],
  ['135 for 10', set(135, 10)],
  ['one thirty five for ten', set(135, 10)],
  ['315 for 3', set(315, 3)],
  ['three fifteen for three', set(315, 3)],
  ['405 for 1', set(405, 1)],
  ['four oh five for one', set(405, 1)],
  ['four hundred five for one', set(405, 1)],
  ['a hundred for twelve', set(100, 12)],
  ['hundred for twelve', set(100, 12)],
  ['95 for 15', set(95, 15)],
  ['ninety five for fifteen', set(95, 15)],
  ['45 for 20', set(45, 20)],
  ['forty five for twenty', set(45, 20)],
  ['fourty five for twenty', set(45, 20)],
  ['62.5 for 8', set(62.5, 8)],
  ['sixty two point five for eight', set(62.5, 8)],
  ['12.5 for 12', set(12.5, 12)],
  ['twelve and a half for twelve', set(12.5, 12)],
  ['2 and a half for 20', set(2.5, 20)],
  ['two and a half for twenty', set(2.5, 20)],
  ['seven and a half for fifteen', set(7.5, 15)],
  ['1,000 for 1', set(1000, 1)],
  ['185 x 8', set(185, 8)],
  ['185x8', set(185, 8)],
  ['185 × 8', set(185, 8)],
  ['185 times 8', set(185, 8)],
  ['185 by 8', set(185, 8)],
  ['185 for 8 reps', set(185, 8)],
  ['185 for 1 rep', set(185, 1)],
  ['185 for eight repetitions', set(185, 8)],
  // Fillers.
  ['I did 185 for 8', set(185, 8)],
  ['I got 185 for 8', set(185, 8)],
  ['log 185 for 8', set(185, 8)],
  ['okay 185 for 8', set(185, 8)],
  ['that was 185 for 8', set(185, 8)],
  ['um, 185 for 8', set(185, 8)],
  ['just hit 185 for 8', set(185, 8)],
  ['185 for 8 done', set(185, 8)],
  ['log set 185 for 8 please', set(185, 8)],
  // Units.
  ['185 pounds for 8', set(185, 8, { unit: 'lb' })],
  ['185 lbs for 8', set(185, 8, { unit: 'lb' })],
  ['185lbs for 8', set(185, 8, { unit: 'lb' })],
  ['185 lb for 8', set(185, 8, { unit: 'lb' })],
  ['one eighty five pounds for eight', set(185, 8, { unit: 'lb' })],
  ['80 kilos for 5', set(80, 5, { unit: 'kg' })],
  ['80 kg for 5', set(80, 5, { unit: 'kg' })],
  ['80kg for 5', set(80, 5, { unit: 'kg' })],
  ['eighty kilograms for five', set(80, 5, { unit: 'kg' })],
  ['82.5 kg for 3', set(82.5, 3, { unit: 'kg' })],
  ['one pound for ten', set(1, 10, { unit: 'lb' })],
  // Each side, each dumbbell.
  ['70 each for 10', set(70, 10, { each: true })],
  ['seventy each for ten', set(70, 10, { each: true })],
  ['70 per side for 10', set(70, 10, { each: true })],
  ['70 a side for 10', set(70, 10, { each: true })],
  ['70 each side for 10', set(70, 10, { each: true })],
  ['70 per hand for 10', set(70, 10, { each: true })],
  ['70 each hand for 10', set(70, 10, { each: true })],
  ['70 per dumbbell for 10', set(70, 10, { each: true })],
  ['70 apiece for 10', set(70, 10, { each: true })],
  ['70 pounds each for 10', set(70, 10, { unit: 'lb', each: true })],
  ['70 pounds per side for 10', set(70, 10, { unit: 'lb', each: true })],
  ['32 kilos each for 8', set(32, 8, { unit: 'kg', each: true })],
  ['forty five a side for five', set(45, 5, { each: true })],
  ['90 per side for 5', set(90, 5, { each: true })],
  // Reps first.
  ['8 at 185', set(185, 8)],
  ['eight at one eighty five', set(185, 8)],
  ['8 reps at 185', set(185, 8)],
  ['8 reps at 185 pounds', set(185, 8, { unit: 'lb' })],
  ['8 @ 185', set(185, 8)],
  ['8 with 185', set(185, 8)],
  ['ten at seventy each', set(70, 10, { each: true })],
  ['10 reps at 70 per side', set(70, 10, { each: true })],
  ['I did 8 at 185', set(185, 8)],
  ['five reps at two twenty five', set(225, 5)],
  // Effort.
  ['185 for 8 2 in reserve', set(185, 8, { rir: 2 })],
  ['185 for 8, 2 in reserve', set(185, 8, { rir: 2 })],
  ['185 for 8 two in reserve', set(185, 8, { rir: 2 })],
  ['185 for 8 with 2 in reserve', set(185, 8, { rir: 2 })],
  ['185 for 8 and 2 in reserve', set(185, 8, { rir: 2 })],
  ['185 for 8 2 reps in reserve', set(185, 8, { rir: 2 })],
  ['185 for 8 1 rep in reserve', set(185, 8, { rir: 1 })],
  ['185 for 8 RIR 2', set(185, 8, { rir: 2 })],
  ['185 for 8 rir two', set(185, 8, { rir: 2 })],
  ['185 for 8 2 RIR', set(185, 8, { rir: 2 })],
  ['185 for 8 R I R 2', set(185, 8, { rir: 2 })],
  ['185 for 8 2 left', set(185, 8, { rir: 2 })],
  ['185 for 8 two left', set(185, 8, { rir: 2 })],
  ['185 for 8 2 left in the tank', set(185, 8, { rir: 2 })],
  ['185 for 8 2 in the tank', set(185, 8, { rir: 2 })],
  ['185 for 8 2 reps left', set(185, 8, { rir: 2 })],
  ['185 for 8 zero in reserve', set(185, 8, { rir: 0 })],
  ['185 for 8 to failure', set(185, 8, { rir: 0 })],
  ['185 for 8 till failure', set(185, 8, { rir: 0 })],
  ['185 for 8 failure', set(185, 8, { rir: 0 })],
  ['8 at 185 1 in reserve', set(185, 8, { rir: 1 })],
  ['70 each for 10 3 in reserve', set(70, 10, { each: true, rir: 3 })],
  ['80 kilos for 5 one in reserve', set(80, 5, { unit: 'kg', rir: 1 })],
  ['2 in reserve', only(null, 2)],
  ['two in reserve', only(null, 2)],
  ['RIR 1', only(null, 1)],
  ['to failure', only(null, 0)],
  // Bodyweight.
  ['bodyweight for 12', bw(12)],
  ['body weight for 12', bw(12)],
  ['BW for 12', bw(12)],
  ['bodyweight for twelve 1 in reserve', bw(12, 1)],
  ['12 at bodyweight', bw(12)],
  ['bodyweight', bw(null)],
  // Reps only, load only.
  ['8 reps', only(8)],
  ['eight reps', only(8)],
  ['got 8 reps', only(8)],
  ['8 reps 2 in reserve', only(8, 2)],
  ['1 rep', only(1)],
  ['185 pounds', set(185, null, { unit: 'lb' })],
  ['80 kilos', set(80, null, { unit: 'kg' })],
  ['70 each', set(70, null, { each: true })],
  ['70 pounds per side', set(70, null, { unit: 'lb', each: true })],
  // Same again.
  ['same again', same()],
  ['Same again.', same()],
  ['same', same()],
  ['again', same()],
  ['repeat', same()],
  ['same thing', same()],
  ['same as last', same()],
  ['same as last time', same()],
  ['same as last set', same()],
  ['same as before', same()],
  ['same weight', same()],
  ['one more time', same()],
  ['do it again', same()],
  ['same again for 6', same(6)],
  ['same weight for six', same(6)],
  ['same for 6', same(6)],
  ['same again 1 in reserve', same(null, 1)],
  ['same for 7 2 in reserve', same(7, 2)],
  // Plus and minus.
  ['plus 5', adj(5)],
  ['plus five', adj(5)],
  ['+5', adj(5)],
  ['add 5', adj(5)],
  ['up 5', adj(5)],
  ['go up 5', adj(5)],
  ['plus 5 pounds', adj(5, { unit: 'lb' })],
  ['plus 2.5 kilos', adj(2.5, { unit: 'kg' })],
  ['plus two and a half', adj(2.5)],
  ['plus two point five', adj(2.5)],
  ['add ten pounds', adj(10, { unit: 'lb' })],
  ['plus 5 for 6', adj(5, { reps: 6 })],
  ['plus 5 for 6 1 in reserve', adj(5, { reps: 6, rir: 1 })],
  ['minus 5', adj(-5)],
  ['minus five', adj(-5)],
  ['drop 10', adj(-10)],
  ['down 5', adj(-5)],
  ['go down 5', adj(-5)],
  ['less 5', adj(-5)],
  ['minus 2.5 kg', adj(-2.5, { unit: 'kg' })],
  ['drop 10 pounds for 12', adj(-10, { unit: 'lb', reps: 12 })],
  // What a recogniser writes for a spoken number.
  ['185 for ate', set(185, 8)],
  ['185 for to', set(185, 2)],
  ['185 for too', set(185, 2)],
  ['185 for won', set(185, 1)],
  ['185 4 8', set(185, 8)],
  // A recogniser writes "minus five" as a sign, and "the seventies" with an s.
  ['-5', adj(-5)],
  ['−5', adj(-5)],
  ['- 2.5 kg', adj(-2.5, { unit: 'kg' })],
  ['70s for 10', set(70, 10, { each: true })],
  ["the 70's for 10", set(70, 10, { each: true })],
  ['45s for 8 2 in reserve', set(45, 8, { each: true, rir: 2 })],
  // "by", "x" and "times" read as a weight only where they cannot be sets and reps.
  ['12 x 10', set(12, 10)],
  ['2.5 x 20', set(2.5, 20)],
  ['5 pounds x 5', set(5, 5, { unit: 'lb' })],
  ['5 each by 12', set(5, 12, { each: true })],
  ['5 for 5', set(5, 5)],
  ['one eighty five four eight', set(185, 8)],
  ['for reps', only(4)],
  ['to reps', only(2)],
  ['185 for 8 to in reserve', set(185, 8, { rir: 2 })],
  ['8 at 185 won in reserve', set(185, 8, { rir: 1 })],
]

// Number words in both orders, to cover how loads are said.
const LOADS: [string, number][] = [
  ['one eighty five', 185],
  ['two twenty five', 225],
  ['one thirty five', 135],
  ['three fifteen', 315],
  ['four oh five', 405],
  ['ninety five', 95],
  ['forty five', 45],
  ['a hundred', 100],
  ['two hundred and five', 205],
  ['sixty two point five', 62.5],
  ['twelve and a half', 12.5],
  ['one ten', 110],
  ['two fifty', 250],
]
const REPS: [string, number][] = [
  ['five', 5],
  ['eight', 8],
  ['ten', 10],
  ['twelve', 12],
]
const CROSSED: [string, VoiceParse][] = LOADS.flatMap(([load, value]) =>
  REPS.flatMap(([reps, count]): [string, VoiceParse][] => [
    [`${load} for ${reps}`, set(value, count)],
    [`${reps} at ${load}`, set(value, count)],
  ]),
)

const REJECTED: [string, VoiceRejection][] = [
  ['', 'empty'],
  ['   ', 'empty'],
  ['um', 'empty'],
  // A number alone could be a load or a rep count.
  ['185', 'bare-number'],
  ['eight', 'bare-number'],
  ['185 8', 'bare-number'],
  ['hello there', 'no-match'],
  ['what is my next set', 'no-match'],
  ['185 for', 'no-match'],
  ['for 8', 'no-match'],
  ['at 185', 'no-match'],
  ['185 for 8 for 6', 'no-match'],
  ['185 for 8 at 200', 'no-match'],
  ['185 for 8 RPE 8', 'no-match'],
  ['plus', 'no-match'],
  ['plus a bit', 'no-match'],
  ['same but heavier', 'no-match'],
  ['skip this set', 'no-match'],
  ['delete the last set', 'no-match'],
  ['185 for 8 left side', 'no-match'],
  ['half for 8', 'no-match'],
  ['185 for a few', 'no-match'],
  ['two plates for five', 'no-match'],
  ['185 for 8 in reserve', 'no-match'],
  // Sets and reps, not a weight: "5 by 5" is five sets of five.
  ['5 by 5', 'no-match'],
  ['3 x 10', 'no-match'],
  ['5 times 5', 'no-match'],
  ['10 by 10', 'no-match'],
  // Reps first or weight first? A bare whole number before a larger one could be either.
  ['12 x 60', 'no-match'],
  ['12 by 100', 'no-match'],
  ['20 times 45', 'no-match'],
  ['185 for -8', 'no-match'],
  ['up to 185 for 8', 'no-match'],
  ['drop to 135 for 12', 'no-match'],
  // Out of range, or not whole.
  ['185 for 0', 'out-of-range'],
  ['185 for 101', 'out-of-range'],
  ['185 for 8.5', 'out-of-range'],
  ['0 pounds for 8', 'out-of-range'],
  ['2500 for 1', 'out-of-range'],
  ['185 for 8 11 in reserve', 'out-of-range'],
  ['plus 0', 'out-of-range'],
]

describe('voice parser (step 9a)', () => {
  it('covers at least 150 phrasings', () => {
    const phrases = new Set([...SPOKEN, ...CROSSED].map(([text]) => text))
    // Counted as distinct phrasings: a phrase in both tables counts once.
    expect(phrases.size).toBeGreaterThanOrEqual(150)
    expect(new Set(SPOKEN.map(([text]) => text)).size).toBe(SPOKEN.length)
  })

  it.each([...SPOKEN, ...CROSSED])('%s', (text, parse) => {
    expect(parseVoice(text)).toEqual({ ok: true, parse })
  })

  it.each(REJECTED)('rejects %j as %s', (text, reason) => {
    expect(parseVoice(text)).toEqual({ ok: false, reason })
  })
})

describe('voice resolve (step 9a)', () => {
  const ctx: VoiceContext = {
    unit: 'lb',
    prescribed: { load: { value: 180, unit: 'lb' }, reps: 8 },
    last: { load: { value: 185, unit: 'lb' }, reps: 7 },
    loadKind: 'external',
    loadMeans: 'total',
  }
  const resolve = (text: string, context: VoiceContext = ctx) => {
    const result = parseVoice(text)
    if (!result.ok) throw new Error(`did not parse: ${text}`)
    return resolveVoice(result.parse, context)
  }

  it('uses the account unit when none was said, and keeps a said unit', () => {
    expect(resolve('185 for 8')).toEqual({
      ok: true,
      entry: { load: { value: 185, unit: 'lb' }, reps: 8 },
      flags: [],
    })
    expect(resolve('80 kilos for 5')).toMatchObject({
      entry: { load: { value: 80, unit: 'kg' }, reps: 5 },
    })
    expect(resolve('185 for 8', { ...ctx, unit: 'kg' })).toMatchObject({
      entry: { load: { value: 185, unit: 'kg' } },
    })
  })

  it('writes RIR only when it was said', () => {
    expect(resolve('185 for 8 2 in reserve')).toMatchObject({ entry: { rir: 2 } })
    expect(resolve('185 for 8 to failure')).toMatchObject({ entry: { rir: 0 } })
    const none = resolve('185 for 8')
    expect(none.ok && 'rir' in none.entry).toBe(false)
  })

  it('keeps "each" as said and flags it where the load is logged as a total', () => {
    expect(resolve('70 each for 10')).toEqual({
      ok: true,
      entry: { load: { value: 70, unit: 'lb' }, reps: 10 },
      flags: ['each-on-total'],
    })
    expect(resolve('70 each for 10', { ...ctx, loadMeans: 'each' })).toMatchObject({ flags: [] })
    expect(resolve('70 each for 10', { ...ctx, loadMeans: null })).toMatchObject({ flags: [] })
  })

  it('same again repeats the last set, and needs one', () => {
    expect(resolve('same again')).toEqual({
      ok: true,
      entry: { load: { value: 185, unit: 'lb' }, reps: 7 },
      flags: [],
    })
    expect(resolve('same for 6')).toMatchObject({ entry: { reps: 6 } })
    expect(resolve('same again', { ...ctx, last: null })).toEqual({
      ok: false,
      reason: 'no-last-set',
    })
  })

  it('plus and minus step from the last set, else from the prescription', () => {
    expect(resolve('plus 5')).toEqual({
      ok: true,
      entry: { load: { value: 190, unit: 'lb' }, reps: 7 },
      flags: ['reps-assumed'],
    })
    expect(resolve('minus 10 for 9')).toEqual({
      ok: true,
      entry: { load: { value: 175, unit: 'lb' }, reps: 9 },
      flags: [],
    })
    expect(resolve('plus 5', { ...ctx, last: null })).toMatchObject({
      entry: { load: { value: 185, unit: 'lb' }, reps: 8 },
    })
    // The step is converted into the load's own unit.
    const kilos = { ...ctx, last: { load: { value: 100, unit: 'kg' as const }, reps: 5 } }
    expect(resolve('plus 5 pounds', kilos)).toMatchObject({
      entry: { load: { value: 102.27, unit: 'kg' } },
    })
    expect(resolve('plus 2.5 kilos', kilos)).toMatchObject({
      entry: { load: { value: 102.5, unit: 'kg' } },
    })
    expect(resolve('plus 5', { ...ctx, last: null, prescribed: { load: null, reps: 8 } })).toEqual({
      ok: false,
      reason: 'no-base-load',
    })
    expect(resolve('minus 185')).toEqual({ ok: false, reason: 'below-zero' })
  })

  it('fills what was not said from the set and says so', () => {
    expect(resolve('8 reps')).toEqual({
      ok: true,
      entry: { load: { value: 180, unit: 'lb' }, reps: 8 },
      flags: ['load-assumed'],
    })
    expect(resolve('185 pounds')).toEqual({
      ok: true,
      entry: { load: { value: 185, unit: 'lb' }, reps: 8 },
      flags: ['reps-assumed'],
    })
    expect(resolve('2 in reserve')).toEqual({
      ok: true,
      entry: { load: { value: 180, unit: 'lb' }, reps: 8, rir: 2 },
      flags: ['load-assumed', 'reps-assumed'],
    })
  })

  it('flags bodyweight said for a loaded lift, and a load said for a bodyweight one', () => {
    expect(resolve('bodyweight for 12')).toEqual({
      ok: true,
      entry: { load: null, reps: 12 },
      flags: ['bodyweight-mismatch'],
    })
    const pullup: VoiceContext = {
      ...ctx,
      loadKind: 'bodyweight',
      prescribed: { load: null, reps: 10 },
      last: null,
    }
    expect(resolve('bodyweight for 12', pullup)).toMatchObject({ flags: [] })
    expect(resolve('12 reps', pullup)).toMatchObject({ entry: { load: null, reps: 12 }, flags: [] })
    expect(resolve('25 for 8', pullup)).toMatchObject({ flags: ['bodyweight-mismatch'] })
  })
})

describe('voice kill criterion (step 9c)', () => {
  const counts = (exact: number, one: number, many: number, rejected: number) => ({
    exact,
    'one-fix': one,
    'many-fixes': many,
    rejected,
  })
  it('collects until 100 utterances are in', () => {
    expect(voiceTally(counts(0, 0, 0, 0))).toMatchObject({
      total: 0,
      exactRate: null,
      verdict: 'collecting',
    })
    expect(voiceTally(counts(50, 0, 49, 0)).verdict).toBe('collecting')
  })
  it('keeps voice at 90% exact with at most 5% needing more than one fix', () => {
    expect(voiceTally(counts(90, 5, 5, 0))).toMatchObject({
      total: 100,
      exactRate: 0.9,
      manyFixRate: 0.05,
      verdict: 'keep',
    })
  })
  it('drops voice under 90% exact, or over 5% needing more than one fix', () => {
    expect(voiceTally(counts(89, 11, 0, 0)).verdict).toBe('drop')
    expect(voiceTally(counts(94, 0, 6, 0)).verdict).toBe('drop')
    expect(voiceTally(counts(180, 0, 0, 21)).verdict).toBe('drop')
  })
})
