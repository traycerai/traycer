/**
 * Device copy of words: kept words restored onto another computer's own
 * document, whose history is not the one they were typed on, when the server
 * already holds them (and perhaps more). The person sees them once.
 *
 * One "world" is one app instance: fresh modules, so a fresh registry,
 * controller, stores and journal (see `held-body-worlds.ts`). A process end
 * abandons a world without running any of its teardown, keeps the IndexedDB,
 * and lets go of the locks the world held. The shared hooks and helpers are in
 * `held-body-journal-suite.ts`.
 */
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { installFaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";
import {
  forgetPlaces,
  journalKeys,
} from "@/lib/persist/test-support/held-body-journal-reader";
import {
  FIRST_ACCOUNT,
  line,
  startWorld,
  writesToServers,
  type World,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  endProcess,
  installHeldBodyJournalSuiteHooks,
  nextName,
  suite,
} from "@/lib/registries/test-support/held-body-journal-suite";

installHeldBodyJournalSuiteHooks();

const WORD_1 = "dw01";
const WORD_2 = "dw02";
const WORD_3 = "dw03";
const WORD_4 = "dw04";

/**
 * The window types `dw01` on the pool and returns to a computer that holds
 * `dw02` as well (typed while its seed is held), then types `dw03` with the
 * computer no longer answering.
 */
async function typeThroughAReturn(world: World): Promise<void> {
  await world.rig.type(world.edits.append(0, WORD_1));
  await world.rig.poolAnswers(undefined, undefined);
  await world.rig.poolLeaves();
  world.rig.serversRecordWhatArrived("answered");
  await world.rig.computerSeeds({
    paragraphs: line(WORD_1),
    position: 72,
    beforeSeed: async (context) => {
      await world.rig.type(world.edits.append(0, WORD_2));
      return context;
    },
  });
  await world.rig.drive();
  await waitFor(async () => {
    await world.rig.answerCurrentServer();
    expect(world.rig.computerSaved()).toEqual(line(WORD_1, WORD_2));
  });
  world.rig.computerStopsAnswering();
  await world.rig.type(world.edits.append(0, WORD_3));
  await waitFor(async () =>
    expect((await journalKeys()).length).toBeGreaterThan(0),
  );
}

/** What another computer's own document holds: the same text, from its own history. */
function otherComputer(first: World, texts: readonly string[]) {
  return (
    artifactId: string,
    _paragraphs: readonly string[],
    clientId: number,
  ) => first.paragraphBodyDoc(artifactId, texts, clientId + 7777);
}

describe("kept words restored onto another computer's document", () => {
  it("Words typed through a return come back once, with the last key, on another computer's document that is ahead of the device copy", async () => {
    const name = nextName();
    suite.faulty = installFaultyIndexedDb("cuts");
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeThroughAReturn(first);

    // The next journal write fails: the computer saves the last key, and its
    // record never lands, so the device copy is behind the server.
    suite.faulty.arm((write) => write <= 2);
    await first.rig.type(first.edits.append(0, WORD_4));
    await waitFor(() => expect(suite.faulty?.writes()).toBe(2));
    await waitFor(async () => {
      await first.rig.answerCurrentServer();
      expect(first.rig.computerSaved()).toEqual(
        line(WORD_1, WORD_2, WORD_3, WORD_4),
      );
    });
    const saved = first.rig.computerSaved();
    first.rig.serversRecordWhatArrived("answered");
    const { sessionRecords } = first.rig.transportSpy;
    endProcess();

    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      makeBody: otherComputer(first, saved),
      sessionRecords,
    });

    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(
        line(WORD_1, WORD_2, WORD_3, WORD_4),
      ),
    );
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(
      line(WORD_1, WORD_2, WORD_3, WORD_4),
    );
    expect(writesToServers(second.rig)).toBe(0);
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
  }, 20_000);

  it("Two writers: another person's word after the writer's words keeps the server's paragraph alone, with both people's words once", async () => {
    const name = nextName();
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await typeThroughAReturn(first);
    const saved = first.rig.computerSaved();
    first.rig.serversRecordWhatArrived("answered");
    const { sessionRecords } = first.rig.transportSpy;
    endProcess();
    const withTheirs = [`${saved[0]} zz`];

    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      makeBody: otherComputer(first, withTheirs),
      sessionRecords,
    });

    await waitFor(() =>
      expect(second.rig.snapshot().shown).toEqual(withTheirs),
    );
    await second.rig.drive();
    expect(second.rig.snapshot().shown).toEqual(withTheirs);
    expect(writesToServers(second.rig)).toBe(0);
  }, 20_000);

  it("A line the writer replaced takes nothing from a modified copy someone else added, where it may have been placed before the app closed", async () => {
    const name = nextName();
    const [old] = line();
    const theirs = `${old} now`;
    const first = await startWorld({ name, userId: FIRST_ACCOUNT });
    await first.rig.type(first.edits.replace(0, old, "ask first"));
    await waitFor(async () =>
      expect((await journalKeys()).length).toBeGreaterThan(0),
    );
    // An older app kept it, which did not note where it placed an edit.
    await forgetPlaces();
    // The record says that it did not arrive in the document it was typed in.
    first.rig.serversRecordWhatArrived("answered");
    const { sessionRecords } = first.rig.transportSpy;
    endProcess();

    const second = await startWorld({
      name,
      userId: FIRST_ACCOUNT,
      makeBody: otherComputer(first, ["ask first", theirs]),
      sessionRecords,
    });

    await waitFor(async () => {
      await second.rig.drive();
      expect(second.rig.snapshot()).toMatchObject({ held: null });
      expect(second.rig.snapshot().shown).toContain(theirs);
      expect(second.rig.snapshot().shown).toContain("ask first");
    });
  }, 20_000);
});
