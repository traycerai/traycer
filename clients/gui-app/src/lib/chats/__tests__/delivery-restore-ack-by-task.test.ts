import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deliveryRestoreAckKey } from "@/lib/persist";

const RETIRED_KEY = "traycer-gui-app:delivery-restore-ack:chat-1";
const ACK = { messageId: "message-1", expectedRevision: 2 };
const SCOPE = {
  accountId: "account-a",
  hostId: "host-a",
  epicId: "task-a",
  chatId: "chat-1",
};

/** A fresh launch: the module's once-per-launch removal of retired records has not run. */
async function freshModule() {
  vi.resetModules();
  return import("../delivery-restore-ack-persistence");
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
});

describe("a delivery-restore acknowledgement saved by today's build, keyed by chat alone", () => {
  it("is removed at the first read of the next launch, and is not read as any task's", async () => {
    window.localStorage.setItem(RETIRED_KEY, JSON.stringify(ACK));
    const { readPersistedDeliveryRestoreAck } = await freshModule();

    const read = readPersistedDeliveryRestoreAck(SCOPE);

    expect(read).toBeNull();
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
  });

  it("is removed at the first write too", async () => {
    window.localStorage.setItem(RETIRED_KEY, JSON.stringify(ACK));
    const { writePersistedDeliveryRestoreAck } = await freshModule();

    writePersistedDeliveryRestoreAck({ ...SCOPE, chatId: "chat-2" }, null);

    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
  });
});

describe("an acknowledgement written for a chat in a task", () => {
  it("is read for that task's chat and not for the same chat id in another task, account or host", async () => {
    const {
      readPersistedDeliveryRestoreAck,
      writePersistedDeliveryRestoreAck,
    } = await freshModule();

    writePersistedDeliveryRestoreAck(SCOPE, ACK);

    expect(readPersistedDeliveryRestoreAck(SCOPE)).toEqual(ACK);
    expect(
      readPersistedDeliveryRestoreAck({ ...SCOPE, epicId: "task-b" }),
    ).toBeNull();
    expect(
      readPersistedDeliveryRestoreAck({ ...SCOPE, accountId: "account-b" }),
    ).toBeNull();
    expect(
      readPersistedDeliveryRestoreAck({ ...SCOPE, hostId: "host-b" }),
    ).toBeNull();
    expect(
      window.localStorage.getItem(deliveryRestoreAckKey(SCOPE)),
    ).not.toBeNull();
  });
});
