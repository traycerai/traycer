/**
 * What the task panel reads of a teammate's bots (`useTeammateTaskBots`): the
 * task's cloud chat list, once it has answered with rows whose computer stated
 * what they are, and nothing before that or without it.
 *
 * The list itself is the app's shared query, answered here by a double; its
 * own suites cover the request, the cache and the retries.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ChatParentKind } from "@traycer/protocol/host/epic/chat-records";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { ConnectionManifest } from "@traycer/protocol/framework/ws-protocol";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { UseCloudChatListArgs } from "@/hooks/chats/use-cloud-chat-queries";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useTeammateTaskBots } from "../use-teammate-task-bots";

type CloudChatListResult = UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "epic.listCloudChats">,
  HostRpcError
>;

/** Only what the hook reads of the query. */
type CloudChatListDouble = Pick<
  CloudChatListResult,
  "data" | "isError" | "dataUpdatedAt" | "isFetching"
> & {
  readonly refetch: (options: { readonly cancelRefetch: boolean }) => void;
};

const cloudChatList = vi.hoisted(() =>
  vi.fn<(args: UseCloudChatListArgs) => CloudChatListDouble>(),
);

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: cloudChatList,
}));

/** The clock the suite holds still: the moment the computer's manifest is first read. */
const NOW = 1_000_000;

const refetch = vi.fn<(options: { readonly cancelRefetch: boolean }) => void>();

/**
 * Only what the hook reads of the query: its data, whether it failed, and
 * when the rows were fetched.
 */
function listAnswersAt(
  answer: Pick<CloudChatListResult, "data" | "isError">,
  fetchedAt: number,
): void {
  cloudChatList.mockReturnValue({
    ...answer,
    dataUpdatedAt: fetchedAt,
    isFetching: false,
    refetch,
  });
}

/** The rows were fetched after the manifest was read: they state their kinds. */
function listAnswers(
  answer: Pick<CloudChatListResult, "data" | "isError">,
): void {
  listAnswersAt(answer, NOW + 1);
}

const EPIC_ID = "task-1";
const HOST = "host-a";
/** A computer whose cloud chat list states each chat's kind (1.3 and up). */
const STATES_KINDS = manifestOf(BRANCH_COMPUTER_METHODS, {
  "epic.listCloudChats": { major: 1, minor: 3 },
});
const NOT_STATING_KINDS = manifestOf(BASE_COMPUTER_METHODS, {
  "epic.listCloudChats": { major: 1, minor: 2 },
});

/** The open task's session, on a computer that negotiated `manifest`. */
function openTask(
  manifest: ConnectionManifest,
  held: ReadonlyArray<ChatProjection>,
): void {
  warmEpic(EPIC_ID, [chatProjection("local-chat", {}), ...held]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  act(() => {
    handle.store.setState({ snapshotLoaded: true });
    recordNegotiatedHostManifest(HOST, manifest);
  });
}

function InOpenTask({ children }: { readonly children: ReactNode }) {
  return (
    <EpicSessionContext value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}>
      {children}
    </EpicSessionContext>
  );
}

function renderBots(epicId: string) {
  return renderHook(() => useTeammateTaskBots(epicId), {
    wrapper: InOpenTask,
  });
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

/** A copy of the teammate's chat in the open task's record list. */
function heldChat(chatId: string, parentKind: ChatParentKind): ChatProjection {
  return chatProjection(chatId, {
    userId: "teammate",
    parentId: "somewhere",
    parentKind,
  });
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  openTask(STATES_KINDS, []);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  // The computer is forgotten, so the next test reads it for the first time.
  resetNegotiatedManifests();
  vi.mocked(Date.now).mockRestore();
  vi.resetAllMocks();
});

