import { expect, it, onTestFinished, vi } from "vitest";
import {
  requireAccountStorageLock,
  withAccountStorageLock,
} from "../account-storage-lock";
import { installFakeWebLocks } from "../test-support/fake-web-locks";
import { worktreeIntentStagingKey } from "../keys";
import { releaseRetiredAccountLocally } from "@/providers/account-preference-edge";

function withoutWebLocks(): void {
  const locks = installFakeWebLocks();
  onTestFinished(locks.restore);
  locks.remove();
}

it("enters an idle document synchronously and holds reentrant requests until the writer exits", async () => {
  withoutWebLocks();
  const order: string[] = [];
  const nested: Promise<void>[] = [];
  const value = withAccountStorageLock(() => {
    order.push("start");
    nested.push(
      requireAccountStorageLock(() => {
        order.push("nested");
      }),
    );
    order.push("end");
    return 42;
  });
  expect(value).toBe(42);
  await Promise.all(nested);
  expect(order).toEqual(["start", "end", "nested"]);
});

it("serializes retirement and a queued save behind a document writer that rejects", async () => {
  withoutWebLocks();
  const legacyEmail = "retiring@example.test";
  const key = worktreeIntentStagingKey(legacyEmail);
  localStorage.setItem(key, "old");
  onTestFinished(() => localStorage.removeItem(key));
  const gate = Promise.withResolvers<void>();
  const first = withAccountStorageLock(() => gate.promise);
  const rejected = expect(first).rejects.toThrow("refused");
  releaseRetiredAccountLocally({ accountId: "retiring", legacyEmail });
  const before = localStorage.getItem(key);
  const next = requireAccountStorageLock(() => {
    const prior = localStorage.getItem(key);
    localStorage.setItem(key, "new");
    return prior;
  });
  const completed = expect(next).resolves.toBeNull();
  gate.reject(new Error("refused"));
  await Promise.all([rejected, completed]);
  expect(before).toBe("old");
  expect(localStorage.getItem(key)).toBe("new");
});

it("releases the document after a synchronous throw and a failing queued writer", async () => {
  withoutWebLocks();
  expect(() =>
    withAccountStorageLock(() => {
      throw new Error("inline");
    }),
  ).toThrow("inline");
  const gate = Promise.withResolvers<void>();
  const first = withAccountStorageLock(() => gate.promise);
  const second = requireAccountStorageLock(() => {
    throw new Error("queued");
  });
  const third = requireAccountStorageLock(() => "third");
  const results = Promise.allSettled([first, second, third]);
  gate.resolve();
  expect(await results).toEqual([
    { status: "fulfilled", value: undefined },
    { status: "rejected", reason: new Error("queued") },
    { status: "fulfilled", value: "third" },
  ]);
});

it("never grants a local write after a present Web Locks implementation refuses or throws", async () => {
  const locks = installFakeWebLocks();
  onTestFinished(locks.restore);
  locks.refuseRequests();
  const write = vi.fn(() => "written");
  await expect(requireAccountStorageLock(write)).rejects.toThrow();
  await expect(withAccountStorageLock(write)).rejects.toThrow();
  const request = vi
    .spyOn(navigator.locks, "request")
    .mockImplementation(() => {
      throw new Error("request failed");
    });
  onTestFinished(() => {
    request.mockRestore();
  });
  await expect(requireAccountStorageLock(write)).rejects.toThrow(
    "request failed",
  );
  expect(write).not.toHaveBeenCalled();
});
