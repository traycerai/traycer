import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  summarizeTaskBots,
  taskChatRowOf,
  type TaskBotSummary,
} from "../task-bots-model";
import { useAddFolderAction } from "../use-add-folder-action";

/**
 * The message box's Add folder waits while the bot, a thread of it or a worker
 * under them works, in a turn or in the background, whatever else a row says.
 * Needs you or Failed alone leave it free.
 */

const WAIT = "Wait for the bot to finish";
const HOST = "host-a";

const CHATS = [
  { id: "bot", chatKind: "bot" },
  { id: "thread", chatKind: "thread", threadOf: "bot" },
  { id: "bot-worker", chatKind: "agent", parentId: "bot" },
  { id: "thread-worker", chatKind: "agent", parentId: "thread" },
] as const;

interface Reads {
  readonly turn: ReadonlyArray<string>;
  readonly background: ReadonlyArray<string>;
  readonly needsYou: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<string>;
}

/** The task's bot as summarized from what the host reports of its chats. */
function botWith(reads: Reads, ownedByViewer: boolean): TaskBotSummary {
  const [bot] = summarizeTaskBots({
    chats: CHATS.map((chat) => ({
      ...taskChatRowOf(
        chatProjection(chat.id, { ...chat, title: chat.id, hostId: HOST }),
        {},
      ),
      ownedByViewer,
    })),
    artifactIds: [],
    uncheckedChatIds: [],
    activity: {
      ...EMPTY_EPIC_AGENT_ACTIVITY,
      turn: new Set(reads.turn),
      working: new Set([...reads.turn, ...reads.background]),
    },
    needsYou: new Map(
      reads.needsYou.map((id): [string, "reply"] => [id, "reply"]),
    ),
    failures: new Map(
      reads.failed.map((id): [string, true] => [
        chatFailureKey(HOST, id),
        true,
      ]),
    ),
  });
  return bot;
}

const RESTING: Reads = { turn: [], background: [], needsYou: [], failed: [] };

function reasonFor(bot: TaskBotSummary): string | null | undefined {
  const { result } = renderHook(() =>
    useAddFolderAction({
      epicId: "task",
      sessionHostId: HOST,
      bots: [bot],
      frontBotId: "bot",
    }),
  );
  return result.current?.disabledReason;
}

describe("Add folder in the bot in front", () => {
  it.each([
    ["the bot is in a turn", { turn: ["bot"] }, WAIT],
    ["the bot works in the background", { background: ["bot"] }, WAIT],
    ["a worker under the bot works", { turn: ["bot-worker"] }, WAIT],
    ["a thread of the bot is in a turn", { turn: ["thread"] }, WAIT],
    ["a thread works in the background", { background: ["thread"] }, WAIT],
    ["a worker under a thread works", { turn: ["thread-worker"] }, WAIT],
    [
      "the bot works and needs the person and failed",
      { turn: ["bot"], needsYou: ["bot"], failed: ["bot"] },
      WAIT,
    ],
    ["the bot only needs the person", { needsYou: ["bot"] }, null],
    ["the bot only failed", { failed: ["bot"] }, null],
    ["a thread only failed", { failed: ["thread"] }, null],
    ["nothing works", {}, null],
  ] as const)("when %s", (_case, reads, reason) => {
    expect(reasonFor(botWith({ ...RESTING, ...reads }, true))).toBe(reason);
  });

  it("is none without a bot of the person's own", () => {
    const { result } = renderHook(() =>
      useAddFolderAction({
        epicId: "task",
        sessionHostId: HOST,
        bots: [botWith(RESTING, false)],
        frontBotId: null,
      }),
    );
    expect(result.current).toBeNull();
  });
});
