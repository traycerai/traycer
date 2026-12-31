import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ChatAccumulatedFileChange } from "@traycer/protocol/host/agent/gui/subscribe";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { emitHostVerdict } from "./chat-tile-migration-reason-harness";

// A chat that takes no person's write closes the controls that rewrite its
// files, in the real tile: its changes panel's Undo all says why with the
// chat's own read-only sentence, and an open chat keeps it.

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

const UPDATING_NOTICE = "This bot is read-only until its update finishes.";
const AGENT_NOTICE =
  "Workers take their work from their bot. Message the bot instead.";

const CHANGE: ChatAccumulatedFileChange = {
  filePath: "/repo/src/app.ts",
  operation: "edit",
  diffSource: "snapshot",
  beforeContent: "before",
  afterContent: "after",
  reason: "snapshot",
  undoable: true,
  artifact: null,
};

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  // Undo all is on the full row; Default folds the row into a chip.
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
    overrides: { changedFiles: { size: "full" } },
  });
});
afterEach(cleanUpQueueEditTileTest);

/** The chat's session holds one change a turn made, as the panel lists it. */
function holdOneChange(): void {
  const session = __getChatSessionRegistryForTests().listHandles().at(0);
  if (session === undefined) throw new Error("expected the tile's session");
  act(() => {
    session.store.setState({ accumulatedFileChanges: [CHANGE] });
  });
}

async function openTile(): Promise<void> {
  renderChatTile();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByText("Host chat content");
}

function undoAll(): Promise<HTMLElement> {
  return screen.findByTestId("accumulated-undo-all");
}

async function tooltipOf(control: HTMLElement): Promise<string> {
  fireEvent.focus(control);
  const tip = await screen.findByRole("tooltip");
  return tip.textContent;
}

describe("the real tile's Undo all on a chat that takes no person's write", () => {
  it.each([
    [
      "being updated",
      () => {
        emitHostVerdict(
          { kind: "historical", historical: { state: "updating" } },
          { kind: "refused", code: "updating" },
        );
      },
      UPDATING_NOTICE,
    ],
    [
      "whose stated kind is agent",
      () => {
        emitHostVerdict({ kind: "agent" }, { kind: "refused", code: "agent" });
      },
      AGENT_NOTICE,
    ],
  ] as const)(
    "is closed on a chat %s, with the chat's own sentence as its tooltip",
    async (_what, makeReadOnly, notice) => {
      await openTile();
      holdOneChange();
      makeReadOnly();

      const button = await undoAll();

      await waitFor(() => {
        expect(button.hasAttribute("disabled")).toBe(true);
      });
      expect(await tooltipOf(button)).toBe(notice);
    },
  );

  it("is open on a bot that states its kind", async () => {
    await openTile();
    holdOneChange();
    emitHostVerdict({ kind: "bot" }, { kind: "allowed" });

    const button = await undoAll();

    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(false);
    });
  });

  it("opens again once a chat being updated has been sorted as a bot", async () => {
    await openTile();
    holdOneChange();
    emitHostVerdict(
      { kind: "historical", historical: { state: "updating" } },
      { kind: "refused", code: "updating" },
    );
    const button = await undoAll();
    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(true);
    });

    emitHostVerdict({ kind: "bot" }, { kind: "allowed" });

    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(false);
    });
  });
});
