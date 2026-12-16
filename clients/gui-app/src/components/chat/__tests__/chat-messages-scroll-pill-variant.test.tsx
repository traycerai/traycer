import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TRANSCRIPT,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
} from "./chat-messages-old-history-helpers";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

beforeEach(installOldHistoryEnvironment);
afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

describe("ChatMessages scroll pill variant", () => {
  it("uses the arrow for Courier Skin and words otherwise", () => {
    mount(scene(null, TRANSCRIPT));
    expect(screen.getByTestId("scroll-to-end-pill-arrow")).toBeTruthy();

    cleanup();
    cleanUpOldHistoryEnvironment();
    installOldHistoryEnvironment();
    mount({ ...scene(null, TRANSCRIPT), courierSkin: false });
    expect(screen.queryByTestId("scroll-to-end-pill-arrow")).toBeNull();
    expect(screen.getByText("Jump to latest")).toBeTruthy();
  });
});
