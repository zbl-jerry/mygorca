import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  PULL_REQUEST_EVENT_PRESENTATION,
  pullRequestEventClientMessageId,
  pullRequestEventText
} from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { PRWatchStorage } from './pr-watch-storage'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-store'
import type { PRPendingDelivery } from './pr-check-event-tables'

const PR_KEY = /^([^/]+)\/([^/]+)\/([^/#]+)#(\d+)$/u

function eventItem(delivery: PRPendingDelivery) {
  const match = PR_KEY.exec(delivery.prKey)
  if (!match) {
    return null
  }
  const [, forgeHost, owner, repo, number] = match
  const pr = { forgeHost: forgeHost!, owner: owner!, repo: repo!, number: Number(number) }
  const identity = {
    provider: 'orca' as const,
    clientMessageId: pullRequestEventClientMessageId({
      ...pr,
      headSha: delivery.headSha,
      occurrence: delivery.occurrence
    })
  }
  return {
    identity,
    itemId: agentJournalItemKey(identity),
    body: {
      kind: 'status' as const,
      presentation: PULL_REQUEST_EVENT_PRESENTATION,
      tone: delivery.verdict,
      text: pullRequestEventText(delivery.verdict, { ...pr, headSha: delivery.headSha }),
      ciResultAt: delivery.completedAt
    }
  }
}

/** Lines go between turns, never into one: a turn running or about to start waits for its end. */
async function canAppendBetweenTurns(journal: AgentSessionJournal): Promise<boolean> {
  const [turn, pending] = await Promise.all([
    journal.reads.newestTurn(),
    journal.reads.pendingSubmissions()
  ])
  return turn?.state !== 'running' && pending.length === 0
}

type DeliveryInput = {
  database: PRWatchStorage
  journal: AgentSessionJournal
  sessionId: string
  /** The chat's current fence: the line is host bookkeeping in whichever generation is current. */
  fence: number
  signal?: AbortSignal
}

const draining = new Map<string, { input: DeliveryInput; again: boolean; done: Promise<void> }>()

/**
 * Appends a chat's pending CI lines oldest first, each in the transaction that marks it delivered.
 * One drain per chat at a time; a trigger while one runs makes it look again when it ends, with that
 * trigger's journal and fence.
 */
export function deliverPendingPullRequestEvents(input: DeliveryInput): Promise<void> {
  if (input.signal?.aborted) {
    return Promise.resolve()
  }
  const running = draining.get(input.sessionId)
  if (running) {
    running.input = input
    running.again = true
    return running.done
  }
  const state = { input, again: false, done: Promise.resolve() }
  state.done = (async () => {
    try {
      do {
        state.again = false
        try {
          await drain(state.input)
        } catch (error) {
          // A trigger that arrived during the failed pass is still unserved.
          if (!state.again) {
            throw error
          }
        }
      } while (state.again)
    } finally {
      draining.delete(input.sessionId)
    }
  })()
  draining.set(input.sessionId, state)
  return state.done
}

async function drain(input: DeliveryInput): Promise<void> {
  const { database, journal, sessionId, fence } = input
  if (database.readOnly) {
    return
  }
  for (;;) {
    if (database.isClosed || input.signal?.aborted || !(await canAppendBetweenTurns(journal))) {
      return
    }
    const delivery = await database.read({ kind: 'oldest-delivery', chatId: sessionId })
    if (!delivery) {
      return
    }
    const item = eventItem(delivery)
    const operation = {
      kind: 'delivered' as const,
      chatId: sessionId,
      eventId: delivery.eventId,
      itemId: item?.itemId ?? ''
    }
    if (!item || (await journal.reads.hasRecordedItem(item.itemId))) {
      await database.write(operation)
      continue
    }
    const written = await journal.appendItem(
      item.identity,
      item.body,
      { fence, turnScope: { kind: 'thread' }, onlyBetweenTurns: true },
      {
        stage: async () => ({
          effects: [{ kind: 'pr-watch', operation }],
          settle: () => {}
        })
      }
    )
    if (!written) {
      return
    }
  }
}
