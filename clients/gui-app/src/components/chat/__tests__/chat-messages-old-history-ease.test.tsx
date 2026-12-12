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

/** Whether the divider carries a CSS transition: it has none, its parts are animated instead. */
function foldHasCssTransition(): boolean {
  return screen
    .getByTestId("old-history-fold")
    .className.includes("transition");
}

const EASE_MS = 300;

describe("how an old chat's fold arrives", () => {
  it("has no CSS transition on the divider in a chat opened already folded", async () => {
    mount(scene(FOLDED, TRANSCRIPT));
    await settle();

    expect(screen.getAllByTestId("old-history-fold")).toHaveLength(1);
    expect(foldHasCssTransition()).toBe(false);
  });

  it("has no CSS transition on the divider as the chat folds in front of the reader, or after", async () => {
    const view = mount(scene(UNFOLDED, TRANSCRIPT));
    await settle();
    view.update({ oldHistory: FOLDED });
    await settle();
    expect(screen.getAllByTestId("old-history-fold")).toHaveLength(1);
    expect(foldHasCssTransition()).toBe(false);

    await act(async () => {
      await advanceLegendListTime(EASE_MS + 50);
    });
    view.update({ messages: [...TRANSCRIPT] });
    await settle();
    expect(foldHasCssTransition()).toBe(false);
  });
});
