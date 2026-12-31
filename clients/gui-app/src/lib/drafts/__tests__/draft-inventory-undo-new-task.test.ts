import { afterEach, describe, expect, it } from "vitest";
import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { deleteLandingDraftRow } from "@/lib/drafts/draft-inventory-actions";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import {
  collectUnadoptedLandingDrafts,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

function press(): WritePress {
  return {
    signIn: null,
    notice: { shows: () => false, hold: () => undefined },
    legs: new PressLegs(),
  };
}

const MARKER: LandingDraftIntro = {
  kind: "task",
  badgeColor: null,
  openedAt: 1,
  accountId: null,
  hostId: "host-a",
};

afterEach(() => {
  resetLandingDraftRetirementsForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  window.localStorage.clear();
});

describe("Undo of a deleted new task", () => {
  it("comes back with the same marker, and is offered for sync", () => {
    const store = useLandingDraftStore.getState();
    const oldId = store.createDraft(null);
    store.setDraftContent(
      oldId,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "hi" }] },
        ],
      },
      null,
    );
    store.setDraftIntro(oldId, MARKER);
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === oldId);
    if (draft === undefined) throw new Error("expected a draft");

    const outcome = deleteLandingDraftRow(draft, null, null);
    if (!outcome.deleted || outcome.undo === null) {
      throw new Error("expected an undoable delete");
    }
    expect(outcome.undo(press())).toBe(true);

    const restored = useLandingDraftStore.getState().drafts.at(0);
    if (restored === undefined) throw new Error("expected a restored draft");
    expect(restored.id).not.toBe(oldId);
    expect(restored.intro).toEqual(MARKER);
    expect(collectUnadoptedLandingDrafts().map((entry) => entry.id)).toContain(
      restored.id,
    );
  });
});
