import "./chat-tile-queue-edit-stubs";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  holdChatRecordList,
  QUEUED_CONTENT,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { CHAT_ADDRESS } from "./chat-tile-queue-edit-row-test-support";
import { NAMED } from "./chat-tile-migration-reason-harness";

// What a tile reads when the chat's reason is known before it mounts (a saved
// or restored tab, or an explicit open): a set-aside chat reads nothing, and
// one being updated or not checked opens its transcript as usual. Counted as
// `chat.subscribe` streams opened.

const UPDATING_NOTICE = "This bot is read-only until its update finishes.";
const UNCHECKED_NOTICE =
  "We couldn't finish checking this bot. It's read-only for now.";
const SET_ASIDE_NOTICE =
  "This bot couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.";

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

const streams = { opened: 0 };
const sent: ChatSubscribeClientFrame[] = [];

const streamVerdict = {
  value: null as {
    readonly code: "updating" | "unchecked-no-evidence";
  } | null,
};

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  streams.opened = 0;
  sent.length = 0;
  streamVerdict.value = null;
  __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
    streams.opened += 1;
    setTimeout(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      emitChatSnapshot(callbacks, "owner", []);
      if (streamVerdict.value !== null) {
        callbacks.onAccessPublicationChanged({
          kind: "accessPublicationChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          chatRole:
            streamVerdict.value.code === "updating"
              ? { kind: "historical", historical: { state: "updating" } }
              : {
                  kind: "historical",
                  historical: { state: "unchecked", reason: "no-evidence" },
                },
          accessVerdict: { kind: "refused", code: streamVerdict.value.code },
          publication: {
            kind: "owed",
            reason: "unlabelled",
            disposition: "retryable",
          },
        });
      }
    }, 0);
    const client: ChatStreamClientHandle = {
      sendAction: (frame) => sent.push(frame),
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    };
    return client;
  });
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

function liveHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) throw new Error("expected live epic handle");
  return handle;
}

/** The tile's chat, with no kind, living on the host the status lane is bound to. */
function kindlessRecord(): CompatibleChatRecordSummary {
  const laneHostId = getEpicSessionHandleHostId(liveHandle());
  if (laneHostId === null) throw new Error("expected the session's host");
  return {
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
    revision: 2,
    visibility: "private",
    origin: "own",
    docResident: false,
    head: null,
    evicted: false,
    pendingMove: false,
    ownerEpoch: 0,
  };
}

function migrationSlice(result: Partial<ChatMigrationResult>) {
  return {
    generation: "generation-1",
    seq: 1,
    result: { ...DONE, ...result },
    lastFinished: null,
  };
}

/**
 * The task's session is open and the tile holds no chat session yet. The
 * task's record list stays held: no row for the chat has landed.
 */
async function renderToSession(): Promise<void> {
  holdChatRecordList();
  renderChatTile();
  // Microtasks only: the session's first snapshot waits on the tile's clock.
  for (let turn = 0; turn < 20; turn += 1) {
    if (__getOpenEpicRegistryForTests().get(EPIC_ID) !== null) break;
    await act(async () => {
      await Promise.resolve();
    });
  }
  expect(document.querySelector('[data-has-handle="false"]')).not.toBeNull();
  expect(streams.opened).toBe(0);
}

/**
 * The tile opened on a task whose record and result are already there when
 * it first can acquire its chat session, as a saved or restored tab is.
 */
async function mountTileKnowing(
  result: Partial<ChatMigrationResult>,
): Promise<void> {
  // A chat this window did not make: its host's answer decides.
  forgetChatCreatedHere(CHAT_ARTIFACT.id);
  await renderToSession();
  const store = liveHandle().store;
  expect(store.getState().snapshotLoaded).toBe(false);
  // Written as the task's first snapshot lands, before the tile renders on it,
  // so no render sees the chat without its reason.
  const unsubscribe = store.subscribe((state) => {
    if (!state.snapshotLoaded) return;
    unsubscribe();
    store.setState({ chatMigration: migrationSlice(result) });
    store.getState().applyChatRecords([kindlessRecord()], null);
  });
}

async function transcriptShown(): Promise<void> {
  expect(await screen.findByText("Host chat content")).not.toBeNull();
}

describe("a tile mounted on a chat whose reason is already known", () => {
  it("opens no chat stream for a chat set aside, and shows its card", async () => {
    await mountTileKnowing({ setAsideChatIds: NAMED });

    expect(await screen.findByText(SET_ASIDE_NOTICE)).not.toBeNull();
    // The tile's own clock: any deferred subscribe would have run.
    await advanceLegendListTime(1_000);
    expect(streams.opened).toBe(0);
    expect(screen.queryByText("Host chat content")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  it.each([
    ["being updated", "updating", UPDATING_NOTICE],
    ["not checked", "unchecked-no-evidence", UNCHECKED_NOTICE],
  ] as const)(
    "opens the transcript of a chat %s, with its notice in place of the message box",
    async (_name, code, notice) => {
      streamVerdict.value = { code };
      await mountTileKnowing({});

      await transcriptShown();

      expect(streams.opened).toBe(1);
      expect(screen.getByText(notice)).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    },
  );

  it("sends on an idle kindless chat when the file is held for creates and the stream grants access", async () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(CHAT_ADDRESS, QUEUED_CONTENT, null);
    await mountTileKnowing({
      chatCreateReadiness: "file-converting",
      kindlessAreUpdating: false,
    });
    await transcriptShown();

    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(sent).toMatchObject([{ kind: "send", content: QUEUED_CONTENT }]);
    });
  });
});
