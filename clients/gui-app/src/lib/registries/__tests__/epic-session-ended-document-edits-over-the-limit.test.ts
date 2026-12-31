/**
 * Edits typed while a document was ended, and the document the pool rebuilt
 * for it: ordinary text train delivery, mid-train room loss, lost first-write
 * answers, computer takeover and a single oversize edit. The files
 * `epic-session-ended-document-edits-over-the-limit-*.test.ts` hold the other
 * cases.
 */
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  WORDS,
  installHeldBodyJournalSuiteHooks,
  nextName,
} from "@/lib/registries/test-support/held-body-journal-suite";
import {
  FIRST_ACCOUNT,
  startWorld,
} from "@/lib/registries/test-support/held-body-worlds";
import {
  AFTER,
  ALL_SAVED,
  EVERY_WRITE,
  LIMIT,
  ONE_AT_A_TIME_IN_ORDER,
  REST_WAITS,
  TEXT,
  arriveInSeveralWrites,
  endedThenRebuilt,
  expectWhole,
  firstDifference,
  poolTakes,
  see,
  sendsWithin,
} from "./epic-session-ended-document-edits-over-the-limit-scene";

installHeldBodyJournalSuiteHooks();

describe("edits held over the limit, and the document rebuilt after it ended", () => {
  it("ordinary text: they arrive in several writes of at most 1,048,576 bytes, one at a time, and the document is not ended again", async () => {
    await arriveInSeveralWrites(TEXT, 12);
  }, 120_000);

  it("no room in the middle of the train: what was written stays once, the rest stays held and shown as unsent, and arrives once when there is room", async () => {
    const world = await endedThenRebuilt(TEXT, 12);
    const first = await poolTakes(world, 1, 0, 100);
    const ended = await see(world);
    expect(first.saved.length).toBe(1);
    expect(first.refused).not.toBeNull();
    expect(first).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
    expect(ended).toMatchObject(REST_WAITS);
    expect(ended.keptOnDevice).toBeGreaterThan(0);
    // Nothing more goes out on the subscription that ended.
    expect(await sendsWithin(world, 2, 1_000)).toBe(false);

    await world.rig.poolConnectionDrops();
    await world.rig.poolConnectionComesBack();
    expect(await world.rig.poolServesAgain(150)).toBe(true);
    const rest = await poolTakes(world, EVERY_WRITE, 0, 160);
    expect(rest.refused).toBeNull();
    expect(rest.saved.length).toBeGreaterThan(0);
    expect(rest).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
    expect(await see(world)).toMatchObject(ALL_SAVED);
    expectWhole(world, TEXT.whole(12));
  }, 120_000);

  it("the pool goes away after the first write has landed, its answer lost: nothing is lost or doubled", async () => {
    const world = await endedThenRebuilt(TEXT, 12);
    await world.rig.poolSavesWithoutAnswering();
    const onSubscription = world.rig.poolWriteSizes();
    expect(onSubscription.length).toBe(1);
    expect(onSubscription[0]).toBeLessThanOrEqual(LIMIT);
    expect(await see(world)).toMatchObject({
      unsynced: true,
      poolHasTheBeginning: true,
    });

    await world.rig.poolConnectionDrops();
    await world.rig.poolConnectionComesBack();
    const subscribedAgain = await world.rig.poolServesAgain(150);
    if (!subscribedAgain) await world.rig.poolSubscriptionReturns(150);
    const rest = await poolTakes(
      world,
      EVERY_WRITE,
      subscribedAgain ? 0 : 1,
      160,
    );
    expect(rest.refused).toBeNull();
    expect(rest.saved.length).toBeGreaterThan(0);
    expect(rest).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
    // The pool's copy is what the window shows, letter for letter.
    expect(await see(world)).toMatchObject(ALL_SAVED);
    expectWhole(world, TEXT.whole(12));
    expect(world.rig.poolWriteStatements().at(-1)).toBe(true);
  }, 120_000);

  it("a word typed while the train is going out arrives after it, once", async () => {
    const world = await endedThenRebuilt(TEXT, 12);
    expect(await sendsWithin(world, 0, 10_000)).toBe(true);
    await world.rig.type(world.edits.append(0, AFTER));
    const train = await poolTakes(world, EVERY_WRITE, 0, 100);
    expect(train.refused).toBeNull();
    expect(train.saved.length).toBeGreaterThan(1);
    expect(train).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
    expect(await see(world)).toMatchObject({
      ...ALL_SAVED,
      afterOnPool: 1,
      afterShown: 1,
    });
    expectWhole(world, [`${TEXT.whole(12)[0]} ${AFTER}`]);
  }, 120_000);
});

