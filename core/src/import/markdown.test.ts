import { describe, expect, it } from 'vitest'
import { parseMarkdownNote, parseMarkdownNotes, statedRir } from './markdown.ts'

// Synthetic notes shaped like a markdown training log. No real data.
const WORKOUT = `---
title: "Legs X — 2030-01-06"
type: workout
date: 2030-01-06
timezone: Europe/Berlin
session: legs-x
status: complete
data_status: partial
load_unit: kg
source_session_key: "2030-01-06-legs-x"
---

# Legs X

## Planned targets — not completed work

| Exercise / variant | Equipment / attachment | Load and units / convention | Planned sets and reps |
| --- | --- | --- | --- |
| Goblet squat | Dumbbell | 30 kg | 3x10 |

## Actual warm-ups

| Exercise | Order | Equipment / attachment | Load | Units / per-hand, per-side, or total | Actual reps | Evidence / source |
| --- | ---: | --- | ---: | --- | ---: | --- |
| Split squat | 1 | Dumbbells | 8 | kg per hand | 10 | Synthetic |
| Leg press | 1 | Machine | 40 | kg displayed setting | 12 | Synthetic |
| Empty-bar squat | 1 | Barbell | Empty bar; mass unreported | Bar itself | 8 | Synthetic |

## Actual working sets

| Exercise / variant | Set | Equipment / attachment | Load | Units / load convention | Actual reps | Effort / form, if reported | Evidence / source |
| --- | ---: | --- | ---: | --- | ---: | --- | --- |
| Leg press | 1 | Machine | 90 | kg displayed setting | 10 | User estimated 2 RIR | [[Note#A1\\|A1]] |
| Leg press | 2 | Machine | 90 | kg displayed setting | 9 | User estimated 1–2 RIR | A1 |
| Split squat | 1 | Dumbbells | 16 | kg per hand | 8 | Near failure | A2 |
| Split squat | 2 | Dumbbells | 16 | kg per hand | Unreported | Unreported | A2 |
| Leg curl | 1 | Machine | 35 | lb setting per side | About 15 | Unreported | A3 |
| Leg curl | 2 | Machine | 35 → 25 | lb setting per side | 8 + 4 | Unreported | A3 |
| Calf raise | 1 | Machine | Unreported | Total | 15 | Unreported | A4 |
| Calf raise | 2 | Machine |  | Total | 15 | Unreported | A4 |
| Back extension | 1 | Bench | BW | Bodyweight | 12 | RIR 3 | A5 |

## Next exposure — proposed

| Exercise | Proposed target | Basis and source | Proposal date |
| --- | --- | --- | --- |
| Leg press | 95 kg | Synthetic | 2030-01-06 |
`

const OLD_STYLE = `---
type: workout
date: 2030-01-08
status: complete
load_unit: lb
---

## Actual warm-ups / setup exposures

| Exercise | Load | Convention | Actual reps | Evidence / classification |
| --- | --- | --- | --- | --- |
| Row | 20 lb | Cable setting | 15 | Synthetic |

## Actual working sets / loaded exposures

| Exercise / equipment | Set | Load | Convention | Actual reps | Notes / evidence |
| --- | --- | --- | --- | --- | --- |
| Row | 1 | 50 lb | Cable setting | 12 | Synthetic |
| Curl | 1 | 12.5 lb | Per hand | 10 | Synthetic |
`

const WEIGH_INS = `---
title: "Weigh Ins"
type: measurements
status: active
---

# Weigh Ins

| Date | Local time / timezone | Weight | Units | Measurement context | Evidence / source |
| --- | --- | --- | --- | --- | --- |
| 2030-01-02 | Time unreported; Europe/Berlin | 80.4 | kg | Scale/device unreported | Synthetic |
| 2030-01-03 | 07:15; Europe/Berlin | 80.1 | kg | Scale/device unreported | Synthetic |
| 2030-01-04 | Morning; Europe/Berlin | roughly 80 | kg | Estimate | Synthetic |
| 2030-01-05 | Morning | 176 | lb | Synthetic | Synthetic |
| not a date | Morning | 80 | kg | Synthetic | Synthetic |
`

const note = (front: string) => `---\n${front}\n---\n\n## Actual working sets\n`

