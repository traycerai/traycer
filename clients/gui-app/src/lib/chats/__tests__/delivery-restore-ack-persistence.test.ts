import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appLogger } from "@/lib/logger";
import { deliveryRestoreAckKey } from "@/lib/persist";
import {
  readPersistedDeliveryRestoreAck,
  writePersistedDeliveryRestoreAck,
} from "@/lib/chats/delivery-restore-ack-persistence";

const CHAT_ID = "chat-ack-persistence";
const SCOPE = {
  accountId: "account-1",
  hostId: "host-1",
  epicId: "epic-1",
  chatId: CHAT_ID,
};

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("delivery-restore-ack-persistence", () => {
  it("round-trips a written acknowledgement", () => {
    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();

    writePersistedDeliveryRestoreAck(SCOPE, {
      messageId: "message-1",
      expectedRevision: 3,
    });

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toEqual({
      messageId: "message-1",
      expectedRevision: 3,
    });
    // Written under the exact key builder, not a private shape of its own.
    expect(
      JSON.parse(
        window.localStorage.getItem(deliveryRestoreAckKey(SCOPE)) ?? "null",
      ),
    ).toEqual({ messageId: "message-1", expectedRevision: 3 });
  });

  it("a later write for the same chat overwrites the earlier one", () => {
    writePersistedDeliveryRestoreAck(SCOPE, {
      messageId: "message-1",
      expectedRevision: 1,
    });
    writePersistedDeliveryRestoreAck(SCOPE, {
      messageId: "message-2",
      expectedRevision: 5,
    });

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toEqual({
      messageId: "message-2",
      expectedRevision: 5,
    });
  });

  it("writing null clears the key entirely, not merely to a null-ish value", () => {
    writePersistedDeliveryRestoreAck(SCOPE, {
      messageId: "message-1",
      expectedRevision: 1,
    });
    expect(
      window.localStorage.getItem(deliveryRestoreAckKey(SCOPE)),
    ).not.toBeNull();

    writePersistedDeliveryRestoreAck(SCOPE, null);

    expect(
      window.localStorage.getItem(deliveryRestoreAckKey(SCOPE)),
    ).toBeNull();
    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();
  });

  it("keeps chats independent - writing/clearing one leaves another's marker untouched", () => {
    writePersistedDeliveryRestoreAck(
      { ...SCOPE, chatId: "chat-a" },
      {
        messageId: "message-1",
        expectedRevision: 1,
      },
    );
    writePersistedDeliveryRestoreAck(
      { ...SCOPE, chatId: "chat-b" },
      {
        messageId: "message-2",
        expectedRevision: 2,
      },
    );

    writePersistedDeliveryRestoreAck({ ...SCOPE, chatId: "chat-a" }, null);

    expect(
      readPersistedDeliveryRestoreAck({ ...SCOPE, chatId: "chat-a" }),
    ).toBeNull();
    expect(
      readPersistedDeliveryRestoreAck({ ...SCOPE, chatId: "chat-b" }),
    ).toEqual({
      messageId: "message-2",
      expectedRevision: 2,
    });
  });

  it("keeps the same task and chat of another account or host apart", () => {
    const foreign = [
      { ...SCOPE, accountId: "account-2" },
      { ...SCOPE, hostId: "host-2" },
    ];
    for (const scope of foreign)
      writePersistedDeliveryRestoreAck(scope, {
        messageId: "message-foreign",
        expectedRevision: 4,
      });

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();
    writePersistedDeliveryRestoreAck(SCOPE, {
      messageId: "message-1",
      expectedRevision: 1,
    });
    writePersistedDeliveryRestoreAck(SCOPE, null);
    for (const scope of foreign)
      expect(readPersistedDeliveryRestoreAck(scope)).toEqual({
        messageId: "message-foreign",
        expectedRevision: 4,
      });
  });

  it("reads malformed JSON as null", () => {
    window.localStorage.setItem(deliveryRestoreAckKey(SCOPE), "{not json");

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();
  });

  it("reads a non-object JSON value as null", () => {
    window.localStorage.setItem(deliveryRestoreAckKey(SCOPE), "42");

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();
  });

  it("reads an object missing messageId as null", () => {
    window.localStorage.setItem(
      deliveryRestoreAckKey(SCOPE),
      JSON.stringify({ expectedRevision: 1 }),
    );

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();
  });

  it("reads an empty-string messageId as null", () => {
    window.localStorage.setItem(
      deliveryRestoreAckKey(SCOPE),
      JSON.stringify({ messageId: "", expectedRevision: 1 }),
    );

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();
  });

  it("reads a non-string messageId as null", () => {
    window.localStorage.setItem(
      deliveryRestoreAckKey(SCOPE),
      JSON.stringify({ messageId: 1, expectedRevision: 1 }),
    );

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();
  });

  it.each([
    ["zero", 0],
    ["negative", -1],
    ["fractional", 1.5],
  ])("reads a %s expectedRevision as null", (_label, expectedRevision) => {
    window.localStorage.setItem(
      deliveryRestoreAckKey(SCOPE),
      JSON.stringify({ messageId: "message-1", expectedRevision }),
    );

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();
  });

  it("reads a missing expectedRevision as null", () => {
    window.localStorage.setItem(
      deliveryRestoreAckKey(SCOPE),
      JSON.stringify({ messageId: "message-1" }),
    );

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();
  });

  it("a read that throws warns and returns null rather than crashing", () => {
    const warning = vi
      .spyOn(appLogger, "warn")
      .mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toBeNull();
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
      writePersistedDeliveryRestoreAck(SCOPE, {
        messageId: "message-1",
        expectedRevision: 1,
      }),
    ).not.toThrow();
    expect(warning).toHaveBeenCalledOnce();
  });
});
