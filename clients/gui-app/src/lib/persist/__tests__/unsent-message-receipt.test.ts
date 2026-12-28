import {
  USER,
  openWindow,
  recordKey,
  start,
} from "./durable-undelivered-sends.fixture";
import { expect, it, vi } from "vitest";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

const message = {
  messageId: "message-1",
  userId: USER,
  hostId: "host-1",
  epicId: "epic-1",
  chatId: "chat-1",
  content: MESSAGE_CONTENT,
  restoreContent: MESSAGE_CONTENT,
  browserAnnotations: [],
  sender: { type: "user" as const, userId: USER },
  settings: PICKED_SETTINGS,
  accountContext: { type: "PERSONAL" as const },
  sentFromHostId: null,
  deliveryPolicy: "auto" as const,
  worktreeIntent: null,
  sentAt: 1_000,
  reason: null,
};

it("does not count a skipped write over a browser withdrawal as saved", async () => {
  vi.resetModules();
  const { keepUnsentMessage, readUnsentMessage, withdrawUnsentMessage } =
    await import("@/stores/chats/unsent-message-store");
  const key = recordKey("traycer-gui-app:unsent-messages", message.messageId);
  expect(keepUnsentMessage(message)).toBe(true);
  withdrawUnsentMessage(message.messageId);
  expect(keepUnsentMessage(message)).toBe(false);
  expect(localStorage.getItem(key)).toBe(UNDELIVERED_SEND_TOMBSTONE);
  expect(readUnsentMessage(message.messageId)).toBeNull();
});

it("cannot retire a replacement offer that arrived between reading and writing a receipt", async () => {
  const main = await start(null, nodeUndeliveredSendsFs);
  await openWindow(main, "w1");
  const port = await import("@/lib/persist/undelivered-sends-port");
  const { keepUnsentMessage, readUnsentMessage, retireCheckedOffer } =
    await import("@/stores/chats/unsent-message-store");
  const key = recordKey("traycer-gui-app:unsent-messages", message.messageId);
  expect(
    keepUnsentMessage({
      ...message,
      unconfirmedActionId: "same",
      sendOwnerUserId: USER,
    }),
  ).toBe(true);
  const offer = readUnsentMessage(message.messageId);
  if (!offer) throw new Error("expected a saved send");
  expect(offer.offerId).toBeTruthy();
  const before = JSON.stringify(offer);
  // A competing write keeps the same offer id and both wire ids.
  const replacement = JSON.stringify({ ...offer, sentAt: offer.sentAt + 1 });
  const { revision } = port.readUndeliveredSendAt(key);
  expect(retireCheckedOffer(offer, before, revision + 1, () => true)).toBe(
    false,
  );
  expect(main.read(key)).toBe(before);
  const writer = port.writeUndeliveredSends;
  const competing = vi
    .spyOn(port, "writeUndeliveredSends")
    .mockImplementationOnce((writes, revision) => {
      writer(
        [{ kind: "put", key, expected: before, value: replacement }],
        revision,
      );
      return writer(writes, revision);
    });
  try {
    expect(retireCheckedOffer(offer, before, revision, () => true)).toBe(false);
    expect(main.read(key)).toBe(replacement);
    const next = readUnsentMessage(message.messageId);
    if (!next) throw new Error("expected the newer offer");
    expect(retireCheckedOffer(next, replacement, revision, () => true)).toBe(
      true,
    );
    expect(main.read(key)).toBe(UNDELIVERED_SEND_TOMBSTONE);
    expect(readUnsentMessage(message.messageId)).toBeNull();
  } finally {
    competing.mockRestore();
  }
});
