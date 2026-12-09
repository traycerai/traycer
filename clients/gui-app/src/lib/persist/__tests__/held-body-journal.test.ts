/**
 * The journal's own take, driven without a registry: what a take whose
 * transaction fails leaves behind for the next one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  installFaultyIndexedDb,
  type FaultyIndexedDb,
} from "@/lib/persist/test-support/faulty-indexed-db";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  FIRST_ACCOUNT,
  restoreLastWorld,
  startWorld,
} from "@/lib/registries/test-support/held-body-worlds";

let locks: FakeWebLocks;
let faulty: FaultyIndexedDb | null = null;

beforeEach(() => {
  installFreshIndexedDb();
  locks = installFakeWebLocks();
});

afterEach(() => {
  restoreLastWorld();
  locks.releaseAll();
  locks.restore();
  faulty?.restore();
  faulty = null;
});

describe("the held-body journal's take", () => {
  it("a take whose transaction aborts leaves the records it was taking takeable by the next take", async () => {
    // A world types words the pool never confirms, and the app ends: its
    // writer is gone and its record is on the device.
    const dead = await startWorld({
      name: "journal-unit",
      userId: FIRST_ACCOUNT,
    });
    await dead.rig.type(dead.edits.append(0, "vn2b"));
    await dead.rig.drive();
    expect(await journalKeys()).toHaveLength(1);
    locks.releaseAll();
    faulty = installFaultyIndexedDb("cuts");

    // The next launch loads the journal again: a writer of its own.
    vi.resetModules();
    const { heldBodyJournal: journal } =
      await import("@/lib/persist/held-body-journal");
    const epicId = dead.epicId;

    // The first take rewrites the record under this journal's writer; nothing
    // places it, so it is given back: the journal's own record, neither held
    // nor taken.
    const first = await journal.take(FIRST_ACCOUNT, epicId);
    expect(first?.bodies).toHaveLength(1);
    if (first === null) throw new Error("expected the record");
    journal.abandon(first);

    // The next take reads the record and its transaction then aborts.
    faulty.armAfterRead((write) => write === 1);
    await expect(journal.take(FIRST_ACCOUNT, epicId)).rejects.toThrow();
    expect(faulty.writes()).toBe(1);

    // The one after it finds the record again, with its edits.
    faulty.armAfterRead(() => false);
    const again = await journal.take(FIRST_ACCOUNT, epicId);
    expect(again?.bodies).toHaveLength(1);
    expect(again?.bodies[0]?.edits).toHaveLength(
      first.bodies[0]?.edits.length ?? 0,
    );
  }, 20_000);
});
