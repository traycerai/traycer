/**
 * Device copy of words: a computer or the pool refuses the task, or it is deleted.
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
  RESTORE_HOLD_MS,
  WORDS,
  endProcess,
  nextName,
  suite,
  startWorldWhileJournalHeld,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { describe, expect, it } from "vitest";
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

describe("lost access and a deleted task", () => {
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
});
