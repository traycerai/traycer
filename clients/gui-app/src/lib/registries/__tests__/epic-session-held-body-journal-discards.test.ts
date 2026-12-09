/**
 * Device copy of words: the person's discard and the release of a task.
 *
 * One "world" is one app instance: fresh modules, so a fresh registry,
 * controller, stores and journal (see `held-body-worlds.ts`). A process end
 * abandons a world without running any of its teardown, keeps the IndexedDB,
 * and lets go of the locks the world held. The shared hooks and helpers are in
 * `held-body-journal-suite.ts`.
 */
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  writesToServers,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  MORE,
  RETRY_WAITS_MS,
  WORDS,
  endProcess,
  nextName,
  suite,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import { describe, expect, it } from "vitest";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { waitFor } from "@testing-library/react";

installHeldBodyJournalSuiteHooks();

describe("the person's discard and the release of a task", () => {
  it("Discard from the quit sheet removes the device copy", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);

    first.registry.drainEpicUnsyncedEdits(first.epicId);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(second.rig)).toBe(0);
  }, 20_000);

  it("a discard whose write fails, then the task reopened and typed into: the new words keep their device copy and the discarded ones never come back", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const held = (suite.timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    // A record is named by its last key part; its writer part can change.
    const discarded = (await journalKeys()).map((key) => key[4]);

    // "Discard and move": the unsynced edits and the device copy are
    // discarded, then the move releases the session.
    suite.faulty.arm((write) => write === 1);
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));

    const reopened = await first.open();
    await reopened.type(first.edits.append(0, MORE));
    held.fire(RETRY_WAITS_MS[0]);
    // The retry removes the discarded record and writes the new one.
    await waitFor(async () => {
      const keys = (await journalKeys()).map((key) => key[4]);
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.some((key) => discarded.includes(key))).toBe(false);
    });
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(MORE)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(MORE));
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(0);
  }, 20_000);

  it("Discard and move with no storage fault: the discarded words never come back", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);

    const writesBefore = suite.faulty.writes();
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() =>
      expect(suite.faulty?.writes()).toBeGreaterThan(writesBefore),
    );
    await journalKeys();
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(second.rig)).toBe(0);
    expect(await journalKeys()).toEqual([]);
  }, 20_000);

  it("a discard whose write fails, then words typed after the reopen and the task left: the retry keeps them and drops the discarded ones", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const held = (suite.timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const discarded = (await journalKeys()).map((key) => key[4]);

    suite.faulty.arm((write) => write === 1);
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));

    const reopened = await first.open();
    await reopened.type(first.edits.append(0, MORE));
    first.registry.releaseOpenEpicSession(first.epicId);
    held.fire(RETRY_WAITS_MS[0]);
    await waitFor(async () => {
      const keys = (await journalKeys()).map((key) => key[4]);
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.some((key) => discarded.includes(key))).toBe(false);
    });
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(MORE)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(MORE));
    expect(second.occurrences(end.shown ?? [], MORE)).toBe(1);
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(0);
  }, 20_000);

  it("a discard whose write fails while the task's release lands on its own: the discarded words never come back", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const held = (suite.timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);

    suite.faulty.arm((write) => write === 1);
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    // The release is a later turn, so its write is a transaction of its own.
    await Promise.resolve();
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));

    held.fire(RETRY_WAITS_MS[0]);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(second.rig)).toBe(0);
  }, 20_000);

  it("a discard while a take is in flight: the words typed before it are gone, and the taken words stay owed for the next open", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.type(second.edits.append(0, MORE));
    await waitFor(async () =>
      expect((await journalKeys()).length).toBeGreaterThan(1),
    );

    // The window's take of the other tab's words is held at the journal's read.
    const release = suite.locks.holdQueries();
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(async () =>
      expect((await journalKeys()).some((key) => key[3] === "")).toBe(true),
    );
    await second.rig.drive();

    second.peekHandle()?.store.getState().discardUnsyncedEdits();
    second.registry.discardEpicDeviceCopy(second.epicId);
    release();
    await second.rig.drive();
    endProcess();

    const third = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(third.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await third.rig.poolAnswers(undefined, undefined);
    const end = third.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(third.occurrences(end.shown ?? [], MORE)).toBe(0);
  }, 20_000);
});
