import { expect, it } from 'vitest'
import { createAuth } from './auth.ts'
import { openDatabase } from './db.ts'
import { createTokens } from './tokens.ts'

it('making and revoking tokens in a loop stops at 100 a day', async () => {
  const db = openDatabase(':memory:')
  let time = Date.UTC(2026, 11, 1, 12)
  const auth = createAuth(db, () => time)
  const { userId } = await auth.provision({
    login: 'alice',
    displayName: 'Alice',
    password: 'long enough private password',
  })
  const actor = auth.authenticate(auth.issueSession(userId, 'Phone').token)
  const tokens = createTokens(db, () => time)
  const cycle = () => {
    const { id } = tokens.create(actor, {
      name: 'coach',
      scopes: ['training:read'],
      expiresInDays: 30,
    })
    tokens.revoke(actor, id)
  }
  for (let n = 0; n < 100; n++) cycle()
  expect(cycle).toThrow(expect.objectContaining({ status: 429 }))
  time += 24 * 60 * 60 * 1000
  expect(cycle).not.toThrow()
  db.close()
})