describe('parseMarkdownNote', () => {
  it('reads warm-ups and working sets, ignoring planned and proposed tables', () => {
    const result = parseMarkdownNote('Log - 2030-01-06 - Legs X.md', WORKOUT)
    if (result.kind !== 'workout') throw new Error(result.kind)
    const { session } = result
    expect(session).toMatchObject({
      file: 'Log - 2030-01-06 - Legs X.md',
      sourceKey: '2030-01-06-legs-x',
      date: '2030-01-06',
      startTime: null,
      endTime: null,
      name: 'Legs X',
      timezone: 'Europe/Berlin',
    })
    expect(session.sets.map((s) => s.exercise)).not.toContain('Goblet squat')
    expect(session.sets).toEqual([
      // A warm-up for a name with no working sets goes first; it is skipped (load unreported).
      // Warm-ups sit right before the first working set of the same name.
      {
        exercise: 'Leg press',
        kind: 'warmup',
        load: { value: 40, unit: 'kg' },
        reps: 12,
        rir: null,
      },
      { exercise: 'Leg press', kind: 'working', load: { value: 90, unit: 'kg' }, reps: 10, rir: 2 },
      {
        exercise: 'Leg press',
        kind: 'working',
        load: { value: 90, unit: 'kg' },
        reps: 9,
        rir: null,
      },
      {
        exercise: 'Split squat',
        kind: 'warmup',
        load: { value: 8, unit: 'kg' },
        reps: 10,
        rir: null,
        loadMeans: 'each',
      },
      {
        exercise: 'Split squat',
        kind: 'working',
        load: { value: 16, unit: 'kg' },
        reps: 8,
        rir: null,
        loadMeans: 'each',
      },
      // The lead segment of a drop set; the units column overrides the note's default unit.
      {
        exercise: 'Leg curl',
        kind: 'working',
        load: { value: 35, unit: 'lb' },
        reps: 8,
        rir: null,
        loadMeans: 'each',
      },
      { exercise: 'Back extension', kind: 'working', load: null, reps: 12, rir: 3 },
    ])
  })

  it('reports every skipped row with its line and reason, never guessing', () => {
    const result = parseMarkdownNote('w.md', WORKOUT)
    if (result.kind !== 'workout') throw new Error(result.kind)
    const lines = WORKOUT.split('\n')
    const lineOf = (needle: string) => lines.findIndex((l) => l.includes(needle)) + 1
    expect(result.skipped).toEqual([
      {
        file: 'w.md',
        line: lineOf('Empty bar'),
        reason: 'unreported_load',
        exercise: 'Empty-bar squat',
      },
      {
        file: 'w.md',
        line: lineOf('| Unreported | Unreported'),
        reason: 'unreported_reps',
        exercise: 'Split squat',
      },
      { file: 'w.md', line: lineOf('About 15'), reason: 'unclear_reps', exercise: 'Leg curl' },
      { file: 'w.md', line: lineOf('35 → 25'), reason: 'drop_segment', exercise: 'Leg curl' },
      {
        file: 'w.md',
        line: lineOf('| Unreported | Total'),
        reason: 'unreported_load',
        exercise: 'Calf raise',
      },
      {
        file: 'w.md',
        line: lineOf('|  | Total'),
        reason: 'unreported_load',
        exercise: 'Calf raise',
      },
    ])
    // The effort range names RIR but no single number, so it is reported as left out.
    expect(result.notes).toEqual([
      { file: 'w.md', line: lineOf('1–2 RIR'), field: 'rir', exercise: 'Leg press' },
    ])
  })

  it('reads the older table shape: unit in the load cell, no effort column, default name', () => {
    const result = parseMarkdownNote('dir/Log - 2030-01-08 - Pull Y.md', OLD_STYLE)
    if (result.kind !== 'workout') throw new Error(result.kind)
    expect(result.session.sourceKey).toBe('markdown|2030-01-08||Log - 2030-01-08 - Pull Y.md')
    expect(result.session.name).toBe('Pull Y')
    expect(result.session.timezone).toBeNull()
    expect(result.session.sets).toEqual([
      { exercise: 'Row', kind: 'warmup', load: { value: 20, unit: 'lb' }, reps: 15, rir: null },
      { exercise: 'Row', kind: 'working', load: { value: 50, unit: 'lb' }, reps: 12, rir: null },
      {
        exercise: 'Curl',
        kind: 'working',
        load: { value: 12.5, unit: 'lb' },
        reps: 10,
        rir: null,
        loadMeans: 'each',
      },
    ])
  })

  it('skips a row without a unit anywhere', () => {
    const text = OLD_STYLE.replace('load_unit: lb\n', '').replace('| 50 lb |', '| 50 |')
    const result = parseMarkdownNote('x.md', text)
    if (result.kind !== 'workout') throw new Error(result.kind)
    expect(result.skipped).toMatchObject([{ reason: 'unknown_unit', exercise: 'Row' }])
  })

  it('skips whole files: rest days, incomplete, bad date, no frontmatter, no sets', () => {
    const skip = (text: string) => parseMarkdownNote('f.md', text)
    expect(skip(note('type: rest-day\ndate: 2030-01-07\nstatus: complete'))).toEqual({
      kind: 'skipped',
      skipped: [{ file: 'f.md', reason: 'not_workout' }],
    })
    expect(skip(note('type: workout\ndate: 2030-01-07\nstatus: planned')).skipped).toEqual([
      { file: 'f.md', reason: 'not_complete' },
    ])
    expect(skip(note('type: workout\ndate: 2030-02-30\nstatus: complete')).skipped).toEqual([
      { file: 'f.md', reason: 'bad_date' },
    ])
    expect(skip('# Just a note\n').skipped).toEqual([{ file: 'f.md', reason: 'no_frontmatter' }])
    expect(skip(note('type: workout\ndate: 2030-01-07\nstatus: complete')).skipped).toEqual([
      { file: 'f.md', reason: 'no_sets' },
    ])
  })

  it('reads weigh-ins, keeping a stated clock time and skipping estimates', () => {
    const result = parseMarkdownNote('Weigh Ins.md', WEIGH_INS)
    if (result.kind !== 'weigh-ins') throw new Error(result.kind)
    const lines = WEIGH_INS.split('\n')
    const lineOf = (needle: string) => lines.findIndex((l) => l.includes(needle)) + 1
    expect(result.weighIns).toEqual([
      {
        file: 'Weigh Ins.md',
        line: lineOf('2030-01-02'),
        day: '2030-01-02',
        load: { value: 80.4, unit: 'kg' },
        time: null,
        timezone: 'Europe/Berlin',
      },
      {
        file: 'Weigh Ins.md',
        line: lineOf('2030-01-03'),
        day: '2030-01-03',
        load: { value: 80.1, unit: 'kg' },
        time: '07:15',
        timezone: 'Europe/Berlin',
      },
      {
        file: 'Weigh Ins.md',
        line: lineOf('2030-01-05'),
        day: '2030-01-05',
        load: { value: 176, unit: 'lb' },
        time: null,
        timezone: null,
      },
    ])
    expect(result.skipped).toEqual([
      { file: 'Weigh Ins.md', line: lineOf('roughly'), reason: 'unreported_weight' },
      { file: 'Weigh Ins.md', line: lineOf('not a date'), reason: 'bad_weigh_in_date' },
    ])
  })
})

