import { describe, expect, it } from 'vitest'
import { type AgentChange, agentBanner, fetchAgentChanges } from './agent-model.ts'

const change = (seq: number, over: Partial<AgentChange> = {}): AgentChange => ({
  id: `m${seq}`,
  name: 'updateRoutineItem',
  tokenName: 'Coach',
  appliedSeq: seq,
  revertedAt: null,
  ...over,
})

describe('agent-change banner (read-only)', () => {
  it('counts unseen, unreverted agent changes and names the agent', () => {
    const changes = [
      change(9),
      change(8, { revertedAt: '2026-12-05T10:00:00Z' }),
      change(7),
      change(3),
    ]
    expect(agentBanner(changes, 5)).toEqual({
      text: 'Coach changed 2 things since you last looked.',
      latestSeq: 9,
    })
    expect(agentBanner([change(9, { tokenName: null })], 0)?.text).toBe(
      'An agent changed 1 thing since you last looked.',
    )
    expect(agentBanner([change(9, { tokenName: 'B' }), change(8)], 0)?.text).toBe(
      'Agents changed 2 things since you last looked.',
    )
    expect(agentBanner(changes, 9)).toBeNull()
    expect(agentBanner([], 0)).toBeNull()
  })

  it('leaves out proposals, which change nothing, and the approvals the owner made', () => {
    const proposed = change(9, { name: 'proposeChange' })
    const approved = change(10, { name: 'decideProposal', tokenName: null })
    expect(agentBanner([approved, proposed], 0)).toBeNull()
    expect(agentBanner([approved, proposed, change(7)], 0)).toEqual({
      text: 'Coach changed 1 thing since you last looked.',
      latestSeq: 7,
    })
  })

  it('reads the change feed with the session token and reports offline as null', async () => {
    const calls: { url: string; auth: string | undefined }[] = []
    const ok = await fetchAgentChanges({
      baseUrl: () => 'https://gym.example',
      token: () => 'tok',
      fetch: async (url, init) => {
        calls.push({ url, auth: (init?.headers as Record<string, string>)?.authorization })
        return new Response(JSON.stringify({ mutations: [{ ...change(4), args: {}, rows: [] }] }), {
          status: 200,
        })
      },
    })
    expect(ok).toEqual([change(4)])
    expect(calls).toEqual([
      { url: 'https://gym.example/v1/agent-mutations?limit=50', auth: 'Bearer tok' },
    ])
    const offline = await fetchAgentChanges({
      baseUrl: () => 'https://gym.example',
      token: () => 'tok',
      fetch: async () => {
        throw new TypeError('network')
      },
    })
    expect(offline).toBeNull()
    expect(
      await fetchAgentChanges({
        baseUrl: () => 'x',
        token: () => null,
        fetch: async () => new Response(),
      }),
    ).toBeNull()
  })

  it('asks for the token for the exact request address and sends none when refused', async () => {
    const asked: string[] = []
    const calls: (string | undefined)[] = []
    const result = await fetchAgentChanges({
      baseUrl: () => 'https://moved.example',
      token: (url) => {
        asked.push(url)
        return null
      },
      fetch: async (_url, init) => {
        calls.push((init?.headers as Record<string, string>)?.authorization)
        return new Response('{}', { status: 200 })
      },
    })
    expect(result).toBeNull()
    expect(asked).toEqual(['https://moved.example/v1/agent-mutations?limit=50'])
    expect(calls).toEqual([])
  })
})
