// Voice logging, parser only (step 9a; Part A 8). Three pure stages:
//   normalize  what the recogniser heard -> tokens (number words to numbers, units, phrases)
//   grammar    tokens -> a parse ("185 for 8", "70 each for 10", "same again", "plus 5", RIR)
//   resolve    a parse + the set's context -> the values a set would be saved with
// Nothing here writes: the phone shows a confirm card before every write, and fixes are by tap.
// A phrase that does not fit the grammar is rejected, never guessed at.
import type { LoadKind, LoadMeans } from './exercise.ts'
import { convert, type Unit } from './units.ts'
import type { Load } from './workout.ts'

export interface VoiceLoad {
  value: number
  /** Null when no unit was said: the account's unit applies. */
  unit: Unit | null
  /** "each", "per side", "a side": the number is one side or one dumbbell. */
  each: boolean
}

export type VoiceParse =
  | {
      kind: 'set'
      /** Null when no load was said. */
      load: VoiceLoad | 'bodyweight' | null
      reps: number | null
      rir: number | null
    }
  | { kind: 'same'; reps: number | null; rir: number | null }
  | { kind: 'adjust'; delta: number; unit: Unit | null; reps: number | null; rir: number | null }

export type VoiceRejection = 'empty' | 'no-match' | 'bare-number' | 'out-of-range'

export type VoiceResult = { ok: true; parse: VoiceParse } | { ok: false; reason: VoiceRejection }

type Token = { t: 'num'; v: number } | { t: 'w'; w: string }

const num = (v: number): Token => ({ t: 'num', v })
const word = (w: string): Token => ({ t: 'w', w })

const UNITS: Readonly<Record<string, number>> = {
  zero: 0,
  oh: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
}
const TEENS: Readonly<Record<string, number>> = {
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
}
const TENS: Readonly<Record<string, number>> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fourty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
}
const UNIT_WORDS: Readonly<Record<string, Unit>> = {
  lb: 'lb',
  lbs: 'lb',
  pound: 'lb',
  pounds: 'lb',
  kg: 'kg',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
}
/** Multi-word phrases folded into one token before the words are read. Longest first. */
const PHRASES: readonly (readonly [RegExp, string])[] = [
  [/\bbody weight\b/g, 'bodyweight'],
  [/\b(?:per|a|each) (?:side|hand|arm|dumbbell|db)\b/g, 'each'],
  [/\b(?:a piece|apiece)\b/g, 'each'],
  [/\b(?:reps?|rep) (?:in reserve|left(?: in the tank)?)\b/g, 'rir'],
  [/\b(?:in reserve|in the tank|left in the tank)\b/g, 'rir'],
  [/\br i r\b/g, 'rir'],
  [/\b(?:to|till|until) failure\b/g, 'failure'],
  [/\bsame (?:again|thing|as last(?: time| set)?|as before|weight|load)\b/g, 'same'],
  [/\b(?:one more time|once more|do it again)\b/g, 'same'],
  [/\b(?:go|went|going) (up|down)\b/g, '$1'],
]
const SAME = new Set(['same', 'again', 'repeat', 'ditto'])
const UP = new Set(['plus', 'add', 'up'])
const DOWN = new Set(['minus', 'drop', 'down', 'less'])
const SEPARATORS = new Set(['for', 'x', 'times', 'by'])
/** Words that carry nothing: "I did", "log", "okay". */
const FILLERS = new Set([
  'i',
  'did',
  'got',
  'just',
  'hit',
  'that',
  'was',
  'it',
  'its',
  'okay',
  'ok',
  'um',
  'uh',
  'log',
  'logged',
  'set',
  'done',
  'please',
  'the',
  'of',
  'is',
  'my',
  'weight',
  'and',
  'a',
])
/** What a recogniser writes for a spoken number. "for" and "to" are settled by position. */
const HOMOPHONES: Readonly<Record<string, number>> = { ate: 8, won: 1, too: 2 }

const MAX_LOAD = 2000
const MAX_REPS = 100
const MAX_RIR = 10
/** A bare whole number up to this, before "by" or "x", is taken for a set count, not a weight. */
const MAX_SETS_SAID = 10

