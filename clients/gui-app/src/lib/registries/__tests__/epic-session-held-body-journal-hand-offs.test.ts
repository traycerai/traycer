/**
 * Device copy of words: hand-offs of words between windows.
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
  startWorldWhileJournalHeld,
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

describe("hand-offs of words between windows", () => {
  it("a window transfer hands the words to the window that has the task open, which places them once", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    expect(second.rig.snapshot().shown).toEqual(line());

    first.registry.releaseOpenEpicSession(first.epicId);

    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("a hand-off no window takes stays for the same account's next open", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);

    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(async () => {
      const keys = await journalKeys();
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.every((key) => key[3] === "")).toBe(true);
    });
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

  it("a hand-off whose write fails, then the task reopened: the retried hand-off leaves the reopened window's words with it", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const held = (suite.timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);

    suite.faulty.arm((write) => write === 1);
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));

    const reopened = await first.open();
    await reopened.type(first.edits.append(0, MORE));
    const writesBefore = suite.faulty.writes();
    held.fire(RETRY_WAITS_MS[0]);
    await waitFor(() =>
      expect(suite.faulty?.writes()).toBeGreaterThan(writesBefore),
    );
    await waitFor(async () => expect((await journalKeys()).length).toBe(2));

    // Both words stay with the window that reopened the task.
    const keys = await journalKeys();
    expect(keys.every((key) => key[3] !== "")).toBe(true);
    const other = await startWorld({ name, userId: FIRST_ACCOUNT });
    await other.rig.drive();
    expect(other.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(other.rig)).toBe(0);
  }, 20_000);

  it("a discard that lands late leaves the words another window handed off meanwhile", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const held = (suite.timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const discarded = (await journalKeys()).map((key) => key[4]);
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });

    suite.faulty.arm((write) => write === 1);
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));

    // The other window types its own words and leaves the task.
    await second.rig.type(second.edits.append(0, MORE));
    second.registry.releaseOpenEpicSession(second.epicId);
    await waitFor(async () => {
      const keys = await journalKeys();
      expect(keys.some((key) => key[3] === "")).toBe(true);
    });

    held.fire(RETRY_WAITS_MS[0]);
    await waitFor(async () => {
      const keys = (await journalKeys()).map((key) => key[4]);
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.some((key) => discarded.includes(key))).toBe(false);
    });
    endProcess();

    const third = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() => expect(third.rig.snapshot().shown).toEqual(line(MORE)));
    await third.rig.poolAnswers(undefined, undefined);
    const end = third.rig.snapshot();
    expect(end.pool).toEqual(line(MORE));
    expect(third.occurrences(end.shown ?? [], MORE)).toBe(1);
    expect(third.occurrences(end.shown ?? [], WORDS)).toBe(0);
  }, 20_000);

  it("the task closed in one window mid-take and opened in another that sees that window alive: the second shows the words once", async () => {
    const name = nextName();
    const dead = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(dead);
    endProcess();

    const { world: closing, release } = await startWorldWhileJournalHeld(
      { name, userId: FIRST_ACCOUNT },
      () => suite.locks.holdQueries(),
    );
    // The window's take of the dead window's words is still reading when the
    // person closes the task there.
    closing.registry.releaseOpenEpicSession(closing.epicId);
    release();
    await closing.rig.drive();

    // The closing window stays alive: its lock is held.
    const opening = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(opening.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await opening.rig.poolAnswers(undefined, undefined);
    const end = opening.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(opening.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);
});
