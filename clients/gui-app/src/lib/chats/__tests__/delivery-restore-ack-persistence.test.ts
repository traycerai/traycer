import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appLogger } from "@/lib/logger";
import { deliveryRestoreAckKey } from "@/lib/persist";
import {
  readPersistedDeliveryRestoreAck,
  writePersistedDeliveryRestoreAck,
} from "@/lib/chats/delivery-restore-ack-persistence";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";

const CHAT_ID = "chat-ack-persistence";
const ADDRESS = { epicId: "epic-1", chatId: CHAT_ID };

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("delivery-restore-ack-persistence", () => {
  it("round-trips a written acknowledgement", () => {
    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toBeNull();

    writePersistedDeliveryRestoreAck(ADDRESS, {
      messageId: "message-1",
      expectedRevision: 3,
    });

    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toEqual({
      messageId: "message-1",
      expectedRevision: 3,
    });
    // Written under the exact key builder, not a private shape of its own.
    expect(
      JSON.parse(
        window.localStorage.getItem(deliveryRestoreAckKey("epic-1", CHAT_ID)) ??
          "null",
      ),
    ).toEqual({ messageId: "message-1", expectedRevision: 3 });
  });

  it("a later write for the same chat overwrites the earlier one", () => {
    writePersistedDeliveryRestoreAck(ADDRESS, {
      messageId: "message-1",
      expectedRevision: 1,
    });
    writePersistedDeliveryRestoreAck(ADDRESS, {
      messageId: "message-2",
      expectedRevision: 5,
    });

    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toEqual({
      messageId: "message-2",
      expectedRevision: 5,
    });
  });

  it("writing null clears the key entirely, not merely to a null-ish value", () => {
    writePersistedDeliveryRestoreAck(ADDRESS, {
      messageId: "message-1",
      expectedRevision: 1,
    });
    expect(
      window.localStorage.getItem(deliveryRestoreAckKey("epic-1", CHAT_ID)),
    ).not.toBeNull();

    writePersistedDeliveryRestoreAck(ADDRESS, null);

    expect(
      window.localStorage.getItem(deliveryRestoreAckKey("epic-1", CHAT_ID)),
    ).toBeNull();
    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toBeNull();
  });

  it("keeps chats independent - writing/clearing one leaves another's marker untouched", () => {
    writePersistedDeliveryRestoreAck(epic1Chat("chat-a"), {
      messageId: "message-1",
      expectedRevision: 1,
    });
    writePersistedDeliveryRestoreAck(epic1Chat("chat-b"), {
      messageId: "message-2",
      expectedRevision: 2,
    });

    writePersistedDeliveryRestoreAck(epic1Chat("chat-a"), null);

    expect(readPersistedDeliveryRestoreAck(epic1Chat("chat-a"))).toBeNull();
    expect(readPersistedDeliveryRestoreAck(epic1Chat("chat-b"))).toEqual({
      messageId: "message-2",
      expectedRevision: 2,
    });
  });

  it("reads malformed JSON as null", () => {
    window.localStorage.setItem(
      deliveryRestoreAckKey("epic-1", CHAT_ID),
      "{not json",
    );

    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toBeNull();
  });

  it("reads a non-object JSON value as null", () => {
    window.localStorage.setItem(deliveryRestoreAckKey("epic-1", CHAT_ID), "42");

    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toBeNull();
  });

  it("reads an object missing messageId as null", () => {
    window.localStorage.setItem(
      deliveryRestoreAckKey("epic-1", CHAT_ID),
      JSON.stringify({ expectedRevision: 1 }),
    );

    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toBeNull();
  });

  it("reads an empty-string messageId as null", () => {
    window.localStorage.setItem(
      deliveryRestoreAckKey("epic-1", CHAT_ID),
      JSON.stringify({ messageId: "", expectedRevision: 1 }),
    );

    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toBeNull();
  });

  it("reads a non-string messageId as null", () => {
    window.localStorage.setItem(
      deliveryRestoreAckKey("epic-1", CHAT_ID),
      JSON.stringify({ messageId: 1, expectedRevision: 1 }),
    );

    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toBeNull();
  });

  it.each([
    ["zero", 0],
    ["negative", -1],
    ["fractional", 1.5],
  ])("reads a %s expectedRevision as null", (_label, expectedRevision) => {
    window.localStorage.setItem(
      deliveryRestoreAckKey("epic-1", CHAT_ID),
      JSON.stringify({ messageId: "message-1", expectedRevision }),
    );

    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toBeNull();
  });

  it("reads a missing expectedRevision as null", () => {
    window.localStorage.setItem(
      deliveryRestoreAckKey("epic-1", CHAT_ID),
      JSON.stringify({ messageId: "message-1" }),
    );

    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toBeNull();
  });

  it("a read that throws warns and returns null rather than crashing", () => {
    const warning = vi
      .spyOn(appLogger, "warn")
      .mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    expect(readPersistedDeliveryRestoreAck(ADDRESS)).toBeNull();
    expect(warning).toHaveBeenCalledOnce();
  });

  it("a write that throws warns and does not crash the caller", () => {
    const warning = vi
      .spyOn(appLogger, "warn")
      .mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });

    expect(() =>
      writePersistedDeliveryRestoreAck(ADDRESS, {
        messageId: "message-1",
        expectedRevision: 1,
      }),
    ).not.toThrow();
    expect(warning).toHaveBeenCalledOnce();
  });
});
