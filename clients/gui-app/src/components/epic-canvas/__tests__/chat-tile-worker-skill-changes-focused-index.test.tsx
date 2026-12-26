/**
 * What a bot's workers changed in turns that draw nothing by themselves, in the
 * Focused view. An index the host makes anew lists none of those turns, while
 * the app still holds the ones it saw end.
 */
import "./chat-tile-queue-edit-stubs";
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatIndexChange } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { saidBy } from "@/components/chat/segments/__tests__/skill-change-test-support";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  resetQueueEditTileTest,
  saveEdit,
} from "./chat-tile-queue-edit-harness";
import { submitCapture } from "./chat-tile-queue-edit-captures";
import { openTile, PLAIN } from "./chat-tile-old-history-harness";
import {
  assistantRecord,
  botSend,
  opening,
} from "./chat-tile-courier-reactions-fixtures";
import {
  emitPaged,
  personMessage,
  sends,
  skeletonOf,
} from "./chat-tile-focused-jump-scene";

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

const CHAT = {
  hasBinaryPayload: false,
  epicId: EPIC_ID,
  chatId: CHAT_ARTIFACT.id,
} as const;

/** The index the bot's chat is opened with. */
const FIRST = { messages: [opening(), botSend()], epoch: 7 };

/** The host sends a Focused index that lists `messages`, and all of them. */
async function publish(
  messages: readonly Message[],
  epoch: number,
): Promise<void> {
  emitPaged(
    { callbacks: chatHarness.callbacks(), rangeRequests: [] },
    {
      messages,
      skeleton: skeletonOf(messages).map((entry) => ({
        ...entry,
        focusedClass: "drawn" as const,
      })),
      epoch,
      focused: true,
    },
    0,
    [],
  );
  await settleLegendList();
}

/**
 * The bot works from `at` on and draws nothing by it. The index lists the
 * turn at `ordinal` while it runs, and says once it has ended that it left.
 */
async function silentTurnRuns(at: number, ordinal: number): Promise<void> {
  const callbacks = chatHarness.callbacks();
  const turnId = `turn-silent-${String(at)}`;
  const [row] = skeletonOf([assistantRecord(`silent-${String(at)}`, at, [])]);
  const activeTurn: ChatActiveTurn = {
    agentMode: "regular",
    sameTurnSteeringSupported: true,
    turnId,
    status: "running",
    harnessId: "claude",
    model: "claude-sonnet-4-5",
    profileId: null,
    userMessageId: `message-worker-${String(at)}`,
    startedAt: at,
    updatedAt: at,
    reasoningEffort: null,
    serviceTier: null,
  };
  const indexChanged = (
    indexRevision: number,
    change: ChatIndexChange,
  ): void => {
    callbacks.onIndexChanged({
      ...CHAT,
      kind: "indexChanged",
      epoch: FIRST.epoch,
      rowCount: ordinal + 1,
      indexRevision,
      changes: [change],
    });
  };
  // Two revisions a turn, after the one the chat was opened with.
  const revision =
    FIRST.messages.length + 2 * (ordinal - FIRST.messages.length);
  act(() => {
    callbacks.onTurnStateChanged({
      ...CHAT,
      kind: "turnStateChanged",
      runStatus: "running",
      activeTurn,
      turnInProgress: true,
    });
    callbacks.onBlockDelta({
      ...CHAT,
      kind: "blockDelta",
      event: {
        type: "tool_call.started",
        blockId: `read-${String(at)}`,
        timestamp: at,
        toolName: "Read",
        agentMessageSend: null,
      },
    });
    indexChanged(revision + 1, {
      type: "appended",
      entries: [{ ...row, focusedClass: "pending" }],
    });
    callbacks.onTurnStateChanged({
      ...CHAT,
      kind: "turnStateChanged",
      runStatus: "idle",
      activeTurn: null,
      turnInProgress: false,
    });
    indexChanged(revision + 2, {
      type: "updated",
      entries: [{ ordinal, entry: { ...row, focusedClass: "none" } }],
    });
  });
  await settleLegendList();
}

/** The stream drops, and its host makes a new index, which lists `messages`. */
async function reconnect(messages: readonly Message[]): Promise<void> {
  act(() => {
    const callbacks = chatHarness.callbacks();
    callbacks.onConnectionStatus("reconnecting", null, null, null);
    callbacks.onConnectionStatus("open", null, null, null);
  });
  await publish(messages, FIRST.epoch + 1);
}

/** Each skills line of the chat, and the row it is drawn in. */
function lines(): readonly { readonly says: string; readonly row: string }[] {
  const drawn = document.querySelectorAll<HTMLElement>(
    "[data-courier-skill-line]",
  );
  return Array.from(drawn, (line) => ({
    says: saidBy(line),
    row:
      line.closest<HTMLElement>("[data-message-id]")?.dataset.messageId ?? "",
  }));
}

/** The one line, under the bot's message its changes were made after. */
const UNDER_THE_REPLY = [
  { says: "Updated 2 skills", row: "assistant:turn-message-send" },
];

/** The chat with two silent turns after the bot's reply, in each of which a worker changed a skill. */
async function openAfterSilentTurns(): Promise<{
  /** The app learns what the workers changed. */
  readonly changesRead: () => Promise<void>;
}> {
  const answer = shell.hold("worker-changes");
  shell.workerChanges = [
    workerChange("notes", 210),
    workerChange("drafts", 310),
  ];
  await openTile({ version: 1, state: "new" }, PLAIN);
  await publish(FIRST.messages, FIRST.epoch);
  await silentTurnRuns(200, 2);
  await silentTurnRuns(300, 3);
  return {
    changesRead: async () => {
      answer();
      await waitFor(() => {
        expect(lines()).not.toEqual([]);
      });
      await settleLegendList();
    },
  };
}

describe("the skill changes of a bot's workers in turns the Focused index no longer names", () => {
  /** What the new index lists: the bot has sent the person more since. */
  const grown = [...FIRST.messages, ...sends(300, 1)];

  it("stand where they were made, and stay there as the person's message is sent and accepted", async () => {
    const { changesRead } = await openAfterSilentTurns();
    await reconnect(grown);
    expect(lines()).toEqual([]);

    await changesRead();
    expect(lines()).toEqual(UNDER_THE_REPLY);

    void saveEdit(submitCapture.onSubmitMessage);
    await settleLegendList();
    expect(lines()).toEqual(UNDER_THE_REPLY);

    const sent = chatHarness.sent.findLast((frame) => frame.kind === "send");
    if (sent === undefined) throw new Error("nothing was sent");
    const message = personMessage(sent.messageId, 500);
    act(() => {
      chatHarness
        .callbacks()
        .onMessageAccepted({ ...CHAT, kind: "messageAccepted", message });
    });
    await publish([...grown, message], FIRST.epoch + 1);
    expect(lines()).toEqual(UNDER_THE_REPLY);
  });

  it.each([
    { since: "the bot sent the person more", messages: grown },
    { since: "the bot sent nothing more", messages: FIRST.messages },
  ])(
    "stay one line in their place when a reconnect replaces the index, and $since",
    async ({ messages }) => {
      const { changesRead } = await openAfterSilentTurns();
      await changesRead();
      expect(lines()).toEqual(UNDER_THE_REPLY);

      await reconnect(messages);
      expect(lines()).toEqual(UNDER_THE_REPLY);
    },
  );
});
