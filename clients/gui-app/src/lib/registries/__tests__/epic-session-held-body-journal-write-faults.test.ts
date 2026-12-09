/**
 * Device copy of words: failed and refused journal writes.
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

describe("failed and refused journal writes", () => {
  it("a failed write of a run's first record is retried, and the next open places every word", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const held = (suite.timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });

    suite.faulty.arm((write) => write === 1);
    await first.rig.type(first.edits.append(0, WORDS));
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));
    expect(await journalKeys()).toEqual([]);

    // The next word's write waits for the retry round, which carries both.
    await first.rig.type(first.edits.append(0, MORE));
    expect(suite.faulty.writes()).toBe(1);
    expect(await journalKeys()).toEqual([]);
    held.fire(RETRY_WAITS_MS[0]);
    await waitFor(async () => expect((await journalKeys()).length).toBe(2));
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() => {
      const shown = second.rig.snapshot().shown ?? [];
      expect(second.occurrences(shown, WORDS)).toBe(1);
      expect(second.occurrences(shown, MORE)).toBe(1);
    });
    await second.rig.poolAnswers(undefined, undefined);
    const { pool } = second.rig.snapshot();
    expect(second.occurrences(pool, WORDS)).toBe(1);
    expect(second.occurrences(pool, MORE)).toBe(1);
  }, 20_000);

  it("storage that refuses every write for 10 s while the person types is tried once per round, and every word is restorable once it frees", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const held = (suite.timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    const words = [WORDS, MORE, "vn2d", "vn2e"];

    suite.faulty.arm(() => true);
    // Each round makes one write transaction; words typed during the wait add
    // none.
    await first.rig.type(first.edits.append(0, words[0] ?? ""));
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));
    expect(suite.faulty.writes()).toBe(1);
    for (const [round, wait] of RETRY_WAITS_MS.slice(0, 3).entries()) {
      await first.rig.type(first.edits.append(0, words[round + 1] ?? ""));
      expect(suite.faulty.writes()).toBe(round + 1);
      held.fire(wait);
      const next = RETRY_WAITS_MS[round + 1];
      await waitFor(() => expect(held.pending(next)).toBe(1));
      expect(suite.faulty.writes()).toBe(round + 2);
    }
    expect(await journalKeys()).toEqual([]);

    suite.faulty.arm(() => false);
    held.fire(RETRY_WAITS_MS[3]);
    await waitFor(async () =>
      expect((await journalKeys()).length).toBe(words.length),
    );
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    const together = line(...words);
    await waitFor(() => expect(second.rig.snapshot().shown).toEqual(together));
    await second.rig.poolAnswers(undefined, undefined);
    expect(second.rig.snapshot().pool).toEqual(together);
  }, 30_000);

  it("a write whose database does not open is kept and lands on the next round", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const held = (suite.timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const discarded = (await journalKeys()).map((key) => key[4]);

    // The browser closes the connection, and the next open is refused.
    suite.faulty.dropConnections(true);
    suite.faulty.failNextOpen();
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));
    expect((await journalKeys()).map((key) => key[4])).toEqual(discarded);

    const reopened = await first.open();
    await reopened.type(first.edits.append(0, MORE));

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
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(0);
  }, 20_000);

  it("a connection the browser closed is opened again by the next round, and the write lands", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const held = (suite.timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const before = (await journalKeys()).length;

    // No close event reaches the journal: its next transaction throws.
    suite.faulty.dropConnections(false);
    await first.rig.type(first.edits.append(0, MORE));
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));
    held.fire(RETRY_WAITS_MS[0]);
    await waitFor(async () =>
      expect((await journalKeys()).length).toBeGreaterThan(before),
    );
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS, MORE)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS, MORE));
    expect(second.occurrences(end.shown ?? [], MORE)).toBe(1);
  }, 20_000);
});
