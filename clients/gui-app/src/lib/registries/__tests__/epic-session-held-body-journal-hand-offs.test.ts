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
} from "@/lib/registries/test-support/held-body-worlds";
import {
  WORDS,
  endProcess,
  nextName,
  startWorldWhileJournalHeld,
  suite,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { describe, expect, it } from "vitest";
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