/** Reads a run of number words: "one eighty five" 185, "three fifteen" 315, "four oh five" 405. */
function readNumberWords(
  words: readonly string[],
  start: number,
): { value: number; next: number } | null {
  let i = start
  const at = (k: number) => words[k]
  const unit = (k: number) => {
    const w = at(k)
    return w !== undefined && Object.hasOwn(UNITS, w) ? (UNITS[w] as number) : null
  }
  const teen = (k: number) => {
    const w = at(k)
    return w !== undefined && Object.hasOwn(TEENS, w) ? (TEENS[w] as number) : null
  }
  const tens = (k: number) => {
    const w = at(k)
    return w !== undefined && Object.hasOwn(TENS, w) ? (TENS[w] as number) : null
  }
  /** Under a hundred: "eighty five", "fifteen", "five". */
  const small = (k: number): { value: number; next: number } | null => {
    const t = tens(k)
    if (t !== null) {
      const u = unit(k + 1)
      return u !== null && u > 0 ? { value: t + u, next: k + 2 } : { value: t, next: k + 1 }
    }
    const tn = teen(k)
    if (tn !== null) return { value: tn, next: k + 1 }
    const u = unit(k)
    return u === null ? null : { value: u, next: k + 1 }
  }

  let value: number
  const lead = unit(i)
  const hundredAt =
    lead !== null && lead > 0 && at(i + 1) === 'hundred' ? i + 1 : at(i) === 'hundred' ? i : -1
  if (hundredAt !== -1) {
    // "two hundred [and] twenty five", "a hundred", "hundred".
    value = (hundredAt === i ? 1 : (lead as number)) * 100
    i = hundredAt + 1
    const skip = at(i) === 'and' ? 1 : 0
    const rest = small(i + skip)
    if (rest !== null) {
      value += rest.value
      i = rest.next
    }
  } else if (lead !== null && lead > 0 && (tens(i + 1) !== null || teen(i + 1) !== null)) {
    // Gym speech: "one eighty five", "two twenty five", "three fifteen".
    const rest = small(i + 1) as { value: number; next: number }
    value = lead * 100 + rest.value
    i = rest.next
  } else if (lead !== null && lead > 0 && at(i + 1) === 'oh' && unit(i + 2) !== null) {
    // "four oh five".
    value = lead * 100 + (unit(i + 2) as number)
    i += 3
  } else {
    const one = small(i)
    if (one === null) return null
    value = one.value
    i = one.next
  }
  // "point five", "point two five".
  if (at(i) === 'point' && unit(i + 1) !== null) {
    let digits = ''
    let k = i + 1
    while (unit(k) !== null) digits += String(unit(k++))
    value += Number(`0.${digits}`)
    i = k
  }
  return { value, next: i }
}

/** Stage 1: what was heard, as tokens. Exported for its own tests. */
export function normalizeVoice(text: string): Token[] {
  let s = text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/@/g, ' at ')
    .replace(/[×*]/g, ' x ')
    .replace(/\+/g, ' plus ')
    // A recogniser writes "minus five" as "-5". A hyphen inside a word ("eighty-five") is a space.
    .replace(/(^|\s)[-−–]\s*(?=\d)/g, '$1minus ')
    // "the 70s", "45's": a pair of dumbbells or plates, so the number is each.
    .replace(/(\d)s\b/g, '$1 each ')
    // "1,000" is one number. A decimal point inside a number is kept; every other mark is a space.
    .replace(/(\d),(\d{3})\b/g, '$1$2')
    .replace(/(\d)\.(\d)/g, '$1zzpointzz$2')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/zzpointzz/g, '.')
    // "185lbs", "8x185" -> separate tokens.
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
  for (const [pattern, to] of PHRASES) s = s.replace(pattern, to)
  const words = s.length === 0 ? [] : s.split(' ')

  const tokens: Token[] = []
  for (let i = 0; i < words.length; ) {
    const w = words[i] as string
    if (/^\d+(?:\.\d+)?$/.test(w)) {
      tokens.push(num(Number(w)))
      i += 1
      continue
    }
    // "a hundred": the article belongs to the number.
    if (w === 'a' && words[i + 1] === 'hundred') {
      i += 1
      continue
    }
    const read = readNumberWords(words, i)
    if (read !== null) {
      tokens.push(num(read.value))
      i = read.next
      continue
    }
    tokens.push(word(w))
    i += 1
  }

  // "two and a half", "2 and a half", "and a quarter".
  const halved: Token[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as Token
    const prev = halved.at(-1)
    if (t.t === 'w' && t.w === 'and' && prev?.t === 'num') {
      const skipA = tokens[i + 1]?.t === 'w' && (tokens[i + 1] as { w: string }).w === 'a' ? 1 : 0
      const frac = tokens[i + 1 + skipA]
      const part =
        frac?.t === 'w' ? (frac.w === 'half' ? 0.5 : frac.w === 'quarter' ? 0.25 : null) : null
      if (part !== null) {
        prev.v += part
        i += 1 + skipA
        continue
      }
    }
    halved.push(t.t === 'num' ? num(t.v) : t)
  }

  const kept = halved.filter((t) => t.t === 'num' || !FILLERS.has(t.w))
  // Homophones, by position.
  return kept.map((t, i): Token => {
    if (t.t === 'num') return t
    const before = kept[i - 1]
    const after = kept[i + 1]
    const afterWord = after?.t === 'w' ? after.w : null
    const beforeWord = before?.t === 'w' ? before.w : null
    if (Object.hasOwn(HOMOPHONES, t.w)) return num(HOMOPHONES[t.w] as number)
    const counts = afterWord === 'reps' || afterWord === 'rep' || afterWord === 'rir'
    // "for reps", "for in reserve": the number four.
    if (t.w === 'for' && counts) return num(4)
    // "185 for to", "8 at to", "to reps", "to in reserve": the number two.
    if (
      t.w === 'to' &&
      (counts || (beforeWord !== null && (SEPARATORS.has(beforeWord) || beforeWord === 'at')))
    )
      return num(2)
    if (t.w === 'rep' || t.w === 'repetitions' || t.w === 'repetition') return word('reps')
    if (t.w === 'bw') return word('bodyweight')
    if (t.w === 'with') return word('at')
    return t
  })
}

