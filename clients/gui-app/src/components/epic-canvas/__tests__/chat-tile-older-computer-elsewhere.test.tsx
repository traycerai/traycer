import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import type {
  ChatRecordSummaryV17,
  ChatRecordSummaryV110,
} from "@traycer/protocol/host/epic/chat-records";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

// A chat nothing says is open, on a computer other than the task's own, says
// the computer runs an older Traycer, and offers its update, when the host
// directory says so of that computer (`useHostReportsOlderTraycer`, whose own
// answers from the directory's version and this app's are pinned in
// `older-computer-version.test.tsx`), even before this app has reached it in
// this run. Otherwise it keeps the neutral notice. The directory is stood in at
// that hook: a real directory row would also make the chat session open a live
// stream here.

const NEUTRAL_NOTICE = "This bot is read-only until Traycer has checked it.";
const OLDER_NOTICE =
  /^This bot is on .+, which runs an older Traycer\. Update Traycer there to use it from here\.$/;
const UNCHECKED_NOTICE =
  "We couldn't finish checking this bot. It's read-only for now.";
const OWNER = "owner-1";
/** The computers the host directory says run an older Traycer than this app. */
const directory = vi.hoisted(() => ({ older: new Set<string>() }));

vi.mock("@/lib/bots-in-tasks/older-computer-version", () => ({
  useHostReportsOlderTraycer: (hostId: string | null): boolean =>
    hostId !== null && directory.older.has(hostId),
  useHostReportsCurrentTraycer: (): boolean => false,
}));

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

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  directory.older.clear();
});
afterEach(() => {
  resetNegotiatedManifests();
  cleanUpQueueEditTileTest();
  directory.older.clear();
});

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

function sendBox(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Send" });
}

function record(
  chatKind: "bot" | null,
  revision: number,
): ChatRecordSummaryV17 & Pick<ChatRecordSummaryV110, "chatKind"> {
  return {
    chatId: CHAT_ARTIFACT.id,
    ownerUserId: OWNER,
    originHostId: CHAT_ARTIFACT.hostId,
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
    ...(chatKind === null ? {} : { chatKind }),
  };
}

/**
 * A chat of the task on `CHAT_ARTIFACT.hostId` that this window did not make
 * and no kind states, while the task's own computer is another and its lane
 * has said nothing of it: "unknown, elsewhere".
 */
async function openUnsortedChatElsewhere(
  directorySaysOlder: boolean,
  taskHostId: string,
  laneHasResult: boolean,
): Promise<void> {
  renderChatTile();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await screen.findByRole("button", { name: "Send" });
  act(() => {
    // What the directory says of the computer, once the tile is open.
    if (directorySaysOlder) directory.older.add(CHAT_ARTIFACT.hostId);
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    handleHostIds.set(liveHandle(), taskHostId);
    liveHandle()
      .store.getState()
      .applyChatRecords([record(null, 2)], null);
    liveHandle().store.setState({
      chatMigration: laneHasResult
        ? {
            generation: "generation-1",
            seq: 1,
            result: DONE,
            lastFinished: null,
          }
        : { generation: null, seq: null, result: null, lastFinished: null },
    });
  });
}

const TASK_HOST = "host-task";

describe("a chat nothing says is open, on a computer other than the task's own", () => {
  it("says that computer runs an older Traycer and offers Update now, when the directory says it does", async () => {
    await openUnsortedChatElsewhere(true, TASK_HOST, true);

    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();
    expect(screen.getByTestId("chat-older-computer-update")).not.toBeNull();
    expect(screen.queryByText(NEUTRAL_NOTICE)).toBeNull();
    expect(sendBox()).toBeNull();
  });

  it("keeps the neutral notice and offers no update when the directory does not say it", async () => {
    await openUnsortedChatElsewhere(false, TASK_HOST, true);

    expect(screen.getByText(NEUTRAL_NOTICE)).not.toBeNull();
    expect(screen.queryByTestId("chat-older-computer-update")).toBeNull();
    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
    expect(sendBox()).toBeNull();
  });

  it("says the older notice only for a chat nothing says is open: once a kind is stated there, it goes", async () => {
    await openUnsortedChatElsewhere(true, TASK_HOST, true);
    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();

    act(() => {
      liveHandle()
        .store.getState()
        .applyChatRecords([record("bot", 3)], null);
    });

    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
    expect(screen.queryByTestId("chat-older-computer-update")).toBeNull();
    expect(sendBox()).not.toBeNull();
  });
});

describe("a kind-less chat of the task's own computer, while its lane has no result yet", () => {
  it("keeps its neutral notice and offers no update, whatever the directory says", async () => {
    await openUnsortedChatElsewhere(true, CHAT_ARTIFACT.hostId, false);

    expect(screen.getByText(NEUTRAL_NOTICE)).not.toBeNull();
    expect(screen.queryByTestId("chat-older-computer-update")).toBeNull();
    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
  });
});

describe("a chat its own computer says it could not check, on a computer other than the task's own", () => {
  it("keeps that notice and offers no update, even when the directory says that computer runs an older Traycer", async () => {
    await openUnsortedChatElsewhere(true, TASK_HOST, true);
    expect(screen.getByText(OLDER_NOTICE)).not.toBeNull();

    // The chat's host restates its answer to a person's write on its stream.
    act(() => {
      chatHarness.callbacks().onPersonWriteChanged({
        kind: "personWriteChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatKind: null,
        personWriteRefusal: {
          code: "CHAT_NOT_CHECKED",
          reason: "unchecked",
        },
      });
    });

    expect(screen.getByText(UNCHECKED_NOTICE)).not.toBeNull();
    expect(screen.queryByText(OLDER_NOTICE)).toBeNull();
    expect(screen.queryByTestId("chat-older-computer-update")).toBeNull();
    expect(sendBox()).toBeNull();
  });
});
