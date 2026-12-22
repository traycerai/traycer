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
  WORDS,
  endProcess,
  nextName,
  suite,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { describe, expect, it } from "vitest";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { waitFor } from "@testing-library/react";

installHeldBodyJournalSuiteHooks();

describe("failed and refused journal writes", () => {
  it("commits the first batch with the later batch when storage becomes available at rollover", async () => {
    const name = nextName();
    const faults = (suite.faulty = installFaultyIndexedDb("cuts"));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    const earlier = Array.from({ length: 32 }, (_, index) => `batch${index}`);

    faults.arm(() => true);
    for (const word of earlier)
      await first.rig.type(first.edits.append(0, word));
    await waitFor(() => expect(faults.writes()).toBeGreaterThan(1));
    expect(await journalKeys()).toEqual([]);

    faults.arm(() => false);
    await first.rig.type(first.edits.append(0, MORE));
    await waitFor(async () => expect(await journalKeys()).toHaveLength(2));
    expect(faults.writes()).toBe(1);
    endProcess();

    const reopened = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(reopened.rig.snapshot().shown).toEqual(line(...earlier, MORE)),
    );
  }, 20_000);

  it("restores edits once when a later edit lets the drain recover before process end", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });

    suite.faulty.arm((write) => write <= 2);
    await first.rig.type(first.edits.append(0, WORDS));
    await waitFor(() => expect(suite.faulty?.writes()).toBe(2));
    expect(await journalKeys()).toEqual([]);

    suite.faulty.arm(() => false);
    await first.rig.type(first.edits.append(0, MORE));
    await waitFor(async () => {
      expect(suite.faulty?.writes()).toBe(1);
      expect(await journalKeys()).not.toEqual([]);
    });

    endProcess();
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() => {
      const shown = second.rig.snapshot().shown ?? [];
      expect(second.occurrences(shown, WORDS)).toBe(1);
      expect(second.occurrences(shown, MORE)).toBe(1);
    });
  }, 20_000);

  it("heldBodyJournal.flush() awaits an in-flight write and resolves immediately after a failed-idle drain", async () => {
    const name = nextName();
    const faults = (suite.faulty = installFaultyIndexedDb("cuts"));
    const world = await startWorld({ name, userId: FIRST_ACCOUNT });
    const registry = world.registry.__getOpenEpicRegistryForTests();

    // 1. In-flight write: flush() waits until the held IndexedDB write commits.
    const pending = faults.holdNextWrite();
    let flushed = false;
    await world.rig.type(world.edits.append(0, WORDS));
    await waitFor(() => expect(pending.parked()).toBe(true));
    const flushPromise = registry.flushHeldBodyJournal().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);
    pending.release();
    await flushPromise;
    expect(flushed).toBe(true);
    expect(await journalKeys()).toHaveLength(1);

    // 2. Failed-idle drain: flush() resolves without rejecting or re-triggering broken writes.
    faults.arm(() => true);
    await world.rig.type(world.edits.append(0, MORE));
    await waitFor(() => expect(faults.writes()).toBeGreaterThan(0));
    const writesAfterFailure = faults.writes();
    await expect(registry.flushHeldBodyJournal()).resolves.toBeUndefined();
    expect(faults.writes()).toBe(writesAfterFailure);
  }, 20_000);
});
