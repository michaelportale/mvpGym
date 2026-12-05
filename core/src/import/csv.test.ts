import { describe, expect, it } from 'vitest'
import { parseCsvRows, parseWorkoutCsv, resolveHeaders } from './csv.ts'

// Synthetic exports shaped like each app's CSV. No real data.
const STRONG = `Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE
2026-11-02 18:30:00,"Push Day",1h 5m,"Bench Press (Barbell)",1,60,10,0,0,"","",
2026-11-02 18:30:00,"Push Day",1h 5m,"Bench Press (Barbell)",2,80,5,0,0,"felt ""easy""","",8
2026-11-02 18:30:00,"Push Day",1h 5m,"Running",1,0,0,5,1800,"","",
`
const HEVY = `"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"
"Legs","3 Nov 2026, 07:15","3 Nov 2026, 08:20","","Squat (Barbell)","","",0,"warmup",40,8,,,
"Legs","3 Nov 2026, 07:15","3 Nov 2026, 08:20","","Squat (Barbell)","","",1,"normal",100,5,,,8.5
`
const FITNOTES = `Date,Exercise,Category,Weight (lbs),Reps,Distance,Distance Unit,Time
2026-11-04,Dumbbell Curl,Biceps,30.0,12,,,
2026-11-04,Dumbbell Curl,Biceps,30.0,10,,,
`
const GRAVL = `Workout Date;Workout;Exercise;Set;Weight;Unit;Reps;RIR
2026-11-05T17:00:00;Upper A;Lat Pulldown;1;55;kg;12;2
`

describe('parseCsvRows', () => {
  it('a quote inside an unquoted field is literal and CRLF in quotes becomes LF', () => {
    expect(parseCsvRows('a,5" bar,c\nd,"x\r\ny",f\n')).toEqual([
      ['a', '5" bar', 'c'],
      ['d', 'x\ny', 'f'],
    ])
  })

  it('handles quotes, escaped quotes, embedded commas and newlines, CRLF and a BOM', () => {
    expect(parseCsvRows('﻿a,"b,c","say ""hi""","two\nlines"\r\nx,,z\r\n')).toEqual([
      ['a', 'b,c', 'say "hi"', 'two\nlines'],
      ['x', '', 'z'],
    ])
    expect(parseCsvRows('a;b\n1;2', ';')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ])
    expect(parseCsvRows('')).toEqual([])
  })
})

describe('resolveHeaders', () => {
  it('csv header aliases resolve case and punctuation insensitively, first match wins', () => {
    const columns = resolveHeaders(['EXERCISE_NAME', 'Exercise', 'weight (KGS)', 'Date', 'reps'])
    expect(columns.exercise).toBe(0)
    expect(columns.weight).toBe(2)
    expect(columns.date).toBe(3)
    expect(columns.reps).toBe(4)
    expect(columns.weightUnit).toBe('kg')
    expect(resolveHeaders(['Weight (lbs)']).weightUnit).toBe('lb')
    expect(resolveHeaders(['Weight']).weightUnit).toBeNull()
  })
})

describe('parseWorkoutCsv', () => {
  it('strong, hevy, fitnotes and gravl sample exports parse without editing', () => {
    const strong = parseWorkoutCsv(STRONG, { app: 'strong', defaultUnit: 'kg' })
    expect(strong.sessions).toHaveLength(1)
    expect(strong.sessions[0]).toMatchObject({
      date: '2026-11-02',
      startTime: '18:30',
      endTime: null,
      name: 'Push Day',
      sourceKey: 'strong|2026-11-02|18:30|push day',
    })
    expect(strong.sessions[0]?.sets).toEqual([
      {
        exercise: 'Bench Press (Barbell)',
        kind: 'working',
        load: { value: 60, unit: 'kg' },
        reps: 10,
        rir: null,
      },
      {
        exercise: 'Bench Press (Barbell)',
        kind: 'working',
        load: { value: 80, unit: 'kg' },
        reps: 5,
        rir: null,
      },
    ])
    // The cardio row has only distance and time, which sets cannot hold.
    expect(strong.warnings).toEqual([{ row: 4, code: 'unsupported_measure' }])

    const hevy = parseWorkoutCsv(HEVY, { app: 'hevy', defaultUnit: 'lb' })
    expect(hevy.sessions[0]).toMatchObject({
      date: '2026-11-03',
      startTime: '07:15',
      endTime: '08:20',
      name: 'Legs',
    })
    expect(hevy.sessions[0]?.sets.map((s) => [s.kind, s.load, s.reps])).toEqual([
      ['warmup', { value: 40, unit: 'kg' }, 8],
      ['working', { value: 100, unit: 'kg' }, 5],
    ])
    expect(hevy.warnings).toEqual([])

    const fitnotes = parseWorkoutCsv(FITNOTES, { app: 'fitnotes', defaultUnit: 'kg' })
    expect(fitnotes.sessions[0]).toMatchObject({ date: '2026-11-04', startTime: null, name: null })
    expect(fitnotes.sessions[0]?.sets[0]).toMatchObject({
      load: { value: 30, unit: 'lb' },
      reps: 12,
    })

    const gravl = parseWorkoutCsv(GRAVL, { app: 'gravl', defaultUnit: 'lb' })
    expect(gravl.sessions[0]).toMatchObject({
      date: '2026-11-05',
      startTime: '17:00',
      name: 'Upper A',
    })
    expect(gravl.sessions[0]?.sets[0]).toMatchObject({
      exercise: 'Lat Pulldown',
      load: { value: 55, unit: 'kg' },
      reps: 12,
      rir: 2,
    })
  })

  it('warnings name the file line, past blank lines and quoted newlines', () => {
    const text = 'Date,Exercise,Weight,Reps\n\n2026-11-02,"Bench\nPress",60,5\n,Bench,60,5\n'
    const result = parseWorkoutCsv(text, { app: 'generic', defaultUnit: 'kg' })
    expect(result.warnings).toEqual([{ row: 5, code: 'missing_date' }])
  })

  it('a csv row missing date, exercise or any measure is a warning not a set', () => {
    const text = `Date,Exercise,Weight,Reps
,Bench,60,5
2026-11-02,,60,5
2026-11-02,Bench,,
not a date,Bench,60,5
2026-11-02,Bench,heavy,5
2026-11-02,Bench,60,5
`
    const result = parseWorkoutCsv(text, { app: 'generic', defaultUnit: 'kg' })
    expect(result.warnings).toEqual([
      { row: 2, code: 'missing_date' },
      { row: 3, code: 'missing_exercise' },
      { row: 4, code: 'missing_measure' },
      { row: 5, code: 'missing_date' },
      { row: 6, code: 'bad_value' },
    ])
    expect(result.sessions).toHaveLength(1)
    // The bad weight stays unknown; reps still count.
    expect(result.sessions[0]?.sets.map((s) => [s.load, s.reps])).toEqual([
      [null, 5],
      [{ value: 60, unit: 'kg' }, 5],
    ])
  })

  it('a file without an exercise or date column is one warning', () => {
    expect(parseWorkoutCsv('Foo,Bar\n1,2\n', { app: 'generic', defaultUnit: 'kg' })).toEqual({
      sessions: [],
      warnings: [{ row: 1, code: 'missing_columns' }],
    })
    expect(parseWorkoutCsv('', { app: 'generic', defaultUnit: 'kg' }).sessions).toEqual([])
  })
})
