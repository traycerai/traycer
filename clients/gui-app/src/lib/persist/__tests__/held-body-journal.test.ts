/**
 * The journal's own take, driven without a registry: what a take whose
 * transaction fails leaves behind for the next one.
 */
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  installFaultyIndexedDb,
  type FaultyIndexedDb,
} from "@/lib/persist/test-support/faulty-indexed-db";
import {
  journalImages,
  journalKeys,
} from "@/lib/persist/test-support/held-body-journal-reader";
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

    const { createHeldBodyJournal } =
      await import("@/lib/persist/held-body-journal");
    const journal = createHeldBodyJournal();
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

  it("a take of owed images whose transaction aborts leaves the image takeable by the next take", async () => {
    const { createHeldBodyJournal } =
      await import("@/lib/persist/held-body-journal");
    faulty = installFaultyIndexedDb("pending-images");
    const journal = createHeldBodyJournal();
    journal.keepImage(FIRST_ACCOUNT, "epic-journal-unit", "artifact-1", {
      bytes: new Uint8Array([1, 2, 3]),
      src: "images/shot.png",
      attachmentHash: "b".repeat(64),
    });
    await waitFor(async () => expect(await journalImages()).toHaveLength(1));
    const [kept] = await journalImages();

    // The task is handed off: once it lands the record is nobody's, and this
    // window may take it like any other.
    journal.handOff(FIRST_ACCOUNT, "epic-journal-unit");
    await waitFor(async () => {
      const [now] = await journalImages();
      expect(now.key).not.toEqual(kept.key);
    });

    // A take in this window takes it, and its transaction aborts after the
    // read.
    faulty.armAfterRead((write) => write === 1);
    await expect(
      journal.takeImages(FIRST_ACCOUNT, "epic-journal-unit"),
    ).rejects.toThrow();
    expect(faulty.writes()).toBe(1);

    // The next take finds it again.
    faulty.armAfterRead(() => false);
    const again = await journal.takeImages(FIRST_ACCOUNT, "epic-journal-unit");
    expect(again).toHaveLength(1);
    expect(again[0]?.artifactId).toBe("artifact-1");
    expect("bytes" in (again[0]?.image ?? {})).toBe(true);
  }, 20_000);

  it("a take leaves an owed image of an artifact whose kept words it holds, or gave back, for the take that places them", async () => {
    // A window typed words the pool never confirmed and kept an owed image of
    // the same artifact; the app ends.
    const dead = await startWorld({
      name: "journal-unit-words",
      userId: FIRST_ACCOUNT,
    });
    await dead.rig.type(dead.edits.append(0, "vn2b"));
    await dead.rig.drive();
    expect(await journalKeys()).toHaveLength(1);
    const { createHeldBodyJournal } =
      await import("@/lib/persist/held-body-journal");
    createHeldBodyJournal().keepImage(
      FIRST_ACCOUNT,
      dead.epicId,
      dead.artifactId,
      {
        bytes: new Uint8Array([1, 2, 3]),
        src: "images/shot.png",
        attachmentHash: "b".repeat(64),
      },
    );
    await waitFor(async () => expect(await journalImages()).toHaveLength(1));
    locks.releaseAll();

    const journal = createHeldBodyJournal();
    const restore = await journal.take(FIRST_ACCOUNT, dead.epicId);
    if (restore === null) throw new Error("expected the kept words");

    // The words are taken and not yet placed: the image's node may be only in
    // them, so it waits.
    expect(await journal.takeImages(FIRST_ACCOUNT, dead.epicId)).toEqual([]);
    // Given back unplaced, they still wait for the take that places them.
    journal.abandon(restore);
    expect(await journal.takeImages(FIRST_ACCOUNT, dead.epicId)).toEqual([]);
    expect(await journalImages()).toHaveLength(1);
  }, 20_000);

  it("a sign-out keeps the images this window still owes: a take after it does not hand them out again", async () => {
    const { createHeldBodyJournal } =
      await import("@/lib/persist/held-body-journal");
    const journal = createHeldBodyJournal();
    journal.keepImage(FIRST_ACCOUNT, "epic-journal-unit", "artifact-1", {
      bytes: new Uint8Array([1, 2, 3]),
      src: "images/shot.png",
      attachmentHash: "b".repeat(64),
    });
    await waitFor(async () => expect(await journalImages()).toHaveLength(1));

    journal.forgetHeld();

    // The owner entry of the image outlives the sign-out, and so does its record.
    expect(
      await journal.takeImages(FIRST_ACCOUNT, "epic-journal-unit"),
    ).toEqual([]);
    expect(await journalImages()).toHaveLength(1);
  }, 20_000);
});
