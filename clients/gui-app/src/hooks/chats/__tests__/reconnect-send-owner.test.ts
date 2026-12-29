import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scopedPersistKey } from "@/lib/persist/keys";
import {
  installFakeWebLocks,
  nextFakeWebLocksClient,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { createReconnectOwner } from "../reconnect-send-owner";

const CHAT = { userId: "a", epicId: "task", chatId: "chat" };
const NAME = scopedPersistKey(
  "reconnect-send-owner",
  JSON.stringify([CHAT.userId, CHAT.epicId, CHAT.chatId]),
);

let locks: FakeWebLocks;
beforeEach(() => {
  locks = installFakeWebLocks();
});

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  window.localStorage.removeItem(NAME);
  locks.releaseAll();
  locks.restore();
});

describe("reconnect send ownership", () => {
  it("allows live submits without taking a lock, then reserves a batch synchronously through acknowledgement", async () => {
    const first = createReconnectOwner();
    const second = createReconnectOwner();
    expect(first.blocked(CHAT)).toBe(false);
    expect(second.blocked(CHAT)).toBe(false);
    expect(locks.heldNames()).toEqual([]);

    const grant = locks.holdGrants();
    expect(first.claim(CHAT)).toBe(true);
    const ready = first.ready();
    expect(first.claim(CHAT)).toBe(true);
    expect(first.ready()).toBe(ready);
    expect(first.blocked(CHAT)).toBe(false);
    expect(second.blocked(CHAT)).toBe(true);
    expect(second.claim(CHAT)).toBe(false);
    grant();
    expect(await ready).toBe(true);
    expect(locks.heldNames()).toEqual([NAME]);
    expect(second.blocked(CHAT)).toBe(true);

    const cleared = vi.fn();
    const unsubscribe = second.subscribe(cleared);
    first.release();
    first.release();
    expect(cleared).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(second.claim(CHAT)).toBe(true);
    expect(await second.ready()).toBe(true);
    second.release();
  });

  it("isolates all three parts of the address and drops local ownership on pagehide without Web Locks", async () => {
    locks.remove();
    const first = createReconnectOwner();
    const second = createReconnectOwner();
    expect(first.claim(CHAT)).toBe(true);
    expect(await first.ready()).toBe(true);
    expect(second.blocked(CHAT)).toBe(true);
    expect(second.blocked({ ...CHAT, userId: "b" })).toBe(false);
    expect(second.blocked({ ...CHAT, epicId: "elsewhere" })).toBe(false);
    expect(second.blocked({ ...CHAT, chatId: "another" })).toBe(false);
    expect(first.claim({ ...CHAT, chatId: "another" })).toBe(false);
    window.dispatchEvent(new Event("pagehide"));
    expect(second.claim(CHAT)).toBe(true);
  });

  it("does not grant a cancelled batch when its delayed lock arrives", async () => {
    const grant = locks.holdGrants();
    const owner = createReconnectOwner();
    expect(owner.claim(CHAT)).toBe(true);
    const cancelled = owner.ready();
    owner.release();
    expect(await cancelled).toBe(false);
    expect(window.localStorage.getItem(NAME)).toBeNull();
    expect(owner.claim(CHAT)).toBe(true);
    grant();
    expect(await owner.ready()).toBe(true);
    expect(createReconnectOwner().blocked(CHAT)).toBe(true);
  });

  it("blocks on a sibling window's marker and clears it when that window crashes", async () => {
    const acquired = Promise.withResolvers<void>();
    const crashed = Promise.withResolvers<void>();
    const sibling = navigator.locks.request(NAME, () => {
      window.localStorage.setItem(NAME, "sibling");
      acquired.resolve();
      return crashed.promise;
    });
    await acquired.promise;
    nextFakeWebLocksClient();
    const owner = createReconnectOwner();
    const released = Promise.withResolvers<void>();
    const unsubscribe = owner.subscribe(released.resolve);
    expect(owner.blocked(CHAT)).toBe(true);
    expect(owner.claim(CHAT)).toBe(false);
    crashed.resolve();
    await Promise.all([sibling, released.promise]);
    unsubscribe();
    expect(owner.blocked(CHAT)).toBe(false);
    expect(owner.claim(CHAT)).toBe(true);
    expect(await owner.ready()).toBe(true);
  });

  it("denies the losing window when both presses saw an empty slot", async () => {
    const acquired = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const sibling = navigator.locks.request(NAME, () => {
      acquired.resolve();
      return done.promise;
    });
    await acquired.promise;
    nextFakeWebLocksClient();
    const owner = createReconnectOwner();
    const released = Promise.withResolvers<void>();
    const unsubscribe = owner.subscribe(released.resolve);
    expect(owner.claim(CHAT)).toBe(true);
    const ready = owner.ready();
    expect(await ready).toBe(false);
    expect(owner.ready()).toBe(ready);
    owner.release();
    expect(owner.blocked(CHAT)).toBe(true);
    done.resolve();
    await Promise.all([sibling, released.promise]);
    unsubscribe();
    expect(owner.blocked(CHAT)).toBe(false);
  });

  it("fails closed on a rejected lock request without stranding a marker", async () => {
    const allow = locks.refuseRequests();
    const owner = createReconnectOwner();
    expect(owner.claim(CHAT)).toBe(true);
    expect(await owner.ready()).toBe(false);
    expect(window.localStorage.getItem(NAME)).toBeNull();
    allow();
    expect(owner.claim(CHAT)).toBe(true);
    expect(await owner.ready()).toBe(true);
  });
});
