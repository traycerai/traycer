import "./chat-tile-queue-edit-stubs";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type {
  ChatKind,
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatAccumulatedFileChange } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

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

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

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
});
afterEach(cleanUpQueueEditTileTest);

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

/** The tile's chat on the status lane's host, with the kind it states, if any. */
function publishRecord(kind: ChatKind | null, revision: number): void {
  const handle = liveHandle();
  const laneHostId = getEpicSessionHandleHostId(handle);
  if (laneHostId === null) throw new Error("expected the session's host");
  const record: ChatRecordSummaryV17 & Pick<ChatRecordSummaryV110, "chatKind"> =
    {
      chatId: CHAT_ARTIFACT.id,
      ownerUserId: "owner-1",
      originHostId: laneHostId,
      title: CHAT_ARTIFACT.name,
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 0,
      updatedAt: 0,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision,
      visibility: "private",
      origin: "own",
      docResident: false,
      head: null,
      evicted: false,
      pendingMove: false,
      ...(kind === null ? {} : { chatKind: kind }),
    };
  act(() => {
    handle.store.getState().applyChatRecords([record], null);
  });
}

/** The task's chat migration says the chat is being updated. */
function beingUpdated(): void {
  act(() => {
    // A chat this window did not make: its host's answer decides.
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    liveHandle().store.setState({
      chatMigration: {
        generation: "generation-1",
        seq: 1,
        result: { ...DONE, kindlessAreUpdating: true },
        lastFinished: null,
      },
    });
  });
}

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
        publishRecord(null, 2);
        beingUpdated();
      },
      UPDATING_NOTICE,
    ],
    [
      "whose stated kind is agent",
      () => {
        publishRecord("agent", 2);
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
    publishRecord("bot", 2);

    const button = await undoAll();

    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(false);
    });
  });

  it("opens again once a chat being updated has been sorted as a bot", async () => {
    await openTile();
    holdOneChange();
    publishRecord(null, 2);
    beingUpdated();
    const button = await undoAll();
    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(true);
    });

    publishRecord("bot", 3);

    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(false);
    });
  });
});
