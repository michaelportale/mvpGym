import { createMemoryReplicaStorage, type FetchLike } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { createEngineHost, type TokenStore } from '../../sync/engine-host.ts'
import { createSessionTokens, originOf } from '../../sync/session-tokens.ts'
import type { ServerCheck } from '../diagnostics/diagnostics-model.ts'
import { changeServer } from './server-change.ts'

const OLD = 'https://old.example.ts.net'
const NEW = 'https://new.example.ts.net'
const reachable: ServerCheck = { kind: 'reachable', version: '1', latencyMs: 5 }

function memory(): TokenStore & { value: string | null } {
  const s = {
    value: null as string | null,
    get: () => s.value,
    set: (v: string | null) => {
      s.value = v
    },
  }
  return s
}

describe('server address change (D23, F15)', () => {
  it('changing server url signs out and rebinds', async () => {
    const steps: string[] = []
    const result = await changeServer({
      typed: `${NEW}/`,
      current: OLD,
      pending: 0,
      check: async (url) => {
        steps.push(`check ${url}`)
        return reachable
      },
      confirmPending: async () => true,
      signOut: () => steps.push('signOut'),
      apply: (url) => steps.push(`apply ${url}`),
    })
    expect(result).toEqual({ kind: 'changed', url: NEW })
    // Checked first (no sign-in needed), signed out before the new address is used.
    expect(steps).toEqual([`check ${NEW}`, 'signOut', `apply ${NEW}`])
  })

  it('an address that cannot be saved after sign-out says so, not that the check failed', async () => {
    const steps: string[] = []
    const result = await changeServer({
      typed: NEW,
      current: OLD,
      pending: 0,
      check: async () => reachable,
      confirmPending: async () => true,
      signOut: () => steps.push('signOut'),
      apply: () => {
        throw new Error('storage full')
      },
    })
    expect(result).toEqual({
      kind: 'refused',
      reason: 'Signed out; the address could not be saved.',
    })
    expect(steps).toEqual(['signOut'])
  })

  it('an unreachable or unhealthy address is never saved and nothing is signed out', async () => {
    for (const check of [{ kind: 'unreachable' }, { kind: 'unhealthy' }] as ServerCheck[]) {
      const steps: string[] = []
      const result = await changeServer({
        typed: NEW,
        current: OLD,
        pending: 0,
        check: async () => check,
        confirmPending: async () => true,
        signOut: () => steps.push('signOut'),
        apply: () => steps.push('apply'),
      })
      expect(result.kind).toBe('refused')
      expect(steps).toEqual([])
    }
  })

  it('with pending work the change needs confirmation; the same address changes nothing', async () => {
    const steps: string[] = []
    const base = {
      current: OLD,
      check: async () => reachable,
      signOut: () => steps.push('signOut'),
      apply: () => steps.push('apply'),
    }
    const cancelled = await changeServer({
      ...base,
      typed: NEW,
      pending: 2,
      confirmPending: async () => false,
    })
    expect(cancelled).toEqual({ kind: 'cancelled' })
    expect(
      await changeServer({
        ...base,
        typed: `${OLD}/`,
        pending: 0,
        confirmPending: async () => true,
      }),
    ).toEqual({ kind: 'unchanged' })
    expect(steps).toEqual([])
  })

  it('plain http is refused except for loopback and private network hosts', async () => {
    const refused = ['http://gym.example.com', 'http://example.ts.net', 'http://8.8.8.8:3000']
    const allowed = [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
      'http://192.168.1.20:3000',
      'http://10.0.0.5',
      'http://172.20.1.1',
      'http://100.101.102.103:3000',
      'http://mac-mini.local:3000',
    ]
    for (const typed of [...refused, ...allowed]) {
      let checked = false
      const result = await changeServer({
        typed,
        current: OLD,
        pending: 0,
        check: async () => {
          checked = true
          return reachable
        },
        confirmPending: async () => true,
        signOut: () => {},
        apply: () => {},
      })
      expect(result.kind, typed).toBe(refused.includes(typed) ? 'refused' : 'changed')
      expect(checked, typed).toBe(!refused.includes(typed))
    }
  })

  it('a token is never attached to a request to a new origin', async () => {
    let url = OLD
    const raw = memory()
    const tokens = createSessionTokens(raw, () => url, OLD)
    tokens.set('session-secret')
    expect(raw.value).toContain(originOf(OLD))
    const calls: { url: string; auth: string | undefined }[] = []
    const fetch: FetchLike = async (u, init) => {
      calls.push({ url: u, auth: init.headers.authorization })
      return { status: 503, json: async () => ({}) }
    }
    const storage = createMemoryReplicaStorage()
    storage.setUserId('user-a')
    const timers: (() => void)[] = []
    const host = createEngineHost({
      storage,
      baseUrl: () => url,
      tokenStore: tokens,
      fetch,
      now: () => 0,
      random: () => new Uint8Array(10),
      setTimer: (fn) => timers.push(fn),
    })
    // The address changes without a sign-out (e.g. a stale keychain from an older build).
    url = NEW
    expect(tokens.get()).toBeNull()
    expect(host.status().state).toBe('signed_out')
    await host.syncNow()
    for (const fn of timers.splice(0)) fn()
    expect(calls.filter((c) => c.url.startsWith(NEW) && c.auth !== undefined)).toEqual([])
    expect(calls.filter((c) => c.auth !== undefined)).toEqual([])
    // A legacy bare token belongs to the build's own address only.
    raw.value = 'session-secret'
    url = OLD
    expect(tokens.get()).toBe('session-secret')
    url = NEW
    expect(tokens.get()).toBeNull()
  })
})
