/**
 * A document its server ended for good while typed words were still unsent
 * keeps its body in the window. These rows close its tile and open it again.
 */
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  FIRST_ACCOUNT,
  startWorld,
  type World,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  WORDS,
  installHeldBodyJournalSuiteHooks,
  nextName,
} from "@/lib/registries/test-support/held-body-journal-suite";

installHeldBodyJournalSuiteHooks();

const AFTER = "after";

/** The pool session's subscriptions to the document, as `open:<writes>` or `closed:<writes>`. */
function subscriptions(world: World): readonly string[] {
  return (world.rig.transportSpy.sessions.at(-1)?.bodyLanes ?? [])
    .filter((lane) => lane.artifactId === world.artifactId)
    .map(
      (lane) =>
        `${lane.closed ? "closed" : "open"}:${String(lane.updates.length)}`,
    );
}

async function see(world: World) {
  const snapshot = world.rig.snapshot();
  const state = world.peekHandle()?.store.getState();
  const rooms = state?.artifactRooms;
  const shown = snapshot.shown ?? [];
  return {
    room: rooms?.stateByArtifactId[world.artifactId],
    reconnecting: rooms?.reconnectingByArtifactId?.[world.artifactId] === true,
    hasBody:
      state !== undefined &&
      state.getArtifactFragment(world.artifactId) !== null,
    unsynced: snapshot.unsynced,
    keptOnDevice: (await journalKeys()).length,
    subscriptions: subscriptions(world),
    wordOnPool: world.occurrences(snapshot.pool, WORDS),
    wordShown: world.occurrences(shown, WORDS),
    afterOnPool: world.occurrences(snapshot.pool, AFTER),
    afterShown: world.occurrences(shown, AFTER),
  };
}

/** Both words on screen, neither on the pool, and the window says so. */
const BOTH_WAIT = {
  room: "unavailable",
  reconnecting: true,
  hasBody: true,
  unsynced: true,
  keptOnDevice: 1,
  wordOnPool: 0,
  wordShown: 1,
  afterOnPool: 0,
  afterShown: 1,
};

/** A word typed and unanswered, the pool ends the document, the person types on. */
async function endedWithUnsentWords(): Promise<World> {
  const world = await startWorld({ name: nextName(), userId: FIRST_ACCOUNT });
  await world.rig.type(world.edits.append(0, WORDS));
  await waitFor(async () => expect((await journalKeys()).length).toBe(1));
  await world.rig.poolEndsDocument();
  await world.rig.type(world.edits.append(0, AFTER));
  await world.rig.send();
  expect(await see(world)).toMatchObject({
    ...BOTH_WAIT,
    subscriptions: ["closed:1"],
  });
  return world;
}

async function closeTileAndOpenItAgain(world: World): Promise<void> {
  world.rig.closeTile();
  await world.rig.send();
  world.rig.reopenTileAsItsEditorMounts();
  await world.rig.send();
}

describe("a tile opened again on a document that ended", () => {
  it("asks for the document again, and the words typed before and after the ending arrive once", async () => {
    const world = await endedWithUnsentWords();
    await closeTileAndOpenItAgain(world);
    expect(await see(world)).toMatchObject({
      ...BOTH_WAIT,
      subscriptions: ["closed:1", "open:0"],
    });

    expect(await world.rig.poolServesAgain(81)).toBe(true);
    await waitFor(() =>
      expect(subscriptions(world)).toEqual(["closed:1", "open:1"]),
    );
    await world.rig.poolAnswers(82, undefined);
    await waitFor(async () => expect((await journalKeys()).length).toBe(0));
    expect(await see(world)).toMatchObject({
      room: "ready",
      hasBody: true,
      unsynced: false,
      subscriptions: ["closed:1", "open:1"],
      wordOnPool: 1,
      wordShown: 1,
      afterOnPool: 1,
      afterShown: 1,
    });
  }, 30_000);

  it("keeps the words and still shows them as unsent when the document is ended again, and the next opening asks again", async () => {
    const world = await endedWithUnsentWords();
    await closeTileAndOpenItAgain(world);
    expect(subscriptions(world)).toEqual(["closed:1", "open:0"]);
    await world.rig.poolEndsNewestSubscription();
    expect(await see(world)).toMatchObject({
      ...BOTH_WAIT,
      subscriptions: ["closed:1", "closed:0"],
    });

    await closeTileAndOpenItAgain(world);
    expect(await see(world)).toMatchObject({
      ...BOTH_WAIT,
      subscriptions: ["closed:1", "closed:0", "open:0"],
    });
  }, 30_000);

  it("asks once when nothing was unsent", async () => {
    const world = await startWorld({ name: nextName(), userId: FIRST_ACCOUNT });
    await world.rig.type(world.edits.append(0, WORDS));
    await world.rig.poolAnswers(71, undefined);
    await waitFor(() => expect(world.rig.snapshot().unsynced).toBe(false));
    await waitFor(async () => expect((await journalKeys()).length).toBe(0));
    await world.rig.poolEndsDocument();
    expect(await see(world)).toMatchObject({
      room: "unavailable",
      reconnecting: false,
      hasBody: false,
      subscriptions: ["closed:1"],
    });

    await closeTileAndOpenItAgain(world);
    expect(subscriptions(world)).toEqual(["closed:1", "open:0"]);
    expect(await world.rig.poolServesAgain(72)).toBe(true);
    expect(await see(world)).toMatchObject({
      room: "ready",
      hasBody: true,
      unsynced: false,
      subscriptions: ["closed:1", "open:0"],
      wordOnPool: 1,
      wordShown: 1,
    });
  }, 30_000);
});