/** Stage 2: tokens to a parse. Every token must be used, or the phrase is rejected. */
function grammar(tokens: readonly Token[]): VoiceParse | null {
  let i = 0
  const isWord = (k: number, ...names: string[]) => {
    const t = tokens[k]
    return t?.t === 'w' && names.includes(t.w)
  }
  const numberAt = (k: number) => {
    const t = tokens[k]
    return t?.t === 'num' ? t.v : null
  }
  const unitAt = (k: number): Unit | null => {
    const t = tokens[k]
    return t?.t === 'w' && Object.hasOwn(UNIT_WORDS, t.w) ? (UNIT_WORDS[t.w] as Unit) : null
  }

  /** "2 in reserve", "RIR 2", "2 left", "to failure". */
  const rir = (): number | null | undefined => {
    if (isWord(i, 'failure')) {
      i += 1
      return 0
    }
    if (numberAt(i) !== null && isWord(i + 1, 'rir', 'left')) {
      const value = numberAt(i) as number
      i += 2
      return value
    }
    if (isWord(i, 'rir') && numberAt(i + 1) !== null) {
      const value = numberAt(i + 1) as number
      i += 2
      return value
    }
    return undefined
  }
  const reps = (): number | null => {
    const value = numberAt(i)
    if (value === null) return null
    i += 1
    if (isWord(i, 'reps')) i += 1
    return value
  }
  const load = (): VoiceLoad | 'bodyweight' | null => {
    if (isWord(i, 'bodyweight')) {
      i += 1
      return 'bodyweight'
    }
    const value = numberAt(i)
    if (value === null) return null
    i += 1
    let unit = unitAt(i)
    if (unit !== null) i += 1
    let each = false
    if (isWord(i, 'each')) {
      each = true
      i += 1
      // "70 each pounds" is not said, but "70 each side pounds" is harmless to accept.
      if (unit === null) {
        unit = unitAt(i)
        if (unit !== null) i += 1
      }
    }
    return { value, unit, each }
  }
  const done = () => i === tokens.length
  const tail = (): number | null | false => {
    // "185 for 8 with 2 in reserve".
    if (isWord(i, 'at') && !done()) i += 1
    const said = rir()
    if (!done()) return false
    return said === undefined ? null : said
  }

  if (tokens[0]?.t === 'w' && SAME.has(tokens[0].w)) {
    while (tokens[i]?.t === 'w' && SAME.has((tokens[i] as { w: string }).w)) i += 1
    let said: number | null = null
    if (isWord(i, 'for', 'x')) {
      i += 1
      said = reps()
      if (said === null) return null
    }
    const end = tail()
    return end === false ? null : { kind: 'same', reps: said, rir: end }
  }

  if (tokens[0]?.t === 'w' && (UP.has(tokens[0].w) || DOWN.has(tokens[0].w))) {
    const sign = UP.has(tokens[0].w) ? 1 : -1
    i = 1
    const amount = numberAt(i)
    if (amount === null) return null
    i += 1
    const unit = unitAt(i)
    if (unit !== null) i += 1
    let said: number | null = null
    if (isWord(i, 'for', 'x')) {
      i += 1
      said = reps()
      if (said === null) return null
    }
    const end = tail()
    return end === false
      ? null
      : { kind: 'adjust', delta: sign * amount, unit, reps: said, rir: end }
  }

  const attempts: (() => VoiceParse | null)[] = [
    // "185 for 8", "70 each for 10", "bodyweight for 12", and "185 4 8" for a misheard "for".
    () => {
      const said = load()
      if (said === null) return null
      const next = tokens[i]
      const separator = next?.t === 'w' && SEPARATORS.has(next.w) ? next.w : null
      if (separator !== null) i += 1
      else if (numberAt(i) === 4 && numberAt(i + 1) !== null && said !== 'bodyweight') i += 1
      else return null
      // "5 by 5" and "3 x 10" are how sets and reps are said. Only "for" makes a small bare
      // number a weight; with "by", "x" or "times" it needs a unit or "each" to be one.
      if (
        separator !== null &&
        separator !== 'for' &&
        said !== 'bodyweight' &&
        said.unit === null &&
        !said.each &&
        Number.isInteger(said.value) &&
        said.value <= MAX_SETS_SAID
      )
        return null
      const count = reps()
      if (count === null) return null
      // "12 x 60": twelve reps at 60, or 12 for sixty reps? A bare whole number before a larger
      // one could be either, so it is not guessed. "60 for 12" and "12 at 60" say which.
      if (
        separator !== null &&
        separator !== 'for' &&
        said !== 'bodyweight' &&
        said.unit === null &&
        !said.each &&
        Number.isInteger(said.value) &&
        count > said.value
      )
        return null
      const end = tail()
      return end === false ? null : { kind: 'set', load: said, reps: count, rir: end }
    },
    // "8 at 185", "8 reps at 70 each".
    () => {
      const count = reps()
      if (count === null || !isWord(i, 'at')) return null
      i += 1
      const said = load()
      if (said === null) return null
      const end = tail()
      return end === false ? null : { kind: 'set', load: said, reps: count, rir: end }
    },
    // "8 reps", "8 reps 2 in reserve": reps only.
    () => {
      const count = numberAt(i)
      if (count === null || !isWord(i + 1, 'reps')) return null
      i += 2
      const end = tail()
      return end === false ? null : { kind: 'set', load: null, reps: count, rir: end }
    },
    // "185 pounds", "70 each", "bodyweight": a load only, when a unit or "each" marks it as one.
    () => {
      const said = load()
      if (said === null) return null
      if (said !== 'bodyweight' && said.unit === null && !said.each) return null
      const end = tail()
      return end === false ? null : { kind: 'set', load: said, reps: null, rir: end }
    },
    // "2 in reserve": effort only.
    () => {
      const said = rir()
      return said === undefined || !done()
        ? null
        : { kind: 'set', load: null, reps: null, rir: said }
    },
  ]
  for (const attempt of attempts) {
    i = 0
    const parse = attempt()
    if (parse !== null) return parse
  }
  return null
}

