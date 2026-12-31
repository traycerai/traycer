import {
  ACCEPTING_HOST,
  mountStartPage,
  OTHER_HOST_ID,
  resetStartPageStores,
  SANDBOX_HOST_ID,
} from "./start-page-chat-harness";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { browserTabId } from "@/lib/browser-tab-identity";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

const WAIT = { timeout: 15_000 };

afterEach(() => {
  cleanup();
  resetStartPageStores();
});

describe("Retry on a Start page whose window moved to another computer", () => {
  it("asks the sandbox the create went to, and opens one task", async () => {
    let lost = false;
    const harness = await mountStartPage({
      ...ACCEPTING_HOST,
      recordsCreates: true,
      epicCreate: () => {
        if (lost) return "accept";
        lost = true;
        return "lose";
      },
    });
    await waitFor(() => {
      const send = screen.getByRole("button", { name: "Send" });
      expect(send.hasAttribute("disabled")).toBe(false);
    }, WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const chat = await screen.findByTestId("start-page-chat", {}, WAIT);
    const message = chat.querySelector("[data-user-message-display]");
    if (message === null) throw new Error("Missing first message");
    const status = await screen.findByTestId("sandbox-setup-line", {}, WAIT);
    expect(
      status.compareDocumentPosition(message) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(status.closest('[data-testid="chat-lower-dock"]')).toBeNull();
    await harness.sandboxReady();
    const retry = await screen.findByRole("button", { name: "Retry" }, WAIT);

    expect(
      retry.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(retry.closest('[data-testid="chat-lower-dock"]')).toBeNull();
    await harness.otherComputerListed();
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(composerSurfaceKey(browserTabId()), OTHER_HOST_ID);
    });
    fireEvent.click(retry);

    await waitFor(() => {
      expect(Object.keys(useEpicCanvasStore.getState().tabsById)).toHaveLength(
        1,
      );
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    }, WAIT);
    expect(harness.epicCreateHostIds()).toEqual([
      SANDBOX_HOST_ID,
      SANDBOX_HOST_ID,
    ]);
    const [first, second] = harness.epicCreates();
    expect(second.epic.id).toBe(first.epic.id);
  });
});
