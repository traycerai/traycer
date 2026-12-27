import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import {
  installFakeWebLocks,
  nextFakeWebLocksClient,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  holdLiveSend,
  reserveReconnectTurn,
  type ReconnectTurn,
} from "../reconnect-send-order";

import { runExclusiveRecovery } from "@/stores/chats/unsent-message-recovery";

const CHAT = { userId: "person-a", epicId: "epic-a", chatId: "chat-a" };

interface ReadySignal {
  readonly ready: (canSend: boolean) => void;
  readonly result: Promise<boolean>;
  readonly calls: () => readonly boolean[];
}

function readySignal(): ReadySignal {
  const result = Promise.withResolvers<boolean>();
  const calls: boolean[] = [];
  return {
    ready: (canSend) => {
      calls.push(canSend);
      result.resolve(canSend);
    },
    result: result.promise,
    calls: () => calls,
  };
}

let locks: FakeWebLocks;

beforeEach(() => {
  locks = installFakeWebLocks();
});

afterEach(() => {
  locks.releaseAll();
  locks.restore();
});

describe("reserveReconnectTurn", () => {
  it("serializes sibling windows through Web Locks", async () => {
    const firstSignal = readySignal();
    const first = reserveReconnectTurn(CHAT, firstSignal.ready);
    expect(await firstSignal.result).toBe(true);
    expect(first.active()).toBe(true);

    nextFakeWebLocksClient();
    const secondSignal = readySignal();
    const second = reserveReconnectTurn(CHAT, secondSignal.ready);
    expect(second.active()).toBe(false);
    expect(secondSignal.calls()).toEqual([]);

    first.finish("accepted");

    expect(await secondSignal.result).toBe(true);
    expect(second.active()).toBe(true);
    second.finish("accepted");
    expect(second.active()).toBe(false);
  });

  it("keeps FIFO order without Web Locks", async () => {
    locks.remove();
    const firstSignal = readySignal();
    const secondSignal = readySignal();
    const thirdSignal = readySignal();
    const first = reserveReconnectTurn(CHAT, firstSignal.ready);
    const second = reserveReconnectTurn(CHAT, secondSignal.ready);
    const third = reserveReconnectTurn(CHAT, thirdSignal.ready);

    expect(await firstSignal.result).toBe(true);
    expect(secondSignal.calls()).toEqual([]);
    expect(thirdSignal.calls()).toEqual([]);
    first.finish("accepted");

    expect(await secondSignal.result).toBe(true);
    expect(thirdSignal.calls()).toEqual([]);
    second.finish("accepted");

    expect(await thirdSignal.result).toBe(true);
    third.finish("accepted");
    expect([first.active(), second.active(), third.active()]).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("refuses queued tickets from the old batch after a predecessor is refused", async () => {
    locks.remove();
    const firstSignal = readySignal();
    const secondSignal = readySignal();
    const thirdSignal = readySignal();
    const nextBatchSignal = readySignal();
    const first = reserveReconnectTurn(CHAT, firstSignal.ready);
    const second = reserveReconnectTurn(CHAT, secondSignal.ready);
    const third = reserveReconnectTurn(CHAT, thirdSignal.ready);

    expect(await firstSignal.result).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
    expect(first.active()).toBe(false);
    const nextBatch = reserveReconnectTurn(CHAT, nextBatchSignal.ready);

    expect(await secondSignal.result).toBe(false);
    expect(await thirdSignal.result).toBe(false);
    expect(await nextBatchSignal.result).toBe(true);
    expect(second.active()).toBe(false);
    expect(third.active()).toBe(false);
    expect(nextBatch.active()).toBe(true);
    nextBatch.finish("accepted");
  });

  it("returns only the waiting batch if a live sender loses access with storage full", async () => {
    const settled = Promise.withResolvers<"return">();
    holdLiveSend(CHAT, () => settled.promise);
    nextFakeWebLocksClient();
    const waiting = readySignal();
    const turn = reserveReconnectTurn(CHAT, waiting.ready);
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    onTestFinished(() => {
      full.mockRestore();
    });
    settled.resolve("return");
    const granted = await waiting.result;
    full.mockRestore();
    turn.finish("removed");
    expect(granted).toBe(false);
    const again = readySignal();
    const next = reserveReconnectTurn(CHAT, again.ready);
    expect(await again.result).toBe(true);
    next.finish("accepted");
  });

  it("allows separate accounts to hold independent turns", async () => {
    const anotherAccount = {
      userId: "person-b",
      epicId: CHAT.epicId,
      chatId: CHAT.chatId,
    };
    const firstSignal = readySignal();
    const secondSignal = readySignal();
    const first = reserveReconnectTurn(CHAT, firstSignal.ready);
    const second = reserveReconnectTurn(anotherAccount, secondSignal.ready);

    expect(
      await Promise.all([firstSignal.result, secondSignal.result]),
    ).toEqual([true, true]);
    expect(first.active()).toBe(true);
    expect(second.active()).toBe(true);
    first.finish("accepted");
    second.finish("accepted");
  });

  it("cancels a removed ticket without blocking the next one", async () => {
    locks.remove();
    const firstSignal = readySignal();
    const removedSignal = readySignal();
    const nextSignal = readySignal();
    const first: ReconnectTurn = reserveReconnectTurn(CHAT, firstSignal.ready);
    const removed = reserveReconnectTurn(CHAT, removedSignal.ready);
    const next = reserveReconnectTurn(CHAT, nextSignal.ready);

    expect(await firstSignal.result).toBe(true);
    removed.finish("removed");
    expect(removed.active()).toBe(false);
    first.finish("accepted");

    expect(await nextSignal.result).toBe(true);
    expect(removedSignal.calls()).toEqual([]);
    expect(next.active()).toBe(true);
    next.finish("accepted");
  });
});

describe("runExclusiveRecovery", () => {
  it("drops a sibling retry while the first waits for its acknowledgement, then allows a later press", async () => {
    const acknowledgement = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const firstSend = async (): Promise<void> => {
      started.resolve();
      await acknowledgement.promise;
    };
    const first = runExclusiveRecovery("message-a", firstSend);
    await started.promise;

    nextFakeWebLocksClient();
    let siblingSendCalls = 0;
    await runExclusiveRecovery("message-a", () => {
      siblingSendCalls++;
      return Promise.resolve();
    });

    expect(siblingSendCalls).toBe(0);
    acknowledgement.resolve();
    await first;

    nextFakeWebLocksClient();
    let laterSendCalls = 0;
    await runExclusiveRecovery("message-a", () => {
      laterSendCalls++;
      return Promise.resolve();
    });
    expect(laterSendCalls).toBe(1);
  });
});
