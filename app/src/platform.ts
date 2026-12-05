// Native wiring only: nothing here runs under Vitest.
import type { FetchLike } from '@gym-next/core'
import Constants from 'expo-constants'
import { deleteItemAsync, getItem, setItem } from 'expo-secure-store'
import { serverUrlFrom } from './config.ts'
import { randomBytes } from './random.ts'
import { openExpoSqlDb } from './storage/expo-sql-db.ts'
import { createSqliteReplica } from './storage/sqlite-replica.ts'
import { createEngineHost, type EngineHost, type TokenStore } from './sync/engine-host.ts'

const TOKEN_KEY = 'session_token'

/** The session token in the keychain. Reads are served from memory so a sign-out takes effect at once. */
function secureTokenStore(): TokenStore {
  let token = getItem(TOKEN_KEY)
  return {
    get: () => token,
    set(next) {
      token = next
      if (next === null) void deleteItemAsync(TOKEN_KEY)
      else setItem(TOKEN_KEY, next)
    },
  }
}

const fetchLike: FetchLike = (url, init) => fetch(url, init)

export function createAppHost(): EngineHost {
  return createEngineHost({
    storage: createSqliteReplica(openExpoSqlDb('mvpgym.db')),
    baseUrl: serverUrlFrom(Constants.expoConfig?.extra),
    tokenStore: secureTokenStore(),
    fetch: fetchLike,
    now: () => Date.now(),
    random: () => randomBytes(10),
    setTimer: (fn, ms) => setTimeout(fn, ms),
  })
}
