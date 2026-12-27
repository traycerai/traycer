import {
  matchesChatSendCheck,
  type ChatCheckSend,
  type ChatSendStatus,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  guardHostDispatch,
  withHostWithdrawal,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import { v4 as uuidv4 } from "uuid";
import { UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS } from "./queue-edit-custody";
import type { UnsentMessage } from "./unsent-message-store";

type PositiveReceipt = "accepted" | "changed";

interface ReceiptRead {
  readonly request: ChatCheckSend;
  answering: boolean;
  readonly current: () => boolean;
  readonly finish: () => void;
  readonly receive: (status: PositiveReceipt) => Promise<boolean>;
}

/** Reads never dispatch a message. They compete with Edit, Remove and Send
 * again only while retiring the exact saved offer that prompted the check. */
export class ChatSendReceipts {
  private readonly reads = new Map<string, ReceiptRead>();

  constructor(
    private readonly show: (
      offerId: string,
      phase: "waiting" | "sending" | null,
    ) => void,
  ) {}

  check(input: {
    readonly offer: UnsentMessage;
    readonly current: () => boolean;
    readonly send: (request: ChatCheckSend) => void;
    readonly confirm: (
      status: PositiveReceipt,
      current: () => boolean,
    ) => Promise<boolean>;
  }): void {
    const { offerId, unconfirmedActionId, messageId, epicId, chatId } =
      input.offer;
    if (!offerId || !unconfirmedActionId || !input.current()) return;
    this.cancel(messageId);
    const request: ChatCheckSend = {
      kind: "checkSend",
      hasBinaryPayload: false,
      requestId: uuidv4(),
      epicId,
      chatId,
      target: { messageId, clientActionId: unconfirmedActionId },
    };
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && input.current();
    const finish = () => {
      if (controller.signal.aborted) return;
      this.reads.delete(messageId);
      controller.abort();
      window.clearTimeout(label);
      window.clearTimeout(deadline);
      this.show(offerId, null);
    };
    // Keep the message in place while dropping the reconnect label on a
    // slow read. The longer deadline restores the existing recovery controls.
    const label = window.setTimeout(() => {
      if (current()) this.show(offerId, "sending");
      else finish();
    }, 2_000);
    const deadline = window.setTimeout(
      finish,
      UNCONFIRMED_SEND_DISPLAY_DEADLINE_MS,
    );
    this.reads.set(messageId, {
      request,
      current,
      finish,
      answering: false,
      receive: (status) => input.confirm(status, current),
    });
    this.show(offerId, "waiting");
    try {
      if (!current()) return finish();
      input.send(
        withHostWithdrawal(
          guardHostDispatch(request, current),
          controller.signal,
        ),
      );
    } catch {
      finish();
    }
  }

  receive(reply: ChatSendStatus): void {
    const read = this.reads.get(reply.target.messageId);
    if (!read || read.answering || !matchesChatSendCheck(read.request, reply))
      return;
    if (
      !read.current() ||
      (reply.status !== "accepted" && reply.status !== "changed")
    )
      return read.finish();
    // A duplicate answer cannot start another operation while the lock waits.
    read.answering = true;
    void read.receive(reply.status).then(read.finish, read.finish);
  }

  cancel(messageId: string): void {
    this.reads.get(messageId)?.finish();
  }

  invalidate(): void {
    for (const read of [...this.reads.values()]) {
      if (!read.current()) read.finish();
    }
  }

  close(): void {
    for (const read of [...this.reads.values()]) read.finish();
  }
}