const wholeIn = (value: number | null, max: number, min: number) =>
  value === null || (Number.isInteger(value) && value >= min && value <= max)

function inRange(parse: VoiceParse): boolean {
  if (!wholeIn(parse.reps, MAX_REPS, 1) || !wholeIn(parse.rir, MAX_RIR, 0)) return false
  if (parse.kind === 'adjust') return parse.delta !== 0 && Math.abs(parse.delta) <= MAX_LOAD
  if (parse.kind === 'set' && parse.load !== null && parse.load !== 'bodyweight')
    return parse.load.value > 0 && parse.load.value <= MAX_LOAD
  return true
}

/** Stages 1 and 2: what was heard to a parse, or why it was rejected. */
export function parseVoice(text: string): VoiceResult {
  const tokens = normalizeVoice(text)
  if (tokens.length === 0) return { ok: false, reason: 'empty' }
  const parse = grammar(tokens)
  if (parse === null)
    // A number alone could be a load or a rep count: it is not guessed.
    return { ok: false, reason: tokens.every((t) => t.t === 'num') ? 'bare-number' : 'no-match' }
  return inRange(parse) ? { ok: true, parse } : { ok: false, reason: 'out-of-range' }
}

export interface VoiceContext {
  /** The account's unit: the unit of a load said without one. */
  unit: Unit
  /** What the open set prescribes. */
  prescribed: { load: Load | null; reps: number | null }
  /** The last completed set of this exercise in this session, for "same again" and "plus 5". */
  last: { load: Load | null; reps: number | null } | null
  loadKind: LoadKind
  /** How a load on this exercise (or its station) counts; null when not set. */
  loadMeans: LoadMeans | null
}

