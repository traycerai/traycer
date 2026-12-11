import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FOLDED,
  TRANSCRIPT,
  UNFOLDED,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  settle,
} from "./chat-messages-old-history-helpers";
import { advanceLegendListTime } from "./legend-list-test-environment";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

/** Whether the fold block carries the classes that ease it in. */
function foldEases(): boolean {
  return screen
    .getByTestId("old-history-fold")
    .className.includes("transition-[grid-template-rows,opacity]");
}

const EASE_MS = 300;

describe("how an old chat's fold arrives", () => {
  it("is simply there in a chat opened already folded", async () => {
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();

    expect(screen.getAllByTestId("old-history-fold")).toHaveLength(1);
    expect(foldEases()).toBe(false);
  });

  it("eases in when the old conversation folds while the chat is open, and stops easing once it has", async () => {
    const view = mount(scene(UNFOLDED, TRANSCRIPT));
    await settle();

    view.update({ oldHistory: FOLDED });
    await settle();
    expect(screen.getAllByTestId("old-history-fold")).toHaveLength(1);
    expect(foldEases()).toBe(true);

    await act(async () => {
      await advanceLegendListTime(EASE_MS + 50);
    });
    expect(foldEases()).toBe(false);
  });

  it("does not ease the fold in again when a message arrives after it has eased in", async () => {
    const view = mount(scene(UNFOLDED, TRANSCRIPT));
    await settle();
    view.update({ oldHistory: FOLDED });
    await settle();
    await act(async () => {
      await advanceLegendListTime(EASE_MS + 50);
    });

    view.update({ messages: [...TRANSCRIPT] });
    await settle();

    expect(foldEases()).toBe(false);
  });
});
