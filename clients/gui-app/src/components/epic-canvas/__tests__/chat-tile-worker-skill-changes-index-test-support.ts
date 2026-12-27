/**
 * What a bot's workers changed in turns that draw nothing by themselves, in the
 * Focused view. An index the host makes anew lists none of those turns, while
 * the app still holds the ones it saw end.
 */
import "./chat-tile-queue-edit-stubs";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatIndexChange } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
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
} from "./chat-tile-queue-edit-harness";
import {
  assistantRecord,
  botSend,
  opening,
} from "./chat-tile-courier-reactions-fixtures";
import { emitPaged, skeletonOf } from "./chat-tile-focused-jump-scene";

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

export let shell: SkillStoreShell;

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

export const CHAT = {
  hasBinaryPayload: false,
  epicId: EPIC_ID,
  chatId: CHAT_ARTIFACT.id,
} as const;

/** The index the bot's chat is opened with. */
export const FIRST = { messages: [opening(), botSend()], epoch: 7 };

/** The host sends a Focused index that lists `messages`, and all of them. */
export async function publish(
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
export function startSilentTurn(at: number, ordinal: number, revision: number) {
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
  });
  return {
    activeTurn,
    list: () => {
      indexChanged(revision + 1, {
        type: "appended",
        entries: [{ ...row, focusedClass: "pending" }],
      });
    },
    end: () => {
      callbacks.onTurnStateChanged({
        ...CHAT,
        kind: "turnStateChanged",
        runStatus: "idle",
        activeTurn: null,
        turnInProgress: false,
      });
    },
    hide: () => {
      indexChanged(revision + 2, {
        type: "updated",
        entries: [{ ordinal, entry: { ...row, focusedClass: "none" } }],
      });
    },
  };
}

/** Each skills line of the chat, and the row it is drawn in. */
export function lines(): readonly {
  readonly says: string;
  readonly row: string;
}[] {
  const drawn = document.querySelectorAll<HTMLElement>(
    "[data-courier-skill-line]",
  );
  return Array.from(drawn, (line) => ({
    says: saidBy(line),
    row:
      line.closest<HTMLElement>("[data-message-id]")?.dataset.messageId ?? "",
  }));
}
