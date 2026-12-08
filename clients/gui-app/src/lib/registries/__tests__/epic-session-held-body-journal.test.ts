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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import type {
  BodyEdit,
  ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";

const MINORS = { pool: 5, computer: 5 };
const WORDS = "vn2b";
const MORE = "vn2c";
const BASE = "published words";
const FIRST_ACCOUNT = "account-first";
const SECOND_ACCOUNT = "account-second";

let locks: FakeWebLocks;
let restoreWorld: (() => void) | null = null;
let serial = 0;

beforeEach(() => {
  installFreshIndexedDb();
  locks = installFakeWebLocks();
});

afterEach(() => {
  cleanup();
  restoreWorld?.();
  restoreWorld = null;
  locks.releaseAll();
  locks.restore();
});

/** The one paragraph, with the words typed after "published words". */
const line = (...words: readonly string[]): readonly string[] => [
  [BASE, ...words].join(" "),
];

interface WorldOptions {
  readonly name: string;
  readonly userId: string;
  readonly makeBody?: (
    artifactId: string,
    paragraphs: readonly string[],
    clientId: number,
  ) => Y.Doc;
  readonly typeOnceShown?: BodyEdit;
}

type RigModule =
  typeof import("@/lib/registries/test-support/epic-session-held-body-release-rig");
type RegistryModule = typeof import("@/lib/registries/epic-session-registry");
type BridgeModule = typeof import("@/providers/auth-lifecycle-bridge");
type AuthModule = typeof import("@/stores/auth/auth-store");

interface World {
  readonly rig: ReleaseRig;
  readonly edits: RigModule["edits"];
  readonly occurrences: RigModule["occurrences"];
  readonly paragraphBodyDoc: RigModule["paragraphBodyDoc"];
  readonly makeBodyFromUpdate: RigModule["makeBodyFromUpdate"];
  /** Opens the task again in the same app instance. */
  readonly open: () => Promise<ReleaseRig>;
  readonly epicId: string;
  readonly artifactId: string;
  readonly registry: RegistryModule;
  readonly peekSession: (epicId: string) => unknown;
  readonly Bridge: BridgeModule["EpicSessionLifecycleBridge"];
  readonly authStore: AuthModule["useAuthStore"];
}

/** One app instance, started on modules no other world has used. */
async function startWorld(options: WorldOptions): Promise<World> {
  vi.resetModules();
  const rigModule =
    await import("@/lib/registries/test-support/epic-session-held-body-release-rig");
  const registryModule = await import("@/lib/registries/epic-session-registry");
  const bridgeModule = await import("@/providers/auth-lifecycle-bridge");
  const authModule = await import("@/stores/auth/auth-store");
  restoreWorld = rigModule.prepareHeldBodyReleaseWorld();
  const open = () =>
    rigModule.openReleaseRig({
      name: options.name,
      paragraphs: line(),
      minors: MINORS,
      staysOnComputer: false,
      userId: options.userId,
      ...(options.makeBody === undefined ? {} : { makeBody: options.makeBody }),
      ...(options.typeOnceShown === undefined
        ? {}
        : { typeOnceShown: options.typeOnceShown }),
    });
  const rig = await open();
  return {
    rig,
    edits: rigModule.edits,
    occurrences: rigModule.occurrences,
    paragraphBodyDoc: rigModule.paragraphBodyDoc,
    makeBodyFromUpdate: rigModule.makeBodyFromUpdate,
    open,
    epicId: `epic-${options.name}`,
    artifactId: `spec-${options.name}`,
    registry: registryModule,
    peekSession: (epicId) =>
      registryModule.__getOpenEpicRegistryForTests().peek(epicId),
    Bridge: bridgeModule.EpicSessionLifecycleBridge,
    authStore: authModule.useAuthStore,
  };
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

/** Every write any server lane of the world received. */
function writesToServers(rig: ReleaseRig): number {
  return rig.transportSpy.sessions.reduce(
    (total, session) =>
      total +
      session.bodyLanes.reduce((sum, lane) => sum + lane.updates.length, 0),
    0,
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