describe("a computer with an older copy takes over after the first write of the train", () => {
  it("the pool saved that write and never answered: every edit stands once on the computer, which is told what is placed of both earlier documents", async () => {
    const world = await endedThenRebuilt(TEXT, 12);
    // The computer's copy: what the pool had before the first write.
    const older = [...world.rig.snapshot().pool];
    await world.rig.poolSavesWithoutAnswering();
    expect(world.rig.poolWriteSizes()).toHaveLength(1);
    expect(world.rig.poolWriteSizes()[0]).toBeLessThanOrEqual(LIMIT);
    await world.rig.poolLeaves();
    await world.rig.computerSeeds({ paragraphs: older, position: 90 });
    // The computer answers each write until the window sends no more.
    for (let turn = 0; turn < 40; turn += 1) {
      await world.rig.drive();
      const before = world.rig.writeStatements().computer.length;
      const more = await waitFor(
        () =>
          expect(world.rig.writeStatements().computer.length).toBeGreaterThan(
            before,
          ),
        { timeout: 2_000 },
      ).then(
        () => true,
        () => false,
      );
      if (!more) break;
    }
    await world.rig.drive();
    await world.journalSettles();

    const toComputer = world.rig.writeStatements().computer;
    expect(toComputer.length).toBeGreaterThan(1);
    expect(toComputer.filter(({ bytes }) => bytes > LIMIT)).toEqual([]);
    const { shown, unsynced } = world.rig.snapshot();
    expect({
      computer: firstDifference(world.rig.computerSaved(), TEXT.whole(12)),
      shown: firstDifference(shown ?? [], TEXT.whole(12)),
    }).toEqual({ computer: null, shown: null });
    expect(unsynced).toBe(false);
    expect((await journalKeys()).length).toBe(0);
    // The ended document and the one the pool rebuilt for it.
    expect(Object.keys(toComputer.at(-1)?.placed ?? {})).toHaveLength(2);
    // Each write states how far the train has come by its end: the pool's one
    // write too, and the computer's first less than its last.
    const reach = (placed: Readonly<Record<string, number>> | null) =>
      Object.values(placed ?? {});
    expect(reach(world.rig.writeStatements().pool[0].placed)).toHaveLength(1);
    expect(toComputer.map(({ placed }) => reach(placed).length)).toEqual(
      toComputer.map(() => 2),
    );
    expect(Math.max(...reach(toComputer[0].placed))).toBeLessThan(
      Math.min(...reach(toComputer.at(-1)?.placed ?? null)),
    );
  }, 120_000);
});

describe("one edit larger than the limit", () => {
  it("goes alone: it is refused, kept and shown as unsent, and is offered again as the same one write when the document is served again", async () => {
    const world = await startWorld({ name: nextName(), userId: FIRST_ACCOUNT });
    await world.rig.type(world.edits.append(0, WORDS));
    await world.rig.poolAnswers(71, undefined);
    await waitFor(() => expect(world.rig.snapshot().unsynced).toBe(false));
    await world.journalSettles();

    await world.rig.type(world.edits.append(0, "p".repeat(LIMIT + 200_000)));
    const first = await poolTakes(world, EVERY_WRITE, 1, 100);
    const refused = await see(world);
    expect(first.saved).toEqual([]);
    expect(first.refused).toBeGreaterThan(LIMIT);
    expect(refused).toMatchObject(REST_WAITS);
    expect(refused.keptOnDevice).toBe(1);

    await world.rig.poolConnectionDrops();
    await world.rig.poolConnectionComesBack();
    expect(await world.rig.poolServesAgain(150)).toBe(true);
    const again = await poolTakes(world, EVERY_WRITE, 0, 160);
    const end = await see(world);
    expect(again.saved).toEqual([]);
    expect(again.refused).toBeGreaterThan(LIMIT);
    expect(end).toMatchObject(REST_WAITS);
    expect(end.keptOnDevice).toBe(1);
  }, 120_000);
});
