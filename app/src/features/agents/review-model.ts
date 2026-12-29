// Agent changes (F10, D25): direct agent writes, listed with who made them and what changed, and
// undone one at a time on the server (POST /v1/agent-mutations/:id/revert). The server refuses an
// undo that would lose later work; that refusal is shown in plain words.
import type { RowReader, TrainingMutationName } from '@mvpgym/core'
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
  /** Why the agent made the change, in its own words; null when it gave none. */
  reason: string | null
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
  /** The agent's reason, shown as given; null when it gave none. */
  reason: string | null
}

export const REVIEW_LIMIT = 50
/** The most the server lists at once: an approval may lie behind many agent writes. */
const UNDO_LIMIT = 200

export async function listAgentMutations(
  api: Api,
  limit = REVIEW_LIMIT,
): Promise<{ kind: 'ok'; mutations: AgentMutation[] } | { kind: 'failed'; message: string }> {
  const result = await api.get(`/v1/agent-mutations?limit=${limit}`)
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
        // Older servers send no reason; anything but a non-blank string reads as none.
        reason: typeof m.reason === 'string' && m.reason.trim() !== '' ? m.reason : null,
      },
    ]
  })
  return { kind: 'ok', mutations }
}

/** The one write of the owner's own that is listed: a proposal they approved. */
const APPROVAL = 'decideProposal'

const proposalOf = (m: AgentMutation) => (m.args as { id?: unknown } | null)?.id

function approvalTitle(m: AgentMutation, view: RowReader): string {
  const title = view.read('proposals', String(proposalOf(m)))?.title
  return typeof title === 'string' ? title : 'a proposed change'
}

/** Undoes everything one approved proposal did, together. */
export async function undoApproval(api: Api, proposalId: string): Promise<Outcome> {
  const listed = await listAgentMutations(api, UNDO_LIMIT)
  if (listed.kind === 'failed') return listed
  const approval = listed.mutations.find(
    (m) => m.name === APPROVAL && m.revertedAt === null && proposalOf(m) === proposalId,
  )
  return approval === undefined
    ? {
        kind: 'failed',
        message: 'This cannot be undone here: it has not reached the server yet, or it is too old.',
      }
    : revertAgentMutation(api, approval.id)
}

export function agentChangeRows(
  mutations: readonly AgentMutation[],
  view: RowReader,
): AgentChangeRow[] {
  return mutations.map((m) => ({
    id: m.id,
    what:
      m.name === APPROVAL
        ? `Approved: ${approvalTitle(m, view)}`
        : describeMutation({ name: m.name as TrainingMutationName, args: m.args }, view),
    who: m.name === APPROVAL ? 'you' : (m.tokenName ?? 'A deleted token'),
    when: m.appliedAt,
    reverted: m.revertedAt !== null,
    canRevert: m.revertedAt === null,
    reason: m.reason,
  }))
}

export async function revertAgentMutation(api: Api, id: string): Promise<Outcome> {
  return outcomeOf(await api.post(`/v1/agent-mutations/${encodeURIComponent(id)}/revert`))
}
