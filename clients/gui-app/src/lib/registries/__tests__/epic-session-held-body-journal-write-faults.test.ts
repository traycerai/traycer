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
});
