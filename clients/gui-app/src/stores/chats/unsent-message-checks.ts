import {
  matchesChatSendCheck,
  type ChatCheckSend,
  type ChatSendStatus,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import { v4 as uuidv4 } from "uuid";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import {
  desktopUndeliveredSends,
  readUndeliveredSendAt,
  writeUndeliveredSends,
} from "@/lib/persist/undelivered-sends-port";
import type { ChatStreamClientHandle } from "./chat-session-store";
import {
  readUnsentMessage,
  unsentOfferCurrent,
  useUnsentMessageStore,
  type UnsentMessage,
} from "./unsent-message-store";

interface Request {
  readonly frame: ChatCheckSend;
  readonly current: () => boolean;
  readonly retire: () => boolean;
  answered: boolean;
  withdrawals: number;
  resume?: () => void;
}

function eligible(message: UnsentMessage): boolean {
  return (
    message.reason === null &&
    !message.spoken &&
    !message.editing &&
    !!message.unconfirmedActionId &&
    !useUnsentMessageStore.getState().unsavedIds.has(message.messageId)
  );
}

// Compare under Remove's grant. Unlike an explicit withdrawal, a failed
// background write must not publish an optimistic deletion or retry it.
function removal(message: UnsentMessage): (() => boolean) | null {
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.unsentMessages),
    message.messageId,
  );
  const expected = JSON.stringify(message);
  const saved = desktopUndeliveredSends() ? readUndeliveredSendAt(key) : null;
  if ((saved ? saved.value : localStorage.getItem(key)) !== expected)
    return null;
  const revision = saved?.revision ?? null;
  return () => {
    if (revision === null && localStorage.getItem(key) !== expected)
      return false;
    let confirmed = false;
    try {
      if (revision === null) {
        localStorage.setItem(key, UNDELIVERED_SEND_TOMBSTONE);
      } else {
        const result = writeUndeliveredSends(
          [{ kind: "put", key, expected, value: UNDELIVERED_SEND_TOMBSTONE }],
          revision,
        );
        confirmed =
          result.kind === "written" && result.outcomes[0] === "written";
      }
    } catch {
      // Main can commit before its reply is lost. The writer gets no change notice.
    }
    if (!confirmed) {
      const value =
        revision === null
          ? localStorage.getItem(key)
          : readUndeliveredSendAt(key).value;
      if (value !== null && value !== UNDELIVERED_SEND_TOMBSTONE) return false;
    }
    void useUnsentMessageStore.persist.rehydrate();
    return true;
  };
}

/** Only rows already offered by the tile can start a read. A null entry
 * remembers a spent request until the subscription changes. */
export class UnsentMessageChecks {
  private readonly requests = new Map<string, Request | null>();

  constructor(
    readonly supported: () => boolean,
    private readonly client: (
      message: UnsentMessage,
    ) => ChatStreamClientHandle | null,
    private readonly canStart: (messageId: string) => boolean,
  ) {}

  reset(): void {
    this.requests.clear();
  }

  cancel(id: string): void {
    if (this.requests.has(id)) this.requests.set(id, null);
  }

  // Edit and Remove may wait for the same grant as the receipt. A refused
  // press leaves the offer in place, so its original answer still counts.
  beginWithdrawal(id: string): ((taken: boolean) => void) | undefined {
    const request = this.requests.get(id);
    if (!request || request.answered) return undefined;
    request.withdrawals++;
    return (taken) => {
      if (this.requests.get(id) !== request) return;
      request.withdrawals--;
      if (taken) this.cancel(id);
      else if (request.withdrawals === 0) request.resume?.();
    };
  }

  revoke(): void {
    for (const id of this.requests.keys()) this.cancel(id);
  }

  checkRows(messages: readonly UnsentMessage[]): void {
    for (const message of messages) {
      const { messageId } = message;
      if (this.requests.has(messageId) || !eligible(message)) continue;
      try {
        this.check(message);
      } catch {
        // A disappearing stream or unavailable storage leaves the row alone.
        this.cancel(messageId);
      }
    }
  }

  private check(message: UnsentMessage): void {
    const { messageId, unconfirmedActionId, epicId, chatId } = message;
    const client = this.client(message);
    if (
      !unconfirmedActionId ||
      !client ||
      !this.supported() ||
      !this.canStart(messageId)
    )
      return;
    const owner = captureDraftOwnerLifetime();
    const lifetime = captureAccountWriteLifetime();
    if (
      !owner ||
      owner.owner !== message.userId ||
      (lifetime.accountId !== null && lifetime.accountId !== owner.owner) ||
      readUnsentMessage(messageId) !== message
    )
      return;
    const retire = removal(message);
    if (!retire) return;
    const frame: ChatCheckSend = {
      kind: "checkSend",
      hasBinaryPayload: false,
      epicId,
      chatId,
      requestId: uuidv4(),
      target: { messageId, clientActionId: unconfirmedActionId },
    };
    const current = () =>
      this.client(message) === client &&
      draftOwnerLifetimeCurrent(owner) &&
      accountWriteLifetimeCurrent(lifetime) &&
      eligible(message) &&
      unsentOfferCurrent(message);
    this.requests.set(messageId, {
      frame,
      current,
      retire,
      answered: false,
      withdrawals: 0,
    });
    client.sendAction(frame);
  }

  receive(
    reply: ChatSendStatus,
    withRecovery: (
      id: string,
      action: (owns: () => boolean) => boolean,
    ) => Promise<boolean>,
  ): void {
    const id = reply.target.messageId;
    const request = this.requests.get(id);
    if (
      !request ||
      request.answered ||
      !matchesChatSendCheck(request.frame, reply)
    )
      return;
    if (request.withdrawals) {
      request.resume ??= () => this.receive(reply, withRecovery);
      return;
    }
    request.answered = true;
    if (reply.status !== "accepted" && reply.status !== "changed") {
      this.cancel(id);
      return;
    }
    void withRecovery(
      id,
      (owns) =>
        owns() &&
        this.requests.get(id) === request &&
        request.current() &&
        request.retire(),
    )
      .catch(() => false)
      .finally(() => {
        if (this.requests.get(id) === request) this.cancel(id);
      });
  }
}
