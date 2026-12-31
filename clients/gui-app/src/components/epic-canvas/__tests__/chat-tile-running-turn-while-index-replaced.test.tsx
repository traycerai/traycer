/**
 * The one line over several turns of a bot, of which the last still runs, while
 * the host numbers the rows of the chat anew.
 */
import "./chat-tile-queue-edit-stubs";
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import type { UserMessage } from "@traycer/protocol/persistence/epic/messages";
import {
  WORKER_NAME,
  workerChange,
} from "@/components/chat/__tests__/worker-skill-change-fixture";
import {
  setLegendListComposerDockHeight,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { textDocument } from "@/stores/home/__tests__/sending-draft-fixture";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { openTile, PLAIN } from "./chat-tile-old-history-harness";
import {
  assistantRecord,
  botSend,
  opening,
} from "./chat-tile-courier-reactions-fixtures";
import {
  emitTail,
  numberedAnew,
  readCall,
  skillsLines,
  skillsLinesAfterEach,
} from "./chat-tile-windowed-test-support";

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

beforeEach(() => {
  resetQueueEditTileTest();
  setLegendListComposerDockHeight(120);
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  const shell = new SkillStoreShell();
  // One in each of the two silent turns, and one in the turn that still runs.
  shell.workerChanges = [250, 350, 450].map((time) =>
    workerChange(`skill-${String(time)}`, time),
  );
  store.shell = shell;
});

afterEach(() => {
  cleanUpQueueEditTileTest();
});

const ONE_LINE = ["Updated 3 skills"];

const FINISHED = [
  opening(),
  botSend(),
  ...[200, 300].map((time) =>
    assistantRecord(`silent-${String(time)}`, time, [
      readCall(`read-${String(time)}`, time),
    ]),
  ),
];

const WORK = readCall("read-400", 400);
const RUNNING_RECORD = assistantRecord("running", 400, [WORK]);
const RUNNING: ChatActiveTurn = {
  agentMode: "regular",
  sameTurnSteeringSupported: true,
  turnId: "turn-running",
  status: "running",
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  profileId: null,
  userMessageId: "report",
  startedAt: 400,
  updatedAt: 400,
  reasoningEffort: null,
  serviceTier: null,
};

const WORKER = {
  type: "agent",
  harnessId: "claude",
  agentId: "chat-worker",
  displayName: WORKER_NAME,
  reply: { expectsReply: false },
  inReplyTo: null,
} as const;

/** What the worker reports to the bot, at `timestamp`. */
function report(timestamp: number): UserMessage {
  return {
    role: "user",
    messageId: "report",
    sender: WORKER,
    message: {
      kind: "agent",
      content: textDocument("The steps are reworded."),
      fromAgentId: WORKER.agentId,
      senderTitle: WORKER.displayName,
      senderHarnessId: WORKER.harnessId,
      reply: WORKER.reply,
    },
    timestamp,
    sessionAnchor: null,
  };
}

const CHAT = {
  hasBinaryPayload: false,
  epicId: EPIC_ID,
  chatId: CHAT_ARTIFACT.id,
} as const;

/** The report, as the turn it is steered into holds it. */
const STEER = {
  blockId: "steer-1",
  timestamp: 470,
  queueItemId: "queued-1",
  messageId: "report",
  content: textDocument("The steps are reworded."),
  mode: "safe_point",
  sender: WORKER,
} as const;

function steerReportIn(): void {
  act(() => {
    chatHarness.callbacks().onBlockDelta({
      ...CHAT,
      kind: "blockDelta",
      event: { ...STEER, type: "steer.submitted" },
    });
  });
}

/** The turn begins to work, with `began` before it. */
function startTurn(began: readonly UserMessage[]): void {
  const callbacks = chatHarness.callbacks();
  act(() => {
    for (const message of began)
      callbacks.onMessageAccepted({
        ...CHAT,
        kind: "messageAccepted",
        message,
      });
    callbacks.onTurnStateChanged({
      ...CHAT,
      kind: "turnStateChanged",
      runStatus: "running",
      activeTurn: RUNNING,
      turnInProgress: true,
    });
    callbacks.onBlockDelta({
      ...CHAT,
      kind: "blockDelta",
      event: {
        type: "tool_call.started",
        blockId: "read-400",
        timestamp: 400,
        toolName: "Read",
        agentMessageSend: null,
      },
    });
  });
}

describe("a bot's line whose last turn still runs while the host numbers the rows anew", () => {
  it("stays one when a worker's report is steered into the turn", async () => {
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitTail([...FINISHED, RUNNING_RECORD], 0, RUNNING);
    await settleLegendList();
    await waitFor(() => {
      expect(skillsLines()).toEqual(ONE_LINE);
    });

    const steered = [
      ...FINISHED,
      assistantRecord("running", 400, [
        WORK,
        { ...STEER, type: "steer", status: "completed" },
      ]),
      report(STEER.timestamp),
    ];
    expect(
      await skillsLinesAfterEach([
        steerReportIn,
        ...numberedAnew(steered, FINISHED.length, 3, RUNNING),
      ]),
    ).toEqual(Array(5).fill(ONE_LINE));
  });

  it.each([
    { added: "the turn", began: [] },
    { added: "a report and the turn it woke", began: [report(390)] },
  ])("stays one when the new index adds $added", async ({ began }) => {
    await openTile({ version: 1, state: "new" }, PLAIN);
    emitTail(FINISHED, 0, null);
    await settleLegendList();
    await waitFor(() => {
      expect(skillsLines()).toEqual(ONE_LINE);
    });

    const grown = [...FINISHED, ...began, RUNNING_RECORD];
    expect(
      await skillsLinesAfterEach([
        () => startTurn(began),
        ...numberedAnew(grown, FINISHED.length, 3, RUNNING),
      ]),
    ).toEqual(Array(5).fill(ONE_LINE));
  });
});