describe("useTeammateTaskBots", () => {
  it("lists nothing while the list has not answered", () => {
    listAnswers({ data: undefined, isError: false });

    const { result } = renderBots("task-1");

    expect(result.current).toEqual([]);
  });

  it("lists nothing when the list failed, as it does for a task no computer serves (its pool has no cloud chat list)", () => {
    listAnswers({ data: undefined, isError: true });

    const { result } = renderBots("task-1");

    expect(result.current).toEqual([]);
  });

  it("lists nothing from an older host's rows, which state no kind", () => {
    coolAllEpics();
    openTask(NOT_STATING_KINDS, []);
    listAnswers({
      data: { chats: [chat("bot-a", {}), chat("bot-b", {})] },
      isError: false,
    });

    const { result } = renderBots("task-1");

    expect(result.current).toEqual([]);
  });

  it("lists a top-level row its computer has not labelled, as a bot marked unlabelled, from a host that states kinds", () => {
    listAnswers({
      data: {
        chats: [chat("top", {}), chat("child", { parentChatId: "top" })],
      },
      isError: false,
    });

    const { result } = renderBots("task-1");

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "top",
    ]);
    expect(result.current[0]?.unlabelled).toBe(true);
  });

  it("lists no row under a parent its task's record list has not stated, until it states one", () => {
    coolAllEpics();
    openTask(STATES_KINDS, [heldChat("under", "unconfirmed")]);
    listAnswers({
      data: {
        chats: [
          chat("top", {}),
          chat("under", { parentChatId: "somewhere" }),
          chat("stated", { chatKind: "bot", createdAt: 300 }),
        ],
      },
      isError: false,
    });

    const { result } = renderBots("task-1");

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "top",
      "stated",
    ]);

    const opened = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (opened === null) throw new Error(`${EPIC_ID} is not warm`);
    act(() => {
      opened.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: { ...state.chats.byId, under: heldChat("under", "none") },
        },
      }));
    });

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "top",
      "under",
      "stated",
    ]);
  });

  it("lists a row whose parent its task's record list states none as a bot", () => {
    coolAllEpics();
    openTask(STATES_KINDS, [heldChat("under-purged", "none")]);
    listAnswers({
      data: {
        chats: [chat("under-purged", { parentChatId: "artifact-gone" })],
      },
      isError: false,
    });

    const { result } = renderBots("task-1");

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "under-purged",
    ]);
  });

  it("lists nothing by position from rows fetched before the computer's manifest was read, and fetches the list again", () => {
    listAnswersAt({ data: { chats: [chat("top", {})] }, isError: false }, NOW);

    const { result } = renderBots("task-1");

    expect(result.current).toEqual([]);
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(refetch).toHaveBeenCalledWith({ cancelRefetch: false });
  });

  it("keeps an unlabelled row whose parent is one of the task's artifacts out of the list", () => {
    coolAllEpics();
    openTask(STATES_KINDS, [heldChat("under-artifact", "artifact")]);
    listAnswers({
      data: {
        chats: [
          chat("under-artifact", { parentChatId: "artifact-1" }),
          chat("top", {}),
        ],
      },
      isError: false,
    });

    const { result } = renderBots("task-1");

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "top",
    ]);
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

    const { result } = renderBots("task-1");

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "bot-a",
    ]);
    expect(
      result.current[0]?.threads.map((thread) => thread.identity.chatId),
    ).toEqual(["thread-a"]);
  });

  it("asks for the open task's list, and only once it has a task", () => {
    listAnswers({ data: undefined, isError: false });

    renderBots("task-1");
    renderBots("");

    const calls = cloudChatList.mock.calls;
    expect(calls[0]?.[0]).toMatchObject({ taskId: "task-1", enabled: true });
    expect(calls[1]?.[0]).toMatchObject({ taskId: "", enabled: false });
  });

  it("gives the same list again for the same answer", () => {
    const data = {
      chats: [chat("bot-a", { chatKind: "bot" as const })],
    };
    listAnswers({ data, isError: false });

    const { result, rerender } = renderBots("task-1");
    const first = result.current;
    rerender();

    expect(result.current).toBe(first);
  });
});
