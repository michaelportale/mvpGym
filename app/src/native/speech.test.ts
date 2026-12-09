import { describe, expect, it } from 'vitest'
import { createSpeech, type NativeSpeech } from './speech.ts'

function fake(over: Partial<NativeSpeech> = {}) {
  const log: string[] = []
  const listeners = { result: 0, error: 0, end: 0 }
  let result: (text: string | null, final: boolean) => void = () => {}
  let error: (code: string) => void = () => {}
  let end: () => void = () => {}
  const on = (name: keyof typeof listeners) => {
    listeners[name] += 1
    return () => {
      listeners[name] -= 1
    }
  }
  const native: NativeSpeech = {
    supported: () => true,
    askMicrophone: async () => true,
    onResult: (fn) => {
      result = fn
      return on('result')
    },
    onError: (fn) => {
      error = fn
      return on('error')
    },
    onEnd: (fn) => {
      end = fn
      return on('end')
    },
    start: () => void log.push('start'),
    stop: () => void log.push('stop'),
    ...over,
  }
  const heard: string[] = []
  const ended: boolean[] = []
  const handlers = {
    onHeard: (text: string) => void heard.push(text),
    onEnd: (broke: boolean) => void ended.push(broke),
  }
  return {
    log,
    listeners,
    heard,
    ended,
    handlers,
    speech: createSpeech(async () => native),
    say: (text: string | null, final: boolean) => result(text, final),
    fail: (code: string) => error(code),
    end: () => end(),
  }
}

describe('speech port (step 9b)', () => {
  it('never starts where the phone cannot recognise on the device', async () => {
    const f = fake({ supported: () => false })
    expect(await f.speech.start(f.handlers)).toBe('unsupported')
    expect(f.log).toEqual([])
    // A build without the native module is the same: voice is off, nothing crashes.
    expect(await createSpeech(async () => null).start(f.handlers)).toBe('unsupported')
  })

  it('does not start without the microphone', async () => {
    const f = fake({ askMicrophone: async () => false })
    expect(await f.speech.start(f.handlers)).toBe('denied')
    expect(f.log).toEqual([])
    expect(f.listeners).toEqual({ result: 0, error: 0, end: 0 })
  })

  it('passes on the final transcript only, then ends once and lets go of its listeners', async () => {
    const f = fake()
    expect(await f.speech.start(f.handlers)).toBe('started')
    f.say('185', false)
    f.say('185 for 8', true)
    f.end()
    expect(f.heard).toEqual(['185 for 8'])
    expect(f.ended).toEqual([false])
    expect(f.listeners).toEqual({ result: 0, error: 0, end: 0 })
  })

  it('tells a quiet microphone from a recogniser that broke', async () => {
    const quiet = fake()
    await quiet.speech.start(quiet.handlers)
    quiet.fail('no-speech')
    quiet.end()
    expect(quiet.ended).toEqual([false])

    for (const code of ['service-not-allowed', 'not-allowed', 'audio-capture', 'interrupted']) {
      const broken = fake()
      await broken.speech.start(broken.handlers)
      broken.fail(code)
      broken.end()
      expect(broken.ended, code).toEqual([true])
    }
  })

  it('a start that throws leaves no listener behind to fire on a later session', async () => {
    const f = fake({
      start: () => {
        throw new Error('native')
      },
    })
    expect(await f.speech.start(f.handlers)).toBe('failed')
    expect(f.listeners).toEqual({ result: 0, error: 0, end: 0 })
  })

  it('stop is safe when nothing is running', () => {
    const f = fake({
      stop: () => {
        throw new Error('not running')
      },
    })
    expect(() => f.speech.stop()).not.toThrow()
  })
})
