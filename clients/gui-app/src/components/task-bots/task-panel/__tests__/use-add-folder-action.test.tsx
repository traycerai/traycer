import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  taskChatRowOf,
  type TaskBotState,
  type TaskBotSummary,
} from "../task-bots-model";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useAddFolderAction } from "../use-add-folder-action";

/**
 * The message box's Add folder waits while the bot works, in a turn or in the
 * background, whatever else its row says. Needs you or Failed alone leave it
 * free.
 */

const WAIT = "Wait for the bot to finish";

function summary(
  id: string,
  ownedByViewer: boolean,
  state: Partial<TaskBotState>,
): TaskBotSummary {
  return {
    chat: {
      ...taskChatRowOf(
        chatProjection(id, { title: id, chatKind: "bot", hostId: "host-a" }),
        {},
      ),
      ownedByViewer,
    },
    state: {
      activity: "idle",
      needsYou: null,
      failed: false,
      activeWorkers: 0,
      ...state,
      ownFailed: state.ownFailed ?? state.failed ?? false,
    },
    threads: [],
    archivedThreadIds: [],
    failedHostIds: [],
    archivedThreads: [],
  };
}

function reasonFor(
  bots: ReadonlyArray<TaskBotSummary>,
  frontBotId: string | null,
): string | null | undefined {
  const { result } = renderHook(() =>
    useAddFolderAction({
      epicId: "task",
      sessionHostId: "host-a",
      bots,
      frontBotId,
    }),
  );
  return result.current?.disabledReason;
}

describe("Add folder in the bot in front", () => {
  it.each([
    [{ activity: "working" }, WAIT],
    [{ activity: "waiting" }, WAIT],
    [{ activity: "working", needsYou: "reply", failed: true }, WAIT],
    [{ activity: "waiting", needsYou: "approval" }, WAIT],
    [{ activity: "waiting", failed: true }, WAIT],
    [{ needsYou: "reply" }, null],
    [{ failed: true }, null],
    [{ needsYou: "secret", failed: true }, null],
    [{}, null],
  ] as const)("for %j is %s", (state, reason) => {
    expect(reasonFor([summary("bot", true, state)], "bot")).toBe(reason);
  });

  it("is none without a bot of the person's own", () => {
    const { result } = renderHook(() =>
      useAddFolderAction({
        epicId: "task",
        sessionHostId: "host-a",
        bots: [summary("theirs", false, {})],
        frontBotId: null,
      }),
    );
    expect(result.current).toBeNull();
  });
});
