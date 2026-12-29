/**
 * Rebuilding the document once more after the first write of the train: when
 * the first write was answered, or when its answer was lost and the pool kept
 * a record of what it saved or of the earlier document.
 */
import { describe, expect, it } from "vitest";
import { installHeldBodyJournalSuiteHooks } from "@/lib/registries/test-support/held-body-journal-suite";
import {
  ALL_SAVED,
  EVERY_WRITE,
  ONE_AT_A_TIME_IN_ORDER,
  TEXT,
  WORLDS,
  endedThenRebuiltWhere,
  expectWhole,
  firstWriteSavedUnanswered,
  poolEnds,
  poolTakes,
  rebuiltOnceMore,
  see,
  sendsWithin,
} from "./epic-session-ended-document-edits-over-the-limit-scene";

installHeldBodyJournalSuiteHooks();

const EACH_ONCE = Array.from({ length: 12 }, () => 1);

describe("the document is rebuilt once more after the first write of the train", () => {
  it.each(WORLDS)(
    "the pool %s, the first write was answered: every edit stands once",
    async (_name, says) => {
      const world = await endedThenRebuiltWhere(says, TEXT, 12);
      // The pool answers the first write and ends the document on the second.
      expect(await sendsWithin(world, 0, 10_000)).toBe(true);
      await world.rig.poolAnswers(100, 1);
      expect(await sendsWithin(world, 1, 10_000)).toBe(true);
      await poolEnds(world, says);
      await rebuiltOnceMore(world);

      const rest = await poolTakes(world, EVERY_WRITE, 0, 160);
      expect(rest.refused).toBeNull();
      expect(rest).toMatchObject(ONE_AT_A_TIME_IN_ORDER);
      expect(await see(world)).toMatchObject(ALL_SAVED);
      expectWhole(world, TEXT.whole(12));
    },
    120_000,
  );

  it("the pool answers with a record of what it saved, the first write's answer was lost: every edit stands once", async () => {
    const { onPool, shown } = await firstWriteSavedUnanswered("record");
    expect(onPool).toEqual(EACH_ONCE);
    expect(shown).toEqual(EACH_ONCE);
  }, 120_000);

  // The pool took the write and cannot say so: the window places it again.
  // One write of that size, as sent before the limit, is placed again too.
  it("the pool answers with a list that lacks the document it rebuilt, the first write's answer was lost: nothing is lost, and what that write carried stands twice", async () => {
    const { inFirstWrite, onPool, shown } = await firstWriteSavedUnanswered(
      "record of the first",
    );
    const twiceWhatItCarried = inFirstWrite.map((times) => times + 1);
    expect(onPool).toEqual(twiceWhatItCarried);
    expect(shown).toEqual(twiceWhatItCarried);
  }, 120_000);
});
