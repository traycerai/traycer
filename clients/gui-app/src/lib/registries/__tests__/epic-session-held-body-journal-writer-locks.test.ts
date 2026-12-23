/**
 * Device copy of words: the writer lock: live tabs, refused locks and no Web Locks.
 *
 * One "world" is one app instance: fresh modules, so a fresh registry,
 * controller, stores and journal (see `held-body-worlds.ts`). A process end
 * abandons a world without running any of its teardown, keeps the IndexedDB,
 * and lets go of the locks the world held. The shared hooks and helpers are in
 * `held-body-journal-suite.ts`.
 */
import {
  FIRST_ACCOUNT,
  type World,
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
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { describe, expect, it } from "vitest";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { waitFor } from "@testing-library/react";

installHeldBodyJournalSuiteHooks();

describe("the writer lock: live tabs, refused locks and no Web Locks", () => {
  it("A live tab keeps its words; a second tab places nothing until the writer's lock is free, then places them once", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const firstTabLocks = suite.locks.heldNames();
    expect(firstTabLocks.length).toBeGreaterThan(0);
    const recordsBefore = await journalKeys();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(second.rig)).toBe(0);
    expect(await journalKeys()).toEqual(recordsBefore);

    // The first tab crashes; the already-open second window claims its words.
    suite.locks.release(firstTabLocks);
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("two windows with the task open never both place handed-off words", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    const third = await startWorld({ name, userId: FIRST_ACCOUNT });
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(third.rig.snapshot().shown).toEqual(line());

    first.registry.releaseOpenEpicSession(first.epicId);

    const placed = (world: World): boolean =>
      world.rig.snapshot().shown?.join("") === line(WORDS).join("");
    await waitFor(() => expect([second, third].filter(placed)).toHaveLength(1));
    const taker = placed(second) ? second : third;
    const other = taker === second ? third : second;
    await taker.rig.poolAnswers(undefined, undefined);
    await other.rig.drive();

    expect(taker.rig.snapshot().pool).toEqual(line(WORDS));
    expect(other.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(other.rig)).toBe(0);
  }, 20_000);

  it("a tab that leaves without the person's discard keeps the words", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const recordsBefore = (await journalKeys()).length;

    const held = (suite.timeouts ??= captureTimeouts(
      [30_000],
      "open-epic/session-registry.ts",
    ));
    first.closeTab();
    expect(held.fire(30_000)).toBe(1);
    expect(first.peekSession(first.epicId)).toBeNull();
    expect((await journalKeys()).length).toBe(recordsBefore);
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

  it("a refused writer lock keeps the words in memory only: nothing is written, and nothing is taken", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();
    const kept = await journalKeys();

    const allow = suite.locks.refuseRequests();
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    // A dead writer's record is not taken by an instance that holds no lock.
    expect(second.rig.snapshot().shown).toEqual(line());
    await second.rig.type(second.edits.append(0, MORE));
    expect(second.rig.poolDelivery()).toMatchObject({
      inFlight: true,
      owed: true,
    });
    expect(second.rig.snapshot().shown).toEqual(line(MORE));
    expect(await journalKeys()).toEqual(kept);
    endProcess();
    allow();

    // The words typed while the lock was refused were never kept.
    const third = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(third.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await third.rig.poolAnswers(undefined, undefined);
    const end = third.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(third.occurrences(end.shown ?? [], MORE)).toBe(0);
  }, 20_000);

  it("without Web Locks a second live tab takes nothing of the first tab's words", async () => {
    const name = nextName();
    suite.locks.remove();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const kept = await journalKeys();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(second.rig)).toBe(0);
    expect(await journalKeys()).toEqual(kept);
  }, 20_000);
});
