/**
 * Words no server confirmed are kept on the device, per account, and come back
 * once, where they were typed, the next time that account opens the task there.
 *
 * One "world" is one app instance: fresh modules, so a fresh registry,
 * controller, stores and journal. A process end abandons a world without
 * running any of its teardown, keeps the IndexedDB, and lets go of the locks
 * the world held. The servers' frames are scripted (see
 * `epic-session-held-body-release-rig.ts`).
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  deleteDatabaseWhenClosed,
  installFreshIndexedDb,
} from "@/lib/composer/__tests__/fake-idb";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  installFaultyIndexedDb,
  type FaultyIndexedDb,
} from "@/lib/persist/test-support/faulty-indexed-db";
import {
  copyJournalRecordsTo,
  journalKeys,
} from "@/lib/persist/test-support/held-body-journal-reader";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ReleaseRig } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import type { RecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import {
  FIRST_ACCOUNT,
  line,
  restoreLastWorld,
  SECOND_ACCOUNT,
  startWorld,
  writesToServers,
  type World,
  type WorldOptions,
} from "@/lib/registries/test-support/held-body-worlds";

const WORDS = "vn2b";
const MORE = "vn2c";

/** The bound on how long a body's install waits for the device copy. */
const RESTORE_HOLD_MS = 5_000;
/** The waits between a failed journal write and its next attempt. */
const RETRY_WAITS_MS = [1_000, 2_000, 4_000, 8_000] as const;

let locks: FakeWebLocks;
let timeouts: CapturedTimeouts | null = null;
let faulty: FaultyIndexedDb | null = null;
let serial = 0;

beforeEach(() => {
  installFreshIndexedDb();
  locks = installFakeWebLocks();
});

afterEach(() => {
  cleanup();
  restoreLastWorld();
  locks.releaseAll();
  locks.restore();
  timeouts?.restore();
  timeouts = null;
  faulty?.restore();
  faulty = null;
});

/**
 * A world whose journal is held from its start by `hold` (its answer lets the
 * journal go). The bodies' install wait is ended at its bound, so the task
 * opens without what the journal has not yet given.
 */
async function startWorldWhileJournalHeld(
  options: WorldOptions,
  hold: () => () => void,
): Promise<{ readonly world: World; readonly release: () => void }> {
  const release = hold();
  const held = (timeouts ??= captureTimeouts(
    [RESTORE_HOLD_MS],
    "open-epic/session-registry.ts",
  ));
  const opening = startWorld(options);
  await waitFor(() => expect(held.pending(RESTORE_HOLD_MS)).toBeGreaterThan(0));
  held.fire(RESTORE_HOLD_MS);
  return { world: await opening, release };
}

function nextName(): string {
  serial += 1;
  return `journal-${String(serial)}`;
}

/** What the world's pool lanes were sent, merged. */
function sentToPool(rig: ReleaseRig): Uint8Array {
  const pool = rig.transportSpy.sessions.at(1);
  if (pool === undefined) throw new Error("expected the pool's session");
  return Y.mergeUpdates(
    pool.bodyLanes.flatMap((lane) => lane.updates.map(({ update }) => update)),
  );
}

/** The window types words and the pool never confirms them. */
async function typeAndNeverConfirm(world: World): Promise<void> {
  await world.rig.type(world.edits.append(0, WORDS));
  expect(world.rig.poolDelivery()).toMatchObject({
    inFlight: true,
    owed: true,
  });
  await waitFor(async () =>
    expect((await journalKeys()).length).toBeGreaterThan(0),
  );
}

/** Holds every body install of the world's workers, and every frame after it, until the answer. */
function holdInstalls(world: World): () => void {
  const answers = world.rig.transportSpy.workers.map((worker) =>
    worker.holdMainFramesFrom(
      (message) =>
        isMainToWorkerFrame(message) &&
        message.frame === "call" &&
        message.call.kind === "body/materialize",
    ),
  );
  return () => {
    for (const answer of answers) answer();
  };
}

/** The app ends: nothing of its teardown runs, and its locks are let go. */
function endProcess(): void {
  locks.releaseAll();
}

