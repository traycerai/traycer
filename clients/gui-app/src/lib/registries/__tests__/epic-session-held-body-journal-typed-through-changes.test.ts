/**
 * Device copy of words: words typed while the task changes under the window.
 *
 * A typed edit is handed to the named bodies, which keep it for the device
 * copy until a server confirms it (`dispatchBodyUpdate` in `store.ts`). These
 * cases type in the moments where the body's display could be thought
 * missing: the server away, a reload in place begun. Each goes through the
 * real registry and checks that the word was kept on the device at once and
 * is there once afterwards. The last case is the other side of the rule: a
 * kept word is not placed once the person can no longer edit the task.
 *
 * One "world" is one app instance (see `held-body-worlds.ts`); the shared
 * hooks and helpers are in `held-body-journal-suite.ts`.
 */
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  writesToServers,
  type World,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  WORDS,
  endProcess,
  nextName,
  typeAndNeverConfirm,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { describe, expect, it } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { act, waitFor } from "@testing-library/react";

installHeldBodyJournalSuiteHooks();

async function isKeptOnTheDevice(): Promise<void> {
  await waitFor(async () =>
    expect((await journalKeys()).length).toBeGreaterThan(0),
  );
}

/** The next run of the app, on servers with documents of their own. */
async function comesBackOnceOnANewDocument(name: string): Promise<void> {
  const next = await startWorld({
    name,
    userId: FIRST_ACCOUNT,
    afterRestart: true,
  });
  await waitFor(() => expect(next.rig.snapshot().shown).toEqual(line(WORDS)));
  await next.rig.poolAnswers(undefined, undefined);

  const end = next.rig.snapshot();
  expect(end.pool).toEqual(line(WORDS));
  expect(end.shown).toEqual(line(WORDS));
  expect(next.occurrences(end.shown ?? [], WORDS)).toBe(1);
  await waitFor(async () => expect(await journalKeys()).toEqual([]));
}

function liveSession(world: World) {
  const handle = world.peekHandle();
  if (handle === null) throw new Error("expected the task's session");
  return handle;
}

describe("words typed while the task changes under the window", () => {
  it("a word typed while the pool is away is kept, and is there once on a new document after the app is ended", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await first.rig.poolLeaves();

    first.rig.typeWithoutSending(first.edits.append(0, WORDS));
    await first.rig.send();

    await isKeptOnTheDevice();
    endProcess();
    await comesBackOnceOnANewDocument(name);
  }, 20_000);

  it("a word typed after a reload in place has begun is kept, and is there once on a new document after the app is ended", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    const session = liveSession(first);
    act(() => session.store.getState().requestFreshSnapshot());
    await first.rig.send();
    expect(session.store.getState().snapshotLoaded).toBe(false);

    first.rig.typeWithoutSending(first.edits.append(0, WORDS));
    await first.rig.send();

    await isKeptOnTheDevice();
    endProcess();
    await comesBackOnceOnANewDocument(name);
  }, 20_000);

  it("a kept word is not placed after the person lost access to the task", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeAndNeverConfirm(first);

    await first.rig.poolRevokesAccess();

    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    endProcess();
    const reopened = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      afterRestart: true,
    });
    await reopened.rig.drive();
    expect(reopened.rig.snapshot().shown).toEqual(line());
    expect(writesToServers(reopened.rig)).toBe(0);
    expect(await journalKeys()).toEqual([]);
  }, 20_000);
});
