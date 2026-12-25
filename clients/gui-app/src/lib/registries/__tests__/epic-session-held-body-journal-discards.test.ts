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
  WORDS,
  endProcess,
  nextName,
  suite,
  startWorldWhileJournalHeld,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { describe, expect, it, vi } from "vitest";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { waitFor } from "@testing-library/react";

installHeldBodyJournalSuiteHooks();

describe("the person's discard and the release of a task", () => {
  it.each([
    ["access loss", { accessLost: true }],
    [
      "task deletion",
      {
        epicDeleted: {
          deletedByDisplayName: null,
          deletedByTraycerUserId: null,
        },
      },
    ],
  ] as const)(
    "%s purges an unplaced recovery before the next open",
    async (_label, terminalState) => {
      const name = nextName();
      const faulty = (suite.faulty = installFaultyIndexedDb("cuts"));
      const first = await startWorld({ name, userId: FIRST_ACCOUNT });
      await typeAndNeverConfirm(first);
      endProcess();

      const { world: recovering, release } = await startWorldWhileJournalHeld(
        { name, userId: FIRST_ACCOUNT },
        () => suite.locks.holdQueries(),
      );
      const handle = recovering.peekHandle();
      if (handle === null) throw new Error("expected the recovery session");
      if ("accessLost" in terminalState) faulty.arm((write) => write === 1);
      handle.store.setState(terminalState);
      if ("accessLost" in terminalState)
        handle.store.setState({ accessLost: false });
      await waitFor(async () => expect(await journalKeys()).toEqual([]));
      if ("accessLost" in terminalState)
        expect(faulty.writes()).toBeGreaterThan(1);
      release();
      await recovering.rig.drive();
      expect(recovering.rig.snapshot().shown).toEqual(line());
      endProcess();

      const reopened = await startWorld({ name, userId: FIRST_ACCOUNT });
      await reopened.rig.drive();
      expect(reopened.rig.snapshot().shown).toEqual(line());
      expect(writesToServers(reopened.rig)).toBe(0);
      expect(await journalKeys()).toEqual([]);
    },
    20_000,
  );

  it("a refusal while the window follows a moved task keeps the words, and the next open shows them again", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const recordsBefore = (await journalKeys()).length;
    first.followMovedTask("host-a");
    first.peekHandle()?.store.setState({ accessLost: true });
    // As the access coordinator ends it.
    first.registry.releaseOpenEpicSession(first.epicId);
    first.closeTab();
    await first.rig.drive();
    expect((await journalKeys()).length).toBe(recordsBefore);
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    expect(second.rig.snapshot().pool).toEqual(line(WORDS));
  }, 20_000);

  it("closing the last task tab silently keeps its device copy, and the next open shows the words again", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    expect(first.registry.epicHasUnsyncedEdits(first.epicId)).toBe(true);
    const recordsBefore = (await journalKeys()).length;

    // No prompt and no discard: the tab just closes. Only timeouts are faked,
    // so the journal's IndexedDB keeps running.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      first.closeTab();
      await vi.advanceTimersByTimeAsync(30_001);
    } finally {
      vi.useRealTimers();
    }
    expect(first.peekHandle()).toBeNull();
    expect(recordsBefore).toBeGreaterThan(0);
    expect((await journalKeys()).length).toBe(recordsBefore);
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
  }, 20_000);

  it("a parked original save answers after Discard and leaves the device copy empty", async () => {
    const name = nextName();
    const faulty = (suite.faulty = installFaultyIndexedDb("cuts"));
    const parked = faulty.holdNextWrite();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    try {
      await first.rig.type(first.edits.append(0, WORDS));
      await waitFor(() => expect(parked.parked()).toBe(true));
      first.peekHandle()?.store.getState().discardUnsyncedEdits();
      first.registry.discardEpicDeviceCopy(first.epicId);
    } finally {
      parked.release();
    }
    await waitFor(async () => {
      expect(faulty.writes()).toBeGreaterThanOrEqual(2);
      expect(await journalKeys()).toEqual([]);
    });
    endProcess();

    const reopened = await startWorld({ name, userId: FIRST_ACCOUNT });
    await reopened.rig.drive();
    expect(reopened.rig.snapshot().shown).toEqual(line());
    expect(await journalKeys()).toEqual([]);
  }, 20_000);

  it("a discard whose write fails, then the task reopened and typed into: the new words keep their device copy and the discarded ones never come back", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    // A record is named by its last key part; its writer part can change.
    const discarded = (await journalKeys()).map((key) => key[4]);

    // "Discard and move": the unsynced edits and the device copy are
    // discarded, then the move releases the session.
    suite.faulty.arm((write) => write <= 2);
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() => expect(suite.faulty?.writes()).toBe(2));

    const reopened = await first.open();
    suite.faulty.arm(() => false);
    await reopened.type(first.edits.append(0, MORE));
    // The later edit drains the failed discard and its own device copy.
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
    const readsBefore = suite.locks.queryCalls();
    const release = suite.locks.holdQueries();
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() =>
      expect(suite.locks.queryCalls()).toBeGreaterThan(readsBefore),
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
