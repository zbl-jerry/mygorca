import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { PRWatchStorage } from './pr-watch-storage'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/store/journal-store'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/writing/journal-writer-changes'

/** Which chats owe lines, so a journal commit starts a drain only where it can append something. */
export class PREventDeliveryTrigger {
  private readonly owed = new Map<string, object>()

  constructor(
    private readonly deps: {
      database: PRWatchStorage
      chatFence: (chatId: string) => number | null
      logger: Pick<StructuredAgentSessionLogger, 'warn'>
    }
  ) {}

  async load(): Promise<void> {
    for (const chatId of await this.deps.database.read({ kind: 'owed-chats' })) {
      this.owed.set(chatId, {})
    }
  }

  forget(chatId: string): void {
    this.owed.delete(chatId)
  }

  /** A new line is owed; an open chat may take it now. */
  owe(chatId: string, journal: AgentSessionJournal | null): void {
    this.owed.set(chatId, {})
    if (journal) {
      this.deliver(chatId, journal)
    }
  }

  /** Streaming commits during a turn cost one set lookup and a turn check, nothing more. */
  committed(
    chatId: string,
    journal: AgentSessionJournal,
    commit: JournalWriterCommit | undefined
  ): void {
    if (
      this.owed.has(chatId) &&
      (commit?.inputChanged ||
        commit?.publication?.items.some(
          ({ body }) =>
            body.kind === 'turn' || (body.kind === 'status' && body.turnLifecycle !== undefined)
        ))
    ) {
      this.deliver(chatId, journal)
    }
  }

  private deliver(chatId: string, journal: AgentSessionJournal): void {
    const fence = this.deps.chatFence(chatId)
    if (fence === null) {
      return
    }
    const { database } = this.deps
    const token = this.owed.get(chatId)
    void import('./pr-event-delivery')
      .then(({ deliverPendingPullRequestEvents }) =>
        deliverPendingPullRequestEvents({ database, journal, sessionId: chatId, fence })
      )
      .then(async () => {
        // The database may be closing during shutdown; that throw is caught below too.
        if (
          !database.isClosed &&
          !(await database.read({ kind: 'has-delivery', chatId })) &&
          this.owed.get(chatId) === token
        ) {
          this.owed.delete(chatId)
        }
      })
      .catch((error: unknown) =>
        this.deps.logger.warn('appending a CI line failed', { scope: 'pr-watch', chatId, error })
      )
  }
}
