/**
 * Device copy of words: a restore into a task already open.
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
} from "@/lib/registries/test-support/held-body-worlds";
import {
  MORE,
  RESTORE_HOLD_MS,
  WORDS,
  endProcess,
  nextName,
  suite,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import {
  copyJournalRecordsTo,
  journalKeys,
} from "@/lib/persist/test-support/held-body-journal-reader";
import { describe, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";

installHeldBodyJournalSuiteHooks();

describe("a restore into a task already open", () => {
  it("the same record kept twice is placed once", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    await copyJournalRecordsTo("");
    expect((await journalKeys()).length).toBe(2);
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("a second tab that closes with owed words while this one types: this tab places them, read-only meanwhile, and keeps its own word", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const firstLocks = suite.locks.heldNames();
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    await second.rig.type(second.edits.append(0, MORE));
    const suspendedBefore = second.rig.snapshot().suspensions.length;

    // The other tab's process ends: its lock is let go.
    suite.locks.release(firstLocks);
    await waitFor(() =>
      expect(second.occurrences(second.rig.snapshot().shown ?? [], WORDS)).toBe(
        1,
      ),
    );
    await waitFor(() =>
      expect(second.rig.snapshot().suspensions.slice(suspendedBefore)).toEqual([
        `${POOL_HOST_ID}:true`,
        `${POOL_HOST_ID}:false`,
      ]),
    );
    await second.rig.poolAnswers(undefined, undefined);
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    for (const text of [end.shown ?? [], end.pool]) {
      expect(second.occurrences(text, WORDS)).toBe(1);
      expect(second.occurrences(text, MORE)).toBe(1);
    }
  }, 20_000);

  it("a hand-off that arrives while the first open's install is still to come has no bound over placing, and the first install places the kept and the handed-off words once each", async () => {
    const name = nextName();
    const dead = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(dead);
    endProcess();

    const held = (suite.timeouts ??= captureTimeouts(
      [RESTORE_HOLD_MS],
      "open-epic/session-registry.ts",
    ));
    const kept = (await journalKeys()).map((key) => key[3]);
    const gate = Promise.withResolvers<void>();
    // The first open read its records in time; its first install is still
    // waiting for the body, so its words are not placed yet.
    const opening = startWorld({
      name,
      userId: FIRST_ACCOUNT,
      seedGate: gate.promise,
    });
    await waitFor(async () => {
      const writers = (await journalKeys()).map((key) => key[3]);
      expect(writers.some((writer) => !kept.includes(writer))).toBe(true);
    });

    // Another window has the task open with unsent words and closes it.
    const recordsBefore = (await journalKeys()).length;
    const other = await startWorld({ name, userId: FIRST_ACCOUNT });
    await other.rig.type(other.edits.append(0, MORE));
    await waitFor(async () =>
      expect((await journalKeys()).length).toBe(recordsBefore + 1),
    );
    other.registry.releaseOpenEpicSession(other.epicId);
    await waitFor(async () =>
      expect((await journalKeys()).some((key) => key[3] === "")).toBe(false),
    );

    // The hand-off's read answered, and no bound is left over its placement.
    await waitFor(() => expect(held.pending(RESTORE_HOLD_MS)).toBe(0));
    gate.resolve();
    const second = await opening;
    await waitFor(() => {
      const shown = second.rig.snapshot().shown ?? [];
      expect(second.occurrences(shown, WORDS)).toBe(1);
      expect(second.occurrences(shown, MORE)).toBe(1);
    });
    // Both batches' records are still on the device, until the pool confirms.
    expect(await journalKeys()).toHaveLength(recordsBefore + 1);
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(second.occurrences(end.pool, WORDS)).toBe(1);
    expect(second.occurrences(end.pool, MORE)).toBe(1);
  }, 20_000);

  it("two hand-offs close together are one window: the body goes read-only once and both batches are placed", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const third = await startWorld({ name, userId: FIRST_ACCOUNT });
    await third.rig.type(third.edits.append(0, MORE));
    await waitFor(async () => expect((await journalKeys()).length).toBe(2));
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());

    const release = suite.locks.holdQueries();
    first.registry.releaseOpenEpicSession(first.epicId);
    third.registry.releaseOpenEpicSession(third.epicId);
    await waitFor(async () =>
      expect((await journalKeys()).every((key) => key[3] === "")).toBe(true),
    );
    await second.rig.drive();
    release();
    await waitFor(() => {
      const shown = second.rig.snapshot().shown ?? [];
      expect(second.occurrences(shown, WORDS)).toBe(1);
      expect(second.occurrences(shown, MORE)).toBe(1);
    });
    expect(second.rig.snapshot().suspensions).toEqual([
      `${POOL_HOST_ID}:true`,
      `${POOL_HOST_ID}:false`,
    ]);
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(second.occurrences(end.pool, WORDS)).toBe(1);
    expect(second.occurrences(end.pool, MORE)).toBe(1);
  }, 20_000);
});
