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
  type World,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  MORE,
  RESTORE_HOLD_MS,
  WORDS,
  endProcess,
  nextName,
  suite,
  startWorldWhileJournalHeld,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { describe, expect, it, vi } from "vitest";
import type { ClaimedBody } from "@/lib/persist/held-body-journal";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import type { FirstServer } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { waitFor } from "@testing-library/react";

installHeldBodyJournalSuiteHooks();

async function typeOnComputer(world: World): Promise<void> {
  await world.rig.type(world.edits.append(0, WORDS));
  await waitFor(async () =>
    expect((await journalKeys()).length).toBeGreaterThan(0),
  );
}

describe("the person's discard and the release of a task", () => {
  it.each([
    ["pool access loss", { accessLost: true }],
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
        { name, userId: FIRST_ACCOUNT, startsOnPool: true },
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

  it("computer access loss keeps the device copy, hides the editor, and restores once on reopen", async () => {
    const name = nextName();
    const first = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      staysOnComputer: true,
    });
    await typeOnComputer(first);
    const keysBefore = (await journalKeys()).length;
    expect(keysBefore).toBeGreaterThan(0);

    await first.rig.sourceRevokesAccess();
    expect(first.rig.snapshot().shown).toBeNull();
    expect((await journalKeys()).length).toBe(keysBefore);
    endProcess();

    const reopened = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(reopened.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await reopened.rig.poolAnswers(undefined, undefined);
    expect(reopened.rig.snapshot().pool).toEqual(line(WORDS));
    expect(
      reopened.occurrences(reopened.rig.snapshot().shown ?? [], WORDS),
    ).toBe(1);
  }, 20_000);

  it("computer access loss that recovers on the same handle restores the kept words", async () => {
    const name = nextName();
    const first = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      staysOnComputer: true,
    });
    await typeOnComputer(first);
    expect((await journalKeys()).length).toBeGreaterThan(0);

    // Computer revokes access, fencing the live cuts without purging IndexedDB.
    await first.rig.sourceRevokesAccess();
    expect(first.rig.snapshot().shown).toBeNull();

    // Access returns on the same live handle: held words are retaken and placed once.
    await first.rig.sourceRestoresAccess();
    await waitFor(() =>
      expect(first.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    expect(first.occurrences(first.rig.snapshot().shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("words still waiting for their document when a computer's access goes and returns are placed once, also on the next computer", async () => {
    const name = nextName();
    const first = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      staysOnComputer: true,
    });
    await typeOnComputer(first);
    endProcess();

    suite.timeouts = captureTimeouts([RESTORE_HOLD_MS], "open-epic/");
    const document = Promise.withResolvers<void>();
    const serving = Promise.withResolvers<FirstServer>();
    const takes: Promise<readonly ClaimedBody[]>[] = [];
    const opening = startWorld({
      name,
      userId: FIRST_ACCOUNT,
      staysOnComputer: true,
      afterRestart: true,
      seedGate: document.promise,
      beforeFirstDocument: serving.resolve,
      observeHeldBodyTake: (take) => takes.push(take),
    });
    const server = await serving.promise;
    expect(takes).toHaveLength(1);
    expect(await takes[0]).toHaveLength(1);

    // The words are taken from the device and wait for the document.
    await server.revokeAccess();
    await server.restoreAccess();
    await waitFor(() => expect(takes).toHaveLength(2));
    expect(await takes[1]).toHaveLength(1);
    document.resolve();
    const reopened = await opening;
    await waitFor(() =>
      expect(reopened.rig.snapshot().shown).toEqual(line(WORDS)),
    );

    await reopened.rig.otherComputerSeeds({ paragraphs: line(), position: 72 });
    await waitFor(() =>
      expect(reopened.rig.snapshot().computer.join(" ")).toContain(WORDS),
    );
    await reopened.rig.drive();
    expect(reopened.rig.snapshot()).toMatchObject({
      shown: line(WORDS),
      computer: line(WORDS),
    });
  }, 20_000);

  it("the task closed on a computer's access loss and opened again in the same window shows the words once", async () => {
    const name = nextName();
    const first = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      staysOnComputer: true,
    });
    await typeOnComputer(first);

    await first.rig.sourceRevokesAccess();
    first.closeTab();
    first.registry.releaseOpenEpicSessionIfUnused(first.epicId, "keep", null);
    expect(first.peekHandle()).toBeNull();
    expect((await journalKeys()).length).toBeGreaterThan(0);

    const reopened = await first.open();
    await waitFor(() => expect(reopened.snapshot().shown).toEqual(line(WORDS)));
    await reopened.drive();
    expect(reopened.snapshot().shown).toEqual(line(WORDS));
  }, 20_000);

  it("computer access loss after a journal write failure drains and restores once storage recovers", async () => {
    const name = nextName();
    const faulty = (suite.faulty = installFaultyIndexedDb("cuts"));
    const first = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      staysOnComputer: true,
    });

    // Fail the initial journal writes so the batch remains dirty in memory.
    faulty.arm(() => true);
    await first.rig.type(first.edits.append(0, WORDS));
    await waitFor(() => expect(faulty.writes()).toBeGreaterThanOrEqual(2));
    expect(await journalKeys()).toEqual([]);

    // Computer revokes access while the batch is still dirty/unpersisted.
    await first.rig.sourceRevokesAccess();

    // Storage recovers, and access returns on the same handle: take() drains
    // the dirty batch and restores the words.
    faulty.arm(() => false);
    await first.rig.sourceRestoresAccess();
    await waitFor(() =>
      expect(first.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    expect(first.occurrences(first.rig.snapshot().shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("a refusal while the window follows a moved task keeps the words, and the next open shows them again", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const recordsBefore = (await journalKeys()).length;
    first.followMovedTask("host-a");
    // Traycer cloud proves the role while the words are still on their way.
    first.peekHandle()?.store.setState({
      permissionRole: "owner",
      hostTransportStatus: "open",
    });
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
