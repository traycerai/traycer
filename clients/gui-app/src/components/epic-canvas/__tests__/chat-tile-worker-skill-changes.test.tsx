/** The chat tile of a bot reads what the bot's workers changed, and draws it in the bot's chat. */
import "./chat-tile-queue-edit-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import {
  WORKER_NAME,
  workerChange,
} from "@/components/chat/__tests__/worker-skill-change-fixture";
import { saidBy } from "@/components/chat/segments/__tests__/skill-change-test-support";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  renderChatTile,
  renderChatTileForOwner,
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
import { readCall, rowNaming } from "./chat-tile-windowed-test-support";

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

  it.each([
    { view: "Focused", detailed: false },
    { view: "Detailed", detailed: true },
  ])(
    "draws a change in a teammate's bot on a team's computer, in the $view view",
    async ({ detailed }) => {
      // A team's computer lists its bots as the team's, not as the person's
      // who made one.
      const team = "env_team";
      hostState.sessionOwnerUserId = team;
      setCourierDetailedView(CHAT_ARTIFACT.id, detailed);
      forgetChatCreatedHere(CHAT_ARTIFACT.id);
      shell.workerChanges = [workerChange("notes", 200)];
      renderChatTileForOwner(team);
      await screen.findByText("Host chat content");
      publishChat(
        { ownerUserId: team, oldHistory: { version: 1, state: "new" } },
        2,
      );
      emitMessages([
        opening(),
        botSend(),
        { ...opening(), messageId: "message-later", timestamp: 250 },
        assistantRecord("later", 300, [readCall("read-1", 300)]),
      ]);
      await settleLegendList();

      await waitFor(() => {
        expect(rowNaming("notes")).toBe("assistant:turn-message-send");
      });
      expect(screen.queryByText(WORKER_NAME) !== null).toBe(detailed);
      expect(shell.callsTo("worker-changes").map(({ body }) => body)).toEqual([
        { taskId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
      ]);
    },
  );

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
