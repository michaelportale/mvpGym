// Agent changes (F10, D25): direct agent writes, listed with who made them and what changed, and
// undone one at a time on the server (POST /v1/agent-mutations/:id/revert). The server refuses an
// undo that would lose later work; that refusal is shown in plain words.
import type { RowReader, TrainingMutationName } from '@gym-next/core'
import type { Api } from '../../api/api-client.ts'
import { failureWords, type Outcome, outcomeOf } from '../../api/api-words.ts'
import { describeMutation } from '../../sync/failure-text.ts'

export interface AgentMutation {
  id: string
  name: string
  args: unknown
  tokenName: string | null
  appliedAt: string | null
  appliedSeq: number
  revertedAt: string | null
}

export interface AgentChangeRow {
  id: string
  /** What changed, in words. */
  what: string
  /** The token's name: the agent that made it. */
  who: string
  when: string | null
  reverted: boolean
  canRevert: boolean
}

export const REVIEW_LIMIT = 50

export async function listAgentMutations(
  api: Api,
): Promise<{ kind: 'ok'; mutations: AgentMutation[] } | { kind: 'failed'; message: string }> {
  const result = await api.get(`/v1/agent-mutations?limit=${REVIEW_LIMIT}`)
  if (result.kind !== 'ok') return { kind: 'failed', message: failureWords(result) }
  const list = (result.body as { mutations?: unknown } | null)?.mutations
  const mutations = (Array.isArray(list) ? list : []).flatMap((value): AgentMutation[] => {
    const m = value as Record<string, unknown>
    if (typeof m?.id !== 'string' || typeof m.name !== 'string' || typeof m.appliedSeq !== 'number')
      return []
    return [
      {
        id: m.id,
        name: m.name,
        args: m.args,
        tokenName: typeof m.tokenName === 'string' ? m.tokenName : null,
        appliedAt: typeof m.appliedAt === 'string' ? m.appliedAt : null,
        appliedSeq: m.appliedSeq,
        revertedAt: typeof m.revertedAt === 'string' ? m.revertedAt : null,
      },
    ]
  })
  return { kind: 'ok', mutations }
}

export function agentChangeRows(
  mutations: readonly AgentMutation[],
  view: RowReader,
): AgentChangeRow[] {
  return mutations.map((m) => ({
    id: m.id,
    what: describeMutation({ name: m.name as TrainingMutationName, args: m.args }, view),
    who: m.tokenName ?? 'A deleted token',
    when: m.appliedAt,
    reverted: m.revertedAt !== null,
    canRevert: m.revertedAt === null,
  }))
}

export async function revertAgentMutation(api: Api, id: string): Promise<Outcome> {
  return outcomeOf(await api.post(`/v1/agent-mutations/${encodeURIComponent(id)}/revert`))
}
