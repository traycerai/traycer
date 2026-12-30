/**
 * Rebuilding the document once more after the first write of the train was
 * saved and its answer lost, when the pool answers that it has no record of
 * earlier documents.
 */
import { describe, expect, it } from "vitest";
import { installHeldBodyJournalSuiteHooks } from "@/lib/registries/test-support/held-body-journal-suite";
import { firstWriteSavedUnanswered } from "./epic-session-ended-document-edits-over-the-limit-scene";

installHeldBodyJournalSuiteHooks();

describe("the document is rebuilt once more after the first write of the train", () => {
  // The pool took the write and cannot say so: the window places it again.
  // One write of that size, as sent before the limit, is placed again too.
  it("the pool answers that it has no record of them, the first write's answer was lost: nothing is lost, and what that write carried stands twice", async () => {
    const { inFirstWrite, onPool, shown } =
      await firstWriteSavedUnanswered("none");
    const twiceWhatItCarried = inFirstWrite.map((times) => times + 1);
    expect(onPool).toEqual(twiceWhatItCarried);
    expect(shown).toEqual(twiceWhatItCarried);
  }, 120_000);
});