describe('statedRir', () => {
  it('reads one stated number only', () => {
    expect(statedRir('User estimated 1 RIR.')).toBe(1)
    expect(statedRir('RIR 0')).toBe(0)
    expect(statedRir('2 RIR, then 2 RIR again')).toBe(2)
    expect(statedRir('User estimated 2–3 RIR')).toBeNull()
    expect(statedRir('1-2 RIR')).toBeNull()
    expect(statedRir('RIR 1 to 2')).toBeNull()
    expect(statedRir('1 RIR then 0 RIR')).toBeNull()
    expect(statedRir('Almost failure')).toBeNull()
    expect(statedRir('Unreported')).toBeNull()
  })

  it('refuses decimals and qualified values rather than reading part of them', () => {
    for (const text of [
      '1.5 RIR',
      'RIR 1.5',
      '<1 RIR',
      '>2 RIR',
      '≤1 RIR',
      '≥2 RIR',
      '~2 RIR',
      '2+ RIR',
      '2 RIR? unsure',
      'RIR ~2',
      'RIR <1',
      'about ?2 RIR',
    ]) {
      expect(statedRir(text), text).toBeNull()
    }
  })

  it('a refused value is reported as a rir note on its row', () => {
    const text = `${note('type: workout\ndate: 2030-01-07\nstatus: complete\nload_unit: kg')}
| Exercise | Set | Load | Actual reps | Effort |
| --- | --- | --- | --- | --- |
| Row | 1 | 50 | 10 | 1.5 RIR |
`
    const result = parseMarkdownNote('r.md', text)
    if (result.kind !== 'workout') throw new Error(result.kind)
    expect(result.session.sets[0]?.rir).toBeNull()
    expect(result.notes).toEqual([{ file: 'r.md', line: 12, field: 'rir', exercise: 'Row' }])
  })
})

