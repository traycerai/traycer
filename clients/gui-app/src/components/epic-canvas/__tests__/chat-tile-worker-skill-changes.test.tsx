/** The chat tile of a bot reads what the bot's workers changed, and draws it in the bot's chat. */
import "./chat-tile-queue-edit-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { saidBy } from "@/components/chat/segments/__tests__/skill-change-test-support";
import {
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { windowedSnapshotWith } from "@/stores/chats/__tests__/request-test-support";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/replica-memory/budget-limits";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  emitMessages,
  openTile,
  PLAIN,
  publishChat,
} from "./chat-tile-old-history-harness";
import {
  assistantRecord,
  botSend,
  opening,
} from "./chat-tile-courier-reactions-fixtures";

/** What the tile's calls to the skill store reach. */
const store = vi.hoisted(
  (): { shell: { readonly request: unknown } | null } => ({ shell: null }),
);

vi.mock("@/hooks/skill-store/use-skill-store-reads", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/skill-store/use-skill-store-reads")
  >()),
  useSkillStoreViewer: () => ({
    auth: { skillsRequest: store.shell?.request },
    userId: "owner-1",
  }),
}));

let shell: SkillStoreShell;

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  shell = new SkillStoreShell();
  store.shell = shell;
});

afterEach(() => {
  cleanUpQueueEditTileTest();
});

const REPLY = "The release notes are consistent with the changelog.";

/** The bot's chat with its one reply, sent at 100. */
async function openBotChat(): Promise<void> {
  await openTile({ version: 1, state: "new" }, PLAIN);
  emitMessages([opening(), botSend()]);
  await settleLegendList();
  await screen.findByText(REPLY);
  await waitFor(() => {
    expect(shell.callsTo("worker-changes")).toHaveLength(1);
  });
}

/**
 * The chat holds `messages`, each a row of its own, and its host sends the
 * whole index but only the rows from `tailFrom` on.
 */
function emitTail(messages: readonly Message[], tailFrom: number): void {
  const callbacks = chatHarness.callbacks();
  const frame = windowedSnapshotWith(
    { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, userId: "owner-1" },
    { role: "owner", canAct: true },
    [],
  );
  const epoch = frame.snapshot.transcriptEpoch;
  act(() => {
    callbacks.onWindowedSnapshot({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        rowCount: messages.length,
        tail: {
          fromOrdinal: tailFrom,
          messages: messages.slice(tailFrom),
          events: [],
        },
      },
    });
    callbacks.onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chunk: {
        epoch,
        fromOrdinal: 0,
        entries: [
          ...buildRowSkeleton(
            {
              messages,
              events: [],
              activeTurnId: null,
              chatId: CHAT_ARTIFACT.id,
            },
            transcriptPreviewProjection,
            null,
          ),
        ],
        isFinal: true,
      },
    });
  });
}

/** The host answers what the list asked for last with the turn `message`, its first row. */
function answerRange(message: Message): void {
  const request = chatHarness.rangeRequests.at(-1);
  if (request === undefined) throw new Error("the list asked for no row");
  act(() => {
    chatHarness.callbacks().onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      range: {
        requestId: request.requestId,
        epoch: request.epoch,
        fromOrdinal: 0,
        rowIds: ["assistant:turn-silent"],
        messages: [message],
        events: [],
        rowContext: {},
        reachedStart: true,
        reachedEnd: false,
      },
    });
  });
}

/** The places of the rows the list draws as still loading. */
function loadingRows(): (string | undefined)[] {
  return screen
    .queryAllByTestId("chat-transcript-placeholder-row")
    .map((row) => row.dataset.ordinal);
}

/** Work of the bot's that the Focused view does not draw. */
function read(blockId: string, timestamp: number): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId,
    status: "completed",
    timestamp,
    toolName: "Read",
    error: null,
  };
}

/** The row of the chat a skill's name is drawn in. */
function rowNaming(skill: string): string | undefined {
  return screen.getByText(skill).closest<HTMLElement>("[data-message-id]")
    ?.dataset.messageId;
}