describe("words kept on the device", () => {
  it("Words the pool never confirmed come back once after the app is ended", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);

    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(end.shown).toEqual(line(WORDS));
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
  }, 20_000);

  it("Words the final save already stored appear once on the next open", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const sent = sentToPool(first.rig);
    endProcess();

    // The saved document, as the final save left it: every server the next
    // open reaches holds the words.
    const saved = first.paragraphBodyDoc(first.artifactId, line(), 3001);
    Y.applyUpdate(saved, sent);
    const head = Y.encodeStateAsUpdate(saved);
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      makeBody: first.makeBodyFromUpdate(head),
    });

    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.drive();
    const end = second.rig.snapshot();
    expect(end.shown).toEqual(line(WORDS));
    expect(end.pool).toEqual(line(WORDS));
    expect(writesToServers(second.rig)).toBe(0);
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
  }, 20_000);

  it("A live tab keeps its words; a second tab places nothing until the writer's lock is free, then places them once", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const firstTabLocks = locks.heldNames();
    expect(firstTabLocks.length).toBeGreaterThan(0);
    const recordsBefore = await journalKeys();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(second.rig)).toBe(0);
    expect(await journalKeys()).toEqual(recordsBefore);

    // The first tab goes away, and so does the second tab's run.
    locks.release(firstTabLocks);
    endProcess();

    const third = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(third.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await third.rig.poolAnswers(undefined, undefined);
    const end = third.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(third.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("Another account opening the task neither sees nor saves them; the first account's next open places them", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const recordsBefore = await journalKeys();
    endProcess();

    const other = await startWorld({ name, userId: SECOND_ACCOUNT });
    expect(other.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(other.rig)).toBe(0);
    expect(await journalKeys()).toEqual(recordsBefore);
    endProcess();

    const again = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(again.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await again.rig.poolAnswers(undefined, undefined);
    expect(again.rig.snapshot().pool).toEqual(line(WORDS));
  }, 20_000);

  it("Discard from the quit sheet removes the device copy", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);

    first.registry.drainEpicUnsyncedEdits(first.epicId);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(second.rig)).toBe(0);
  }, 20_000);

  it("Sign-out keeps the device copy; the same account's next open places it", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const recordsBefore = await journalKeys();

    render(createElement(first.Bridge, { children: null }));
    act(() => first.authStore.getState().setSignedOut());
    await waitFor(() => expect(first.peekSession(first.epicId)).toBeNull());
    expect(await journalKeys()).toEqual(recordsBefore);

    // The same account signs in again in the same app instance.
    const reopened = await first.open();
    await waitFor(() => expect(reopened.snapshot().shown).toEqual(line(WORDS)));
    await reopened.poolAnswers(undefined, undefined);
    const end = reopened.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(first.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("An expired sign-in whose renewal is refused keeps the device copy", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const recordsBefore = await journalKeys();

    // A refused renewal ends the cloud session and holds the stored identity:
    // the auth service moves the store to `unverified` for the same account.
    render(createElement(first.Bridge, { children: null }));
    act(() =>
      first.authStore.getState().setUnverifiedSession(
        {
          userId: FIRST_ACCOUNT,
          userName: FIRST_ACCOUNT,
          email: FIRST_ACCOUNT,
        },
        { userId: FIRST_ACCOUNT, username: FIRST_ACCOUNT },
      ),
    );
    expect(first.authStore.getState().status).toBe("unverified");
    expect(await journalKeys()).toEqual(recordsBefore);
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

  it("Typing before the restored words are placed cannot split the paragraph", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    // The edit is made the moment the pool's body is shown, so the first
    // install must already hold the restored words for it to land after them.
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      typeOnceShown: first.edits.append(0, MORE),
    });
    const together = line(WORDS, MORE);
    await waitFor(() => expect(second.rig.snapshot().shown).toEqual(together));
    // The restored words and the typed word go out as two batches.
    await second.rig.poolAnswers(undefined, undefined);
    await second.rig.poolAnswers(undefined, undefined);
    expect(second.rig.snapshot().pool).toEqual(together);
  }, 20_000);
});

