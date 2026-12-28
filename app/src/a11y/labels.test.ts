import { describe, expect, it } from 'vitest'
import {
  doneLabel,
  durationLabel,
  elapsedLabel,
  exerciseStillsLabel,
  friendCodeLabel,
  listRowLabel,
  loadStepLabel,
  loadWords,
  movedAnnouncement,
  moveLabel,
  moveRefusedAnnouncement,
  NOT_SET,
  performanceLabel,
  pyramidLoadLabel,
  repsWords,
  restLabel,
  rirChipLabel,
  rirWords,
  setRowLabel,
  setsWords,
  speakable,
  warmupLabel,
  weekDayLabel,
} from './labels.ts'

describe('a11y labels', () => {
  it('set row label reads load unit and reps in words', () => {
    expect(
      setRowLabel({
        index: 2,
        load: { value: 75, unit: 'lb' },
        basis: 'total',
        reps: 8,
        state: 'done',
      }),
    ).toBe('Set 2, 75 pounds total, 8 reps, done')
    expect(
      setRowLabel({
        index: 1,
        load: { value: 102.5, unit: 'kg' },
        basis: null,
        reps: 1,
        state: 'active',
        previous: { load: { value: 100, unit: 'kg' }, basis: null, reps: 3 },
      }),
    ).toBe('Set 1, 102.5 kilograms, 1 rep, current, previous 100 kilograms, 3 reps')
  })

  it('a week row reads as one stop: date, workout, exercises, then its states', () => {
    const day = { date: 'Wednesday 30 December', name: 'Pull', exercises: '5 exercises' }
    const off = { today: false, done: false, changed: false }
    expect(weekDayLabel({ ...day, ...off, today: true })).toBe(
      'Wednesday 30 December, Pull, 5 exercises, today',
    )
    expect(weekDayLabel({ ...day, today: true, done: true, changed: true })).toBe(
      'Wednesday 30 December, Pull, 5 exercises, today, done, changed',
    )
    expect(weekDayLabel({ ...day, ...off, name: 'Rest', exercises: null })).toBe(
      'Wednesday 30 December, Rest',
    )
  })

  it('planned sets read as words', () => {
    const flat = { targetSets: 3, reps: { min: 8, max: 12 } }
    expect(setsWords(flat)).toBe('3 sets of 8 to 12 reps')
    expect(setsWords({ targetSets: 1, reps: { min: 5, max: 5 } })).toBe('1 set of 5 reps')
    const pyramid = [{ reps: 12 }, { reps: 8 }, { reps: null }]
    expect(setsWords({ ...flat, pyramid })).toBe('3 sets of 12, 8, max reps')
  })

  it('empty reps reads not set', () => {
    expect(NOT_SET).toBe('not set')
    expect(repsWords(null)).toBe('reps not set')
    expect(loadWords(null, null)).toBe('weight not set')
    expect(setRowLabel({ index: 3, load: null, basis: null, reps: null, state: 'pending' })).toBe(
      'Set 3, weight not set, reps not set, to do',
    )
  })

  it('per-hand dumbbell load reads each', () => {
    expect(loadWords({ value: 30, unit: 'lb' }, 'each')).toBe('30 pounds each')
    expect(loadWords({ value: 1, unit: 'kg' }, 'each')).toBe('1 kilogram each')
  })

  it('reorder label names the exercise and direction', () => {
    expect(moveLabel('Squat', 'up')).toBe('Move Squat up')
    expect(moveLabel('Bench press', 'down')).toBe('Move Bench press down')
  })

  it('move announcement states new position', () => {
    expect(movedAnnouncement('Bench press', 2)).toBe('Bench press moved to position 2')
    expect(moveRefusedAnnouncement('Squat', 'up')).toBe('Squat is already first')
    expect(moveRefusedAnnouncement('Squat', 'down')).toBe('Squat is already last')
  })

  it('a warm-up row reads as a warm-up, and a logged RIR is read in words', () => {
    expect(
      setRowLabel({
        index: 1,
        load: { value: 40, unit: 'kg' },
        basis: null,
        reps: 6,
        state: 'pending',
        warmup: true,
      }),
    ).toBe('Warm-up 1, 40 kilograms, 6 reps, to do')
    expect(
      setRowLabel({
        index: 2,
        load: { value: 100, unit: 'kg' },
        basis: null,
        reps: 5,
        state: 'done',
        rir: 2,
      }),
    ).toBe('Set 2, 100 kilograms, 5 reps, done, 2 reps in reserve')
    expect(rirWords(1)).toBe('1 rep in reserve')
    expect(rirWords(5)).toBe('5 or more reps in reserve')
  })

  it('a drop, burst or side row names itself after its set', () => {
    expect(
      setRowLabel({
        index: 2,
        load: { value: 30, unit: 'kg' },
        basis: null,
        reps: 8,
        state: 'pending',
        child: { kind: 'drop', index: 1 },
      }),
    ).toBe('Set 2, drop 1, 30 kilograms, 8 reps, to do')
    expect(
      setRowLabel({
        index: 1,
        load: { value: 20, unit: 'lb' },
        basis: 'each',
        reps: 8,
        state: 'active',
        side: 'right',
      }),
    ).toBe('Set 1, right side, 20 pounds each, 8 reps, current')
  })

  it('rest reads minutes and seconds in words, or that it is done or paused', () => {
    expect(restLabel('running', 83_000)).toBe('Rest, 1 minute 23 seconds left')
    expect(restLabel('running', 60_000)).toBe('Rest, 1 minute left')
    expect(restLabel('paused', 9_500)).toBe('Rest paused, 10 seconds left')
    expect(restLabel('over', 0)).toBe('Rest done')
  })

  it('RIR chips name the value and the selection', () => {
    expect(rirChipLabel(0)).toBe('0 reps in reserve')
    expect(rirChipLabel('5+')).toBe('5 or more reps in reserve')
  })

  it('pyramid set weight label names the set, unit in words and that it is optional', () => {
    expect(pyramidLoadLabel(1, 'kg')).toBe('Set 2 weight in kilograms, optional')
    expect(pyramidLoadLabel(0, 'lb')).toBe('Set 1 weight in pounds, optional')
  })

  it('exercise stills name the exercise and which position shows', () => {
    expect(exerciseStillsLabel('Barbell Curl', 0)).toBe(
      'Barbell Curl, photos of the start and end positions, showing the start',
    )
    expect(exerciseStillsLabel('Barbell Curl', 1)).toBe(
      'Barbell Curl, photos of the start and end positions, showing the end',
    )
  })

  it('a friend code is spelled out one character at a time, without the dash', () => {
    expect(friendCodeLabel('AB0DE-12345')).toBe('Code A B 0 D E, 1 2 3 4 5')
  })

  it('keypad load chips read the change in words', () => {
    expect(loadStepLabel(-1, 2.5, 'kg')).toBe('Minus 2.5 kilograms')
    expect(loadStepLabel(2, 10, 'lb')).toBe('Plus 10 pounds')
    expect(loadStepLabel(1, 1, 'kg')).toBe('Plus 1 kilogram')
  })

  it('the one-tap Done button reads what it logs in words', () => {
    expect(doneLabel({ load: { value: 100, unit: 'kg' }, basis: null, reps: 8 })).toBe(
      'Done, 100 kilograms, 8 reps',
    )
    expect(
      doneLabel({ load: { value: 20, unit: 'lb' }, basis: 'each', reps: 1, side: 'left' }),
    ).toBe('Done, left side, 20 pounds each, 1 rep')
  })

  it('the warm-up ramp reads each set in words', () => {
    expect(
      warmupLabel([
        { load: { value: 40, unit: 'kg' }, reps: 5 },
        { load: { value: 60, unit: 'kg' }, reps: 3 },
      ]),
    ).toBe('Warm up first: 40 kilograms for 5 reps, then 60 kilograms for 3 reps')
  })

  it('elapsed time reads hours, minutes and seconds in words', () => {
    expect(elapsedLabel(245_000)).toBe('Elapsed 4 minutes 5 seconds')
    expect(elapsedLabel(3_725_000)).toBe('Elapsed 1 hour 2 minutes 5 seconds')
    expect(elapsedLabel(0)).toBe('Elapsed 0 seconds')
  })

  it('durations and a logged load read in words', () => {
    expect(durationLabel(3_723_000)).toBe('1 hour 2 minutes 3 seconds')
    expect(durationLabel(3_600_000)).toBe('1 hour')
    expect(performanceLabel({ value: 100, unit: 'kg' }, null, 5)).toBe('100 kilograms, 5 reps')
    expect(performanceLabel({ value: 20, unit: 'lb' }, 'each', 1)).toBe('20 pounds each, 1 rep')
  })

  it('a list row is one stop: title, detail, value, with spoken forms in place of the shown ones', () => {
    expect(listRowLabel({ title: 'Sets done', value: '12' })).toBe('Sets done, 12')
    expect(
      listRowLabel({
        title: 'Bench Press',
        detail: 'Heaviest',
        value: '100 kg × 5',
        valueLabel: '100 kilograms, 5 reps',
      }),
    ).toBe('Bench Press, Heaviest, 100 kilograms, 5 reps')
    // A dot separator in the shown detail reads as a pause.
    expect(listRowLabel({ title: 'Push', detail: '1 Dec · 5 sets' })).toBe('Push, 1 Dec, 5 sets')
    expect(
      listRowLabel({
        title: 'Push',
        detail: '1 h · 1050 kg',
        detailLabel: '1 hour, 1050 kilograms',
      }),
    ).toBe('Push, 1 hour, 1050 kilograms')
  })

  it('shown figures read as words when a row has no spoken form of its own', () => {
    expect(speakable('100 kg × 5')).toBe('100 kilograms, 5 reps')
    expect(speakable('1 kg × 1')).toBe('1 kilogram, 1 rep')
    expect(speakable('22.5 lb each × 8')).toBe('22.5 pounds each, 8 reps')
    expect(speakable('1 h 5 min · 12 working sets · 3400 kg')).toBe(
      '1 hour 5 minutes, 12 working sets, 3400 kilograms',
    )
    expect(speakable('45 min')).toBe('45 minutes')
    // Words and times of day are left alone.
    expect(speakable('Push day, 21:47')).toBe('Push day, 21:47')
    expect(listRowLabel({ title: 'Best set', value: '80 kg × 3' })).toBe(
      'Best set, 80 kilograms, 3 reps',
    )
  })
})