describe("the skill changes of a bot's workers in the bot's tile", () => {
  it("draws a change under the reply it came after, once the read answers", async () => {
    const answer = shell.hold("worker-changes");
    shell.workerChanges = [workerChange("notes", 200)];
    await openBotChat();
    expect(screen.queryByText("Updated")).toBeNull();

    answer();

    const verb = await screen.findByText("Updated");
    const line = verb.closest<HTMLElement>("[data-courier-skill-line]");
    if (line === null) throw new Error("no skills line is drawn");
    expect(saidBy(line)).toBe("Updated notes");
    expect(
      screen.getByText(REPLY).compareDocumentPosition(line) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("leaves a change under the bot's last reply while the bot starts to work by itself", async () => {
    shell.workerChanges = [workerChange("notes", 200)];
    await openBotChat();
    await screen.findByText("Updated");

    // The host prepares the turn: it runs, and no message has begun it yet.
    act(() => {
      chatHarness.callbacks().onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: null,
        turnInProgress: true,
      });
    });
    await settleLegendList();

    expect(rowNaming("notes")).toBe("assistant:turn-message-send");
  });

  it("leaves a failed turn looking failed when a change stands after its error", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    shell.workerChanges = [workerChange("notes", 200)];
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitMessages([
      opening(),
      assistantRecord("failed", 100, [
        {
          type: "error",
          blockId: "error-1",
          status: "completed",
          timestamp: 100,
          message: "The provider is overloaded.",
          recoverable: false,
          code: "overloaded",
        },
      ]),
    ]);
    await settleLegendList();
    await waitFor(() => {
      expect(rowNaming("notes")).toBe("assistant:turn-failed");
    });

    expect(screen.queryByTestId("assistant-elapsed-footer")).toBeNull();
  });

  it("does not draw a change of a turn that is not loaded in the turn before it", async () => {
    const first = [opening(), botSend()];
    const later = [
      assistantRecord("away", 200, [read("read-1", 200)]),
      assistantRecord("newest", 300, [read("read-2", 300)]),
    ];
    shell.workerChanges = [
      workerChange("notes", 250),
      workerChange("drafts", 350),
    ];
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitTail(first, 0);
    await settleLegendList();
    // The chat went on while this window was away from its host.
    emitTail([...first, ...later], 3);
    await settleLegendList();

    await waitFor(() => {
      expect(rowNaming("drafts")).toBe("assistant:turn-newest");
    });
    expect(screen.queryByText("notes")).toBeNull();
  });

  it("loads a silent turn again once a change in it is read, and draws the change", async () => {
    // A list no taller than the screen, so its first row is on it.
    setLegendListScrollContainerScrollHeightOverride(700);
    const answer = shell.hold("worker-changes");
    shell.workerChanges = [workerChange("notes", 20)];
    const silent = assistantRecord("silent", 10, [
      {
        type: "text",
        blockId: "text-1",
        status: "completed",
        timestamp: 10,
        // More than a chat keeps loaded.
        text: "x".repeat(TRANSCRIPT_WINDOW_MAX_BYTES + 1024),
      },
    ]);
    const chat = [silent, opening(), botSend()];
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitTail(chat, 1);
    await settleLegendList();
    expect(loadingRows()).toEqual(["0"]);

    // It draws nothing, so the chat lets it go with the next snapshot.
    answerRange(silent);
    await settleLegendList();
    emitTail(chat, 1);
    await settleLegendList();
    expect(loadingRows()).toEqual([]);

    answer();
    await waitFor(() => {
      expect(loadingRows()).toEqual(["0"]);
    });
    answerRange(silent);
    await waitFor(() => {
      expect(rowNaming("notes")).toBe("assistant:turn-silent");
    });
  });

  it("is not read while another tab hides the tile, and is once it shows", async () => {
    setEvictedTilePaneVisible(false);
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitMessages([opening(), botSend()]);
    await settleLegendList();
    expect(shell.callsTo("worker-changes")).toEqual([]);

    setEvictedTilePaneVisible(true);

    await waitFor(() => {
      expect(shell.callsTo("worker-changes")).toHaveLength(1);
    });
  });

  it("leaves the chat as it is, with no notice, when the server has no such read", async () => {
    shell.failing.set("worker-changes", {
      kind: "answered",
      status: 404,
      text: null,
    });
    await openBotChat();
    await act(async () => {});
    await settleLegendList();

    expect(screen.getByText(REPLY)).toBeTruthy();
    expect(toast.getToasts()).toEqual([]);
  });

  it.each<
    readonly [string, Partial<CompatibleChatRecordSummary>, readonly object[]]
  >([
    [
      "is read for a bot's chat",
      { chatKind: "bot" },
      [{ taskId: EPIC_ID, chatId: CHAT_ARTIFACT.id }],
    ],
    [
      "is read for a thread's",
      { chatKind: "thread", threadOf: "chat-bot", parentChatId: "chat-bot" },
      [{ taskId: EPIC_ID, chatId: CHAT_ARTIFACT.id }],
    ],
    [
      "is not read for a worker's own",
      { chatKind: "agent", parentChatId: "chat-bot" },
      [],
    ],
  ])("%s", async (_whose, fields, bodies) => {
    // Its host's record alone says what the chat is.
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    renderChatTile();
    await screen.findByText("Host chat content");
    publishChat(fields, 2);
    await settleLegendList();

    expect(shell.callsTo("worker-changes").map(({ body }) => body)).toEqual(
      bodies,
    );
  });
});
