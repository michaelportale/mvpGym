import { describe, expect, it } from 'vitest'
import { createMemoryStillFiles } from '../../native/stills.ts'
import { createSessionTokens } from '../../sync/session-tokens.ts'
import { createStills, stillFileName, stillUrl } from './stills-model.ts'

const ID = 'Alternate_Hammer_Curl'

describe('stills model', () => {
  it('still file names are one flat name per exercise frame', () => {
    expect(stillFileName(ID, 0)).toBe('Alternate_Hammer_Curl-0.jpg')
    expect(stillFileName(ID, 1)).toBe('Alternate_Hammer_Curl-1.jpg')
    expect(stillFileName('../secrets', 0)).toBeNull()
    expect(stillFileName(ID, 10)).toBeNull()
    expect(stillFileName(ID, -1)).toBeNull()
  })

  it('still urls address the authenticated route', () => {
    expect(stillUrl('https://gym.example.test/', ID, 1)).toBe(
      'https://gym.example.test/v1/exercise-images/Alternate_Hammer_Curl/1',
    )
    expect(stillUrl('https://gym.example.test', ID, 0)).toBe(
      'https://gym.example.test/v1/exercise-images/Alternate_Hammer_Curl/0',
    )
  })

  it('a cached still is served without a download', async () => {
    const files = createMemoryStillFiles()
    files.files.set('Alternate_Hammer_Curl-0.jpg', 'file:///cached.jpg')
    const stills = createStills(files, {
      baseUrl: () => 'https://gym.example.test',
      token: () => null,
    })
    expect(await stills.uri(ID, 0)).toBe('file:///cached.jpg')
    expect(files.requests).toEqual([])
  })

  it('a missing still downloads once with the bearer token, even when asked twice at once', async () => {
    const files = createMemoryStillFiles()
    const stills = createStills(files, {
      baseUrl: () => 'https://gym.example.test',
      token: () => 'tok',
    })
    const [a, b] = await Promise.all([stills.uri(ID, 1), stills.uri(ID, 1)])
    expect(a).toBe('file:///cache/exercise-stills/Alternate_Hammer_Curl-1.jpg')
    expect(b).toBe(a)
    expect(files.requests).toEqual([
      {
        url: 'https://gym.example.test/v1/exercise-images/Alternate_Hammer_Curl/1',
        name: 'Alternate_Hammer_Curl-1.jpg',
        headers: { authorization: 'Bearer tok' },
      },
    ])
    expect(await stills.uri(ID, 1)).toBe(a)
    expect(files.requests).toHaveLength(1)
  })

  it('no token, a bad id or a failed download gives null, and a later ask retries', async () => {
    const files = createMemoryStillFiles()
    let token: string | null = null
    const stills = createStills(files, {
      baseUrl: () => 'https://gym.example.test',
      token: () => token,
    })
    expect(await stills.uri(ID, 0)).toBeNull()
    expect(await stills.uri('../x', 0)).toBeNull()
    expect(files.requests).toEqual([])
    token = 'tok'
    files.fail = true
    expect(await stills.uri(ID, 0)).toBeNull()
    expect(files.files.size).toBe(0)
    files.fail = false
    expect(await stills.uri(ID, 0)).not.toBeNull()
    expect(files.requests).toHaveLength(2)
  })

  it('after a server change and a new sign-in no stills request to the old origin carries a token', async () => {
    const OLD = 'https://old.example.test'
    const NEW = 'https://new.example.test'
    let url = OLD
    const raw = {
      value: null as string | null,
      get: () => raw.value,
      set: (v: string | null) => {
        raw.value = v
      },
    }
    const tokens = createSessionTokens(raw, () => url, OLD)
    tokens.set('old-token')
    const files = createMemoryStillFiles()
    // One cache for the process, as the app keeps it.
    const stills = createStills(files, { baseUrl: () => url, token: tokens.tokenFor })
    // A cache that still holds the old address (the bug) must get no token either.
    const stale = createStills(files, { baseUrl: () => OLD, token: tokens.tokenFor })
    url = NEW
    tokens.set('new-token') // signed in on the new server
    await stills.uri(ID, 0)
    await stale.uri(ID, 1)
    const toOld = files.requests.filter((r) => r.url.startsWith(OLD))
    expect(toOld.filter((r) => r.headers.authorization !== undefined)).toEqual([])
    expect(files.requests.find((r) => r.url.startsWith(NEW))?.headers.authorization).toBe(
      'Bearer new-token',
    )
  })
})