/** Things the confirm card must show because the phrase left them open. Never a silent guess. */
export type VoiceFlag =
  /** "each" was said on an exercise whose load is logged as the total. The number is kept as said. */
  | 'each-on-total'
  /** A load was said for a bodyweight exercise, or "bodyweight" for a loaded one. */
  | 'bodyweight-mismatch'
  /** Reps were not said and come from the prescription or the last set. */
  | 'reps-assumed'
  /** The load was not said and comes from the prescription or the last set. */
  | 'load-assumed'

export type VoiceResolution =
  | {
      ok: true
      /** What Done would save, in the shape the set editor writes. `rir` only when it was said. */
      entry: { load: Load | null; reps: number | null; rir?: number }
      flags: VoiceFlag[]
    }
  | { ok: false; reason: 'no-last-set' | 'no-base-load' | 'below-zero' }

const round2 = (value: number) => Math.round(value * 100) / 100

/** Stage 3: a parse and the set's context to the values a set would be saved with. */
export function resolveVoice(parse: VoiceParse, ctx: VoiceContext): VoiceResolution {
  const flags: VoiceFlag[] = []
  const withRir = (entry: { load: Load | null; reps: number | null }) =>
    parse.rir === null ? entry : { ...entry, rir: parse.rir }

  if (parse.kind === 'same') {
    if (ctx.last === null) return { ok: false, reason: 'no-last-set' }
    return {
      ok: true,
      entry: withRir({ load: ctx.last.load, reps: parse.reps ?? ctx.last.reps }),
      flags,
    }
  }

  if (parse.kind === 'adjust') {
    const base = ctx.last?.load ?? ctx.prescribed.load
    if (base === null) return { ok: false, reason: 'no-base-load' }
    // The step is in the unit said, or the account's; the load keeps its own unit.
    const step = convert(parse.delta, parse.unit ?? ctx.unit, base.unit)
    const value = round2(base.value + step)
    if (!(value > 0)) return { ok: false, reason: 'below-zero' }
    const reps = parse.reps ?? ctx.last?.reps ?? ctx.prescribed.reps
    if (parse.reps === null) flags.push('reps-assumed')
    return { ok: true, entry: withRir({ load: { value, unit: base.unit }, reps }), flags }
  }

  let load: Load | null
  if (parse.load === null) {
    load = ctx.prescribed.load ?? ctx.last?.load ?? null
    if (ctx.loadKind !== 'bodyweight') flags.push('load-assumed')
  } else if (parse.load === 'bodyweight') {
    load = null
    if (ctx.loadKind !== 'bodyweight') flags.push('bodyweight-mismatch')
  } else {
    load = { value: parse.load.value, unit: parse.load.unit ?? ctx.unit }
    if (ctx.loadKind === 'bodyweight') flags.push('bodyweight-mismatch')
    if (parse.load.each && ctx.loadMeans === 'total') flags.push('each-on-total')
  }
  const reps = parse.reps ?? ctx.prescribed.reps ?? ctx.last?.reps ?? null
  if (parse.reps === null) flags.push('reps-assumed')
  return { ok: true, entry: withRir({ load, reps }), flags }
}

/** How one field utterance ended, for the kill criterion. Transcripts are never kept. */
export type VoiceOutcome =
  /** Parsed and saved exactly as heard. */
  | 'exact'
  /** Saved after one fix by tap. */
  | 'one-fix'
  /** Saved after more than one fix. */
  | 'many-fixes'
  /** Did not parse, or was thrown away. */
  | 'rejected'

export const VOICE_MIN_UTTERANCES = 100
export const VOICE_MIN_EXACT = 0.9
export const VOICE_MAX_MANY_FIXES = 0.05

export interface VoiceTally {
  total: number
  exact: number
  manyFixes: number
  exactRate: number | null
  manyFixRate: number | null
  /**
   * The kill criterion [Part A 8, note 11]: drop voice if fewer than 90% of at least 100 field
   * utterances parse exactly, or more than 5% need more than one correction. `collecting` until
   * 100 are in.
   */
  verdict: 'collecting' | 'keep' | 'drop'
}

export function voiceTally(counts: Readonly<Record<VoiceOutcome, number>>): VoiceTally {
  const total = counts.exact + counts['one-fix'] + counts['many-fixes'] + counts.rejected
  const exactRate = total === 0 ? null : counts.exact / total
  const manyFixRate = total === 0 ? null : counts['many-fixes'] / total
  return {
    total,
    exact: counts.exact,
    manyFixes: counts['many-fixes'],
    exactRate,
    manyFixRate,
    verdict:
      total < VOICE_MIN_UTTERANCES || exactRate === null || manyFixRate === null
        ? 'collecting'
        : exactRate < VOICE_MIN_EXACT || manyFixRate > VOICE_MAX_MANY_FIXES
          ? 'drop'
          : 'keep',
  }
}
