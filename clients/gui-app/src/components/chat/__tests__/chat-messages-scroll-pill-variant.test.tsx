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

describe("ChatMessages scroll pill", () => {
  it("uses the arrow with and without Courier Skin", () => {
    mount(scene(null, TRANSCRIPT));
    expect(screen.getByTestId("scroll-to-end-pill-arrow")).toBeTruthy();

    cleanup();
    cleanUpOldHistoryEnvironment();
    installOldHistoryEnvironment();
    mount({ ...scene(null, TRANSCRIPT), courierSkin: false });
    expect(screen.getByTestId("scroll-to-end-pill-arrow")).toBeTruthy();
  });
});
