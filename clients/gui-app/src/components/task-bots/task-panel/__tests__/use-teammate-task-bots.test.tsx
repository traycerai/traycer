/**
 * What the task panel reads of a teammate's bots (`useTeammateTaskBots`): the
 * task's cloud chat list, once it has answered with rows whose computer stated
 * what they are, and nothing before that or without it.
 *
 * The list itself is the app's shared query, answered here by a double; its
 * own suites cover the request, the cache and the retries.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useTeammateTaskBots } from "../use-teammate-task-bots";

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: vi.fn(),
}));

type CloudChatListResult = UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "epic.listCloudChats">,
  HostRpcError
>;

/** Only what the hook reads of the query: its data and whether it failed. */
function listAnswers(
  answer: Pick<CloudChatListResult, "data" | "isError">,
): void {
  vi.mocked(useCloudChatList).mockReturnValue(answer as CloudChatListResult);
}

function chat(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: "task-1", chatId, ownerUserId: "teammate" },
    ownerHostId: "their-host",
    createdAt: 100,
    visibility: "task",
    title: `Title of ${chatId}`,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("useTeammateTaskBots", () => {
  it("lists nothing while the list has not answered", () => {
    listAnswers({ data: undefined, isError: false });

    const { result } = renderHook(() => useTeammateTaskBots("task-1"));

    expect(result.current).toEqual([]);
  });

  it("lists nothing when the list failed, as it does for a task no computer serves (its pool has no cloud chat list)", () => {
    listAnswers({ data: undefined, isError: true });

    const { result } = renderHook(() => useTeammateTaskBots("task-1"));

    expect(result.current).toEqual([]);
  });

  it("lists nothing from an older host's rows, which state no kind", () => {
    listAnswers({
      data: { chats: [chat("bot-a", {}), chat("bot-b", {})] },
      isError: false,
    });

    const { result } = renderHook(() => useTeammateTaskBots("task-1"));

    expect(result.current).toEqual([]);
  });

  it("lists a teammate's bot, with its thread, from rows that state their kind", () => {
    listAnswers({
      data: {
        chats: [
          chat("bot-a", { chatKind: "bot" }),
          chat("thread-a", { chatKind: "thread", threadOf: "bot-a" }),
        ],
      },
      isError: false,
    });

    const { result } = renderHook(() => useTeammateTaskBots("task-1"));

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "bot-a",
    ]);
    expect(
      result.current[0]?.threads.map((thread) => thread.identity.chatId),
    ).toEqual(["thread-a"]);
  });

  it("asks for the open task's list, and only once it has a task", () => {
    listAnswers({ data: undefined, isError: false });

    renderHook(() => useTeammateTaskBots("task-1"));
    renderHook(() => useTeammateTaskBots(""));

    const calls = vi.mocked(useCloudChatList).mock.calls;
    expect(calls[0]?.[0]).toMatchObject({ taskId: "task-1", enabled: true });
    expect(calls[1]?.[0]).toMatchObject({ taskId: "", enabled: false });
  });

  it("gives the same list again for the same answer", () => {
    const data = {
      chats: [chat("bot-a", { chatKind: "bot" as const })],
    };
    listAnswers({ data, isError: false });

    const { result, rerender } = renderHook(() =>
      useTeammateTaskBots("task-1"),
    );
    const first = result.current;
    rerender();

    expect(result.current).toBe(first);
  });
});