describe("review of the device copy", () => {
  it("kept words are in the first install of the body, so typing starts on top of them", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    const release = locks.holdQueries();
    const opening = startWorld({ name, userId: FIRST_ACCOUNT });
    release();
    const second = await opening;
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    // The words were there before any editor could type: nothing was held.
    expect(second.rig.snapshot().suspensions).toEqual([]);

    await second.rig.type(second.edits.append(0, MORE));
    await second.rig.poolAnswers(undefined, undefined);
    await second.rig.poolAnswers(undefined, undefined);
    const together = line(WORDS, MORE);
    expect(second.rig.snapshot().shown).toEqual(together);
    expect(second.rig.snapshot().pool).toEqual(together);
  }, 20_000);

  it("a take that answers after the bound places nothing in this open, and the next open places the words once", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();

    const { world: second, release } = await startWorldWhileJournalHeld(
      { name, userId: FIRST_ACCOUNT },
      () => locks.holdQueries(),
    );
    // The document opened editable without the words the device has not given.
    expect(second.rig.snapshot().shown).toEqual(line());
    release();
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(second.rig.snapshot().suspensions).toEqual([]);
    endProcess();

    const third = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() =>
      expect(third.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await third.rig.poolAnswers(undefined, undefined);
    const end = third.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(third.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("a failed write of a run's first record is retried, and the next open places every word", async () => {
    const name = nextName();
    faulty = installFaultyIndexedDb("cuts");
    const held = (timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });

    faulty.arm((write) => write === 1);
    await first.rig.type(first.edits.append(0, WORDS));
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));
    expect(await journalKeys()).toEqual([]);

    // The next word's write waits for the retry round, which carries both.
    await first.rig.type(first.edits.append(0, MORE));
    expect(faulty.writes()).toBe(1);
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
    faulty = installFaultyIndexedDb("cuts");
    const held = (timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    const words = [WORDS, MORE, "vn2d", "vn2e"];

    faulty.arm(() => true);
    // Each round makes one write transaction; words typed during the wait add
    // none.
    await first.rig.type(first.edits.append(0, words[0] ?? ""));
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));
    expect(faulty.writes()).toBe(1);
    for (const [round, wait] of RETRY_WAITS_MS.slice(0, 3).entries()) {
      await first.rig.type(first.edits.append(0, words[round + 1] ?? ""));
      expect(faulty.writes()).toBe(round + 1);
      held.fire(wait);
      const next = RETRY_WAITS_MS[round + 1];
      await waitFor(() => expect(held.pending(next)).toBe(1));
      expect(faulty.writes()).toBe(round + 2);
    }
    expect(await journalKeys()).toEqual([]);

    faulty.arm(() => false);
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

  it("a write pending at sign-out is kept for the same account, and another account never sees it", async () => {
    const name = nextName();
    const { world: first, release } = await startWorldWhileJournalHeld(
      { name, userId: FIRST_ACCOUNT },
      () => locks.holdGrants(),
    );
    first.bindAccount(FIRST_ACCOUNT);
    await first.rig.type(first.edits.append(0, WORDS));
    expect(await journalKeys()).toEqual([]);

    render(createElement(first.Bridge, { children: null }));
    act(() => {
      first.authStore.getState().setSignedOut();
      first.bindAccount(null);
    });
    await waitFor(() => expect(first.peekSession(first.epicId)).toBeNull());
    release();
    await waitFor(async () =>
      expect((await journalKeys()).length).toBeGreaterThan(0),
    );

    // The same account signs in again and opens the task.
    first.bindAccount(FIRST_ACCOUNT);
    const reopened = await first.open();
    await waitFor(() => expect(reopened.snapshot().shown).toEqual(line(WORDS)));
    await reopened.poolAnswers(undefined, undefined);
    expect(reopened.snapshot().pool).toEqual(line(WORDS));
    endProcess();

    const other = await startWorld({ name, userId: SECOND_ACCOUNT });
    expect(other.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(other.rig)).toBe(0);
  }, 20_000);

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

  it("a tab that leaves without the person's discard keeps the words", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const recordsBefore = (await journalKeys()).length;

    first.closeTab();
    await waitFor(() => expect(first.peekSession(first.epicId)).toBeNull());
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

  it("a discard whose write fails, then the task reopened and typed into: the new words keep their device copy and the discarded ones never come back", async () => {
    const name = nextName();
    faulty = installFaultyIndexedDb("cuts");
    const held = (timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    // A record is named by its last key part; its writer part can change.
    const discarded = (await journalKeys()).map((key) => key[4]);

    // "Discard and move": the unsynced edits and the device copy are
    // discarded, then the move releases the session.
    faulty.arm((write) => write === 1);
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));

    const reopened = await first.open();
    await reopened.type(first.edits.append(0, MORE));
    held.fire(RETRY_WAITS_MS[0]);
    // The retry removes the discarded record and writes the new one.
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

  it("a hand-off whose write fails, then the task reopened: the retried hand-off leaves the reopened window's words with it", async () => {
    const name = nextName();
    faulty = installFaultyIndexedDb("cuts");
    const held = (timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);

    faulty.arm((write) => write === 1);
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));

    const reopened = await first.open();
    await reopened.type(first.edits.append(0, MORE));
    const writesBefore = faulty.writes();
    held.fire(RETRY_WAITS_MS[0]);
    await waitFor(() => expect(faulty?.writes()).toBeGreaterThan(writesBefore));
    await waitFor(async () => expect((await journalKeys()).length).toBe(2));

    // Both words stay with the window that reopened the task.
    const keys = await journalKeys();
    expect(keys.every((key) => key[3] !== "")).toBe(true);
    const other = await startWorld({ name, userId: FIRST_ACCOUNT });
    await other.rig.drive();
    expect(other.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(other.rig)).toBe(0);
  }, 20_000);

  it("Discard and move with no storage fault: the discarded words never come back", async () => {
    const name = nextName();
    faulty = installFaultyIndexedDb("cuts");
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);

    const writesBefore = faulty.writes();
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() => expect(faulty?.writes()).toBeGreaterThan(writesBefore));
    await journalKeys();
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(second.rig)).toBe(0);
    expect(await journalKeys()).toEqual([]);
  }, 20_000);

  it("a write whose database does not open is kept and lands on the next round", async () => {
    const name = nextName();
    faulty = installFaultyIndexedDb("cuts");
    const held = (timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const discarded = (await journalKeys()).map((key) => key[4]);

    // The browser closes the connection, and the next open is refused.
    faulty.dropConnections(true);
    faulty.failNextOpen();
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
    faulty = installFaultyIndexedDb("cuts");
    const held = (timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const before = (await journalKeys()).length;

    // No close event reaches the journal: its next transaction throws.
    faulty.dropConnections(false);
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

  it("a discard that lands late leaves the words another window handed off meanwhile", async () => {
    const name = nextName();
    faulty = installFaultyIndexedDb("cuts");
    const held = (timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const discarded = (await journalKeys()).map((key) => key[4]);
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });

    faulty.arm((write) => write === 1);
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

  it("a discard whose write fails, then words typed after the reopen and the task left: the retry keeps them and drops the discarded ones", async () => {
    const name = nextName();
    faulty = installFaultyIndexedDb("cuts");
    const held = (timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const discarded = (await journalKeys()).map((key) => key[4]);

    faulty.arm((write) => write === 1);
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));

    const reopened = await first.open();
    await reopened.type(first.edits.append(0, MORE));
    first.registry.releaseOpenEpicSession(first.epicId);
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
    expect(second.occurrences(end.shown ?? [], MORE)).toBe(1);
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(0);
  }, 20_000);

  it("a discard whose write fails while the task's release lands on its own: the discarded words never come back", async () => {
    const name = nextName();
    faulty = installFaultyIndexedDb("cuts");
    const held = (timeouts = captureTimeouts(
      RETRY_WAITS_MS,
      "persist/held-body-journal.ts",
    ));
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);

    faulty.arm((write) => write === 1);
    first.peekHandle()?.store.getState().discardUnsyncedEdits();
    first.registry.discardEpicDeviceCopy(first.epicId);
    // The release is a later turn, so its write is a transaction of its own.
    await Promise.resolve();
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(() => expect(held.pending(RETRY_WAITS_MS[0])).toBe(1));

    held.fire(RETRY_WAITS_MS[0]);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    endProcess();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(second.rig)).toBe(0);
  }, 20_000);

  it("a refused writer lock keeps the words in memory only: nothing is written, and nothing is taken", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    endProcess();
    const kept = await journalKeys();

    const allow = locks.refuseRequests();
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
    locks.remove();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const kept = await journalKeys();

    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(second.rig)).toBe(0);
    expect(await journalKeys()).toEqual(kept);
  }, 20_000);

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
    const firstLocks = locks.heldNames();
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    await second.rig.type(second.edits.append(0, MORE));
    const suspendedBefore = second.rig.snapshot().suspensions.length;

    // The other tab's process ends: its lock is let go.
    locks.release(firstLocks);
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
    const release = locks.holdQueries();
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(async () =>
      expect((await journalKeys()).some((key) => key[3] === "")).toBe(true),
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

  it("a hand-off that arrives during a composition stays editable and takes nothing until it ends, then goes read-only once and places the words", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const composing = { open: true };
    const handoffs: RecordingBodyEditorHandoff[] = [];
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      editorDrain: () => !composing.open,
      onEditorHandoff: (editor) => handoffs.push(editor),
    });

    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(async () =>
      expect((await journalKeys()).some((key) => key[3] === "")).toBe(true),
    );
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(second.rig.snapshot().suspensions).toEqual([]);
    expect((await journalKeys()).every((key) => key[3] === "")).toBe(true);

    composing.open = false;
    act(() => {
      for (const editor of handoffs) editor.notifyInputSettled();
    });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    expect(second.rig.snapshot().suspensions).toEqual([
      `${POOL_HOST_ID}:true`,
      `${POOL_HOST_ID}:false`,
    ]);
    await second.rig.poolAnswers(undefined, undefined);
    expect(second.rig.snapshot().pool).toEqual(line(WORDS));
  }, 20_000);

  it("a composition that begins while the take reads gives the records back, and they are placed once it ends", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const composing = { open: false };
    const handoffs: RecordingBodyEditorHandoff[] = [];
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      editorDrain: () => !composing.open,
      onEditorHandoff: (editor) => handoffs.push(editor),
    });

    const release = locks.holdQueries();
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(async () =>
      expect((await journalKeys()).some((key) => key[3] === "")).toBe(true),
    );
    await second.rig.drive();
    composing.open = true;
    release();
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(second.rig.snapshot().suspensions).toEqual([]);
    expect(await journalKeys()).toHaveLength(1);

    composing.open = false;
    act(() => {
      for (const editor of handoffs) editor.notifyInputSettled();
    });
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("a window re-armed after a composition gave the records back gives them back again at its bound if no install places them", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const held = (timeouts ??= captureTimeouts(
      [RESTORE_HOLD_MS],
      "open-epic/session-registry.ts",
    ));
    const composing = { open: false };
    const handoffs: RecordingBodyEditorHandoff[] = [];
    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      editorDrain: () => !composing.open,
      onEditorHandoff: (editor) => handoffs.push(editor),
    });

    const release = locks.holdQueries();
    first.registry.releaseOpenEpicSession(first.epicId);
    await waitFor(async () =>
      expect((await journalKeys()).some((key) => key[3] === "")).toBe(true),
    );
    await second.rig.drive();
    composing.open = true;
    release();
    await second.rig.drive();
    expect(second.rig.snapshot().suspensions).toEqual([]);
    // The records are back with the journal and the first take's bound is over.
    await waitFor(() => expect(held.pending(RESTORE_HOLD_MS)).toBe(0));

    // The composition ends and the take runs again, but no install lands.
    const answer = holdInstalls(second);
    composing.open = false;
    act(() => {
      for (const editor of handoffs) editor.notifyInputSettled();
    });
    await waitFor(() =>
      expect(second.rig.snapshot().suspensions).toEqual([
        `${POOL_HOST_ID}:true`,
      ]),
    );
    await waitFor(() =>
      expect(held.pending(RESTORE_HOLD_MS)).toBeGreaterThan(0),
    );

    held.fire(RESTORE_HOLD_MS);
    await waitFor(() =>
      expect(second.rig.snapshot().suspensions).toEqual([
        `${POOL_HOST_ID}:true`,
        `${POOL_HOST_ID}:false`,
      ]),
    );
    expect(second.rig.snapshot().shown).toEqual(line());
    expect(await journalKeys()).toHaveLength(1);
    answer();
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line());
  }, 20_000);
  it("a hand-off that arrives while the first open's install is still to come has no bound over placing, and the first install places the kept and the handed-off words once each", async () => {
    const name = nextName();
    const dead = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(dead);
    endProcess();

    const held = (timeouts ??= captureTimeouts(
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

  it("a give-back at an involuntary leave of a task whose own words are still unsent hands off only the given-back words, so the window's discard reaches its own", async () => {
    const name = nextName();
    // A holds its own words W unsent.
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);
    const ownWriters = new Set((await journalKeys()).map((key) => key[3]));
    // C types its own words and closes the task: they are handed off to A,
    // whose install of them never lands, so their placement is pending.
    const sender = await startWorld({ name, userId: FIRST_ACCOUNT });
    await sender.rig.type(sender.edits.append(0, MORE));
    await waitFor(async () =>
      expect((await journalKeys()).length).toBeGreaterThan(ownWriters.size),
    );
    const answer = holdInstalls(first);
    sender.registry.releaseOpenEpicSession(sender.epicId);
    await waitFor(() =>
      expect(first.rig.snapshot().suspensions).toEqual([
        `${POOL_HOST_ID}:true`,
      ]),
    );
    // B has the task open and takes nothing while A holds its words.
    const second = await startWorld({ name, userId: FIRST_ACCOUNT });
    await second.rig.drive();
    const writersOf = async (): Promise<Set<unknown>> =>
      new Set((await journalKeys()).map((key) => key[3]));
    const heldByA = await writersOf();
    expect(heldByA.has("")).toBe(false);

    // A's ownership claim is denied: the controller's involuntary leave
    // (epic-session-controller.ts) releases the session with "keep".
    const registry = first.registry.__getOpenEpicRegistryForTests();
    registry.release(first.epicId, "keep", null);
    expect(registry.peek(first.epicId)).toBeNull();
    expect(registry.hasUnsyncedEdits(first.epicId)).toBe(true);
    // The session's disposal ended the pending placement unplaced, and its
    // give-back handed off C's records only: A's stay A's.
    const afterLeave = await writersOf();
    for (const writer of heldByA) expect(afterLeave.has(writer)).toBe(true);

    // B places C's words once and never shows W.
    answer();
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(MORE)),
    );
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(line(MORE));

    // A's discard takes W with it: only C's words are left on the device.
    first.registry.drainEpicUnsyncedEdits(first.epicId);
    await second.rig.drive();
    endProcess();
    const next = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() => expect(next.rig.snapshot().shown).toEqual(line(MORE)));
    await next.rig.poolAnswers(undefined, undefined);
    const end = next.rig.snapshot();
    expect(next.occurrences(end.shown ?? [], MORE)).toBe(1);
    expect(next.occurrences(end.shown ?? [], WORDS)).toBe(0);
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

    const release = locks.holdQueries();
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

  it("the task closed in one window mid-take and opened in another that sees that window alive: the second shows the words once", async () => {
    const name = nextName();
    const dead = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(dead);
    endProcess();

    const { world: closing, release } = await startWorldWhileJournalHeld(
      { name, userId: FIRST_ACCOUNT },
      () => locks.holdQueries(),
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

  it("kept words read in time are placed by the first install however late it comes", async () => {
    const name = nextName();
    const dead = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(dead);
    endProcess();

    const held = (timeouts ??= captureTimeouts(
      [RESTORE_HOLD_MS],
      "open-epic/session-registry.ts",
    ));
    const kept = (await journalKeys()).map((key) => key[3]);
    const gate = Promise.withResolvers<void>();
    const opening = startWorld({
      name,
      userId: FIRST_ACCOUNT,
      seedGate: gate.promise,
    });
    // The read answered: the records are this window's. The first install is
    // still waiting for the body when the bound passes.
    await waitFor(async () => {
      const writers = (await journalKeys()).map((key) => key[3]);
      expect(writers.some((writer) => !kept.includes(writer))).toBe(true);
    });
    held.fire(RESTORE_HOLD_MS);
    gate.resolve();
    const second = await opening;
    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await second.rig.poolAnswers(undefined, undefined);
    const end = second.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(second.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);
});

describe("audit of the device copy", () => {
  /** Clear local app state in another window deletes the journal's database. */
  async function clearJournal(): Promise<void> {
    await deleteDatabaseWhenClosed("traycer-gui-app:held-body-journal");
  }

  it("a Clear in another window leaves this window keeping its words: they are on the device and placed once by the next open", async () => {
    const name = nextName();
    const cleared = await startWorld({ name, userId: FIRST_ACCOUNT });
    const kept = await startWorld({ name, userId: FIRST_ACCOUNT });
    await kept.rig.drive();
    await clearJournal();
    expect(cleared.rig.snapshot().shown).toEqual(line());

    await typeAndNeverConfirm(kept);
    endProcess();

    const next = await startWorld({ name, userId: FIRST_ACCOUNT });
    await waitFor(() => expect(next.rig.snapshot().shown).toEqual(line(WORDS)));
    await next.rig.poolAnswers(undefined, undefined);
    const end = next.rig.snapshot();
    expect(end.pool).toEqual(line(WORDS));
    expect(next.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("a Clear in another window removes a kept cut for good: no record of it comes back, and its words stay in memory unsent", async () => {
    const name = nextName();
    const other = await startWorld({ name, userId: FIRST_ACCOUNT });
    const typing = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(typing);
    await clearJournal();
    await typing.rig.drive();

    expect(await journalKeys()).toEqual([]);
    expect(typing.rig.snapshot().shown).toEqual(line(WORDS));
    expect(typing.rig.poolDelivery()).toMatchObject({ owed: true });
    expect(other.rig.snapshot().shown).toEqual(line());
  }, 20_000);

  it("words handed to a window whose tile is not open go to the session that replaces its server, and the tile shows them once", async () => {
    const name = nextName();
    // A has the task open with its tile closed; C's words are handed to it.
    const closed = await startWorld({ name, userId: FIRST_ACCOUNT });
    closed.rig.closeTile();
    // Its first install of the handed-off words never lands.
    holdInstalls(closed);
    const sender = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(sender);
    const senderWriters = new Set((await journalKeys()).map((key) => key[3]));
    sender.registry.releaseOpenEpicSession(sender.epicId);
    await waitFor(async () => {
      const writers = (await journalKeys()).map((key) => key[3]);
      expect(writers.length).toBeGreaterThan(0);
      expect(writers.some((writer) => !senderWriters.has(writer))).toBe(true);
    });
    await closed.rig.drive();

    // The task moves to another server before the tile opens.
    await closed.rig.poolLeaves();
    await closed.rig.computerSeeds({ paragraphs: line(), position: 72 });
    await closed.rig.openTile();
    await waitFor(() =>
      expect(closed.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await closed.rig.answerCurrentServer();
    await waitFor(() =>
      expect(closed.rig.computerSaved()).toEqual(line(WORDS)),
    );
    const end = closed.rig.snapshot();
    expect(closed.occurrences(end.computer, WORDS)).toBe(1);
    expect(closed.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);

  it("kept words pending for a document whose tile is not open, when the runtime worker is lost, are taken by the session that replaces it and shown once", async () => {
    const name = nextName();
    const closed = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      tapWorkerFatals: true,
    });
    closed.rig.closeTile();
    // The first install of the handed-off words never lands.
    holdInstalls(closed);
    const sender = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(sender);
    const senderWriters = new Set((await journalKeys()).map((key) => key[3]));
    sender.registry.releaseOpenEpicSession(sender.epicId);
    await waitFor(async () => {
      const writers = (await journalKeys()).map((key) => key[3]);
      expect(writers.some((writer) => !senderWriters.has(writer))).toBe(true);
    });
    await closed.rig.drive();

    // The worker dies, and the task is acquired again.
    const sessionsBefore = closed.rig.transportSpy.sessions.length;
    const fatal = closed.rig.workerFatals.at(-1);
    if (fatal === undefined) throw new Error("expected the window's worker");
    act(() => fatal());
    act(() => closed.retryTask());
    await closed.rig.replacementPoolSeeds(sessionsBefore, line(), undefined);
    await closed.rig.openTile();
    await waitFor(() =>
      expect(closed.rig.snapshot().shown).toEqual(line(WORDS)),
    );
    await closed.rig.answerCurrentServer();
    await waitFor(() =>
      expect(closed.rig.computerSaved()).toEqual(line(WORDS)),
    );
    const end = closed.rig.snapshot();
    expect(closed.occurrences(end.computer, WORDS)).toBe(1);
    expect(closed.occurrences(end.shown ?? [], WORDS)).toBe(1);
  }, 20_000);
});