describe('parseMarkdownNote edge cases', () => {
  const head = 'type: workout\ndate: 2030-01-07\nstatus: complete\nload_unit: kg'
  const table = (rows: string) => `${note(head)}
| Exercise | Set | Load | Convention | Actual reps |
| --- | --- | --- | --- | --- |
${rows}`
  const parse = (text: string, file = 'e.md') => {
    const result = parseMarkdownNote(file, text)
    if (result.kind !== 'workout') throw new Error(result.kind)
    return result
  }

  it('reads load meaning only from explicit per-hand / per-arm / per-side / each-side phrasing', () => {
    const means = (convention: string) =>
      parse(table(`| Row | 1 | 50 | ${convention} | 10 |`)).session.sets[0]?.loadMeans
    expect(means('Per hand')).toBe('each')
    expect(means('lb per arm')).toBe('each')
    expect(means('Loaded per side')).toBe('each')
    expect(means('each side')).toBe('each')
    expect(means('Total')).toBe('total')
    expect(means('Cable setting, same each set')).toBeUndefined()
    expect(means('Total of both dumbbells (25 per hand)')).toBeUndefined()
    expect(means('Cable setting')).toBeUndefined()
  })

  it('skips a row whose cell count differs from the header count', () => {
    const result = parse(table('| Row | 1 | 50 | a | b | 10 |\n| Curl | 1 | 10 | Per hand | 12 |'))
    expect(result.skipped).toEqual([
      { file: 'e.md', line: 12, reason: 'misaligned_row', exercise: 'Row' },
    ])
    expect(result.session.sets.map((s) => s.exercise)).toEqual(['Curl'])
  })

  it('cluster reps under one load are skipped with their own reason', () => {
    const result = parse(table('| Row | 1 | 50 | Total | 8 + 4 |\n| Curl | 1 | 10 | Total | 12 |'))
    expect(result.skipped).toEqual([
      { file: 'e.md', line: 12, reason: 'cluster_reps', exercise: 'Row' },
    ])
  })

  it('reads only tables directly in the Actual section, stopping at a deeper heading', () => {
    const text = `---\n${head}\n---\n
## Actual working sets

None logged.

### Planned

| Exercise | Set | Load | Actual reps |
| --- | --- | --- | --- |
| Row | 1 | 50 | 10 |
`
    expect(parseMarkdownNote('p.md', text)).toEqual({
      kind: 'skipped',
      skipped: [{ file: 'p.md', reason: 'no_sets' }],
    })
  })

  it('a note without a source key uses its file name in the fallback key', () => {
    const am = parse(table('| Row | 1 | 50 | Total | 10 |'), 'dir/Log - 2030-01-07 - AM.md')
    const pm = parse(table('| Row | 1 | 50 | Total | 10 |'), 'dir/Log - 2030-01-07 - PM.md')
    expect(am.session.sourceKey).not.toBe(pm.session.sourceKey)
    expect(am.session.sourceKey).toBe('markdown|2030-01-07||Log - 2030-01-07 - AM.md')
  })

  it('weigh-ins go through the app rule: rounded to 0.1, at most 1000 lb', () => {
    const text = `---\ntype: measurements\n---\n
| Date | Local time / timezone | Weight | Units |
| --- | --- | --- | --- |
| 2030-01-02 | 07:00 | 80.44 | kg |
| 2030-01-03 | 07:00 | 1800 | lb |
`
    const result = parseMarkdownNote('w.md', text)
    if (result.kind !== 'weigh-ins') throw new Error(result.kind)
    expect(result.weighIns.map((w) => w.load)).toEqual([{ value: 80.4, unit: 'kg' }])
    expect(result.skipped).toEqual([{ file: 'w.md', line: 8, reason: 'out_of_range' }])
  })
})

describe('parseMarkdownNotes', () => {
  it('collects sessions and weigh-ins, skipping repeated source keys and days', () => {
    const result = parseMarkdownNotes([
      { file: 'a.md', text: WORKOUT },
      { file: 'b.md', text: WORKOUT },
      { file: 'rest.md', text: note('type: rest-day\ndate: 2030-01-07\nstatus: complete') },
      { file: 'w1.md', text: WEIGH_INS },
      { file: 'w2.md', text: WEIGH_INS },
    ])
    expect(result.sessions.map((s) => s.file)).toEqual(['a.md'])
    expect(result.weighIns.map((w) => `${w.file} ${w.day}`)).toEqual([
      'w1.md 2030-01-02',
      'w1.md 2030-01-03',
      'w1.md 2030-01-05',
    ])
    const reasons = result.skipped.map((s) => `${s.file} ${s.reason}`)
    expect(reasons).toContain('b.md duplicate_session')
    expect(reasons).toContain('rest.md not_workout')
    expect(reasons.filter((r) => r === 'w2.md duplicate_session')).toHaveLength(3)
    expect(result.notes).toHaveLength(2)
  })
})
