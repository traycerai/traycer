import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  cleanupBotsListAfterEach,
  EPIC_ID,
  mountBotsList,
  resetBotsListBeforeEach,
  setChatRecordListState,
  setShowArchived,
  archived,
  bot,
  botsListState,
} from "./task-panel-bots-list-test-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { teammateTaskBots } from "../teammate-task-chats";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

type CloudListAnswer = {
  readonly isEnabled: boolean;
  readonly isSuccess: boolean;
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly data:
    | { readonly chats: ReadonlyArray<CloudChatSummaryV13> }
    | undefined;
  readonly dataUpdatedAt: number;
  readonly refetch: () => Promise<void>;
};

const cloudList = vi.hoisted(() => ({
  current: {
    isEnabled: false,
    isSuccess: false,
    isError: false,
    isFetching: false,
    data: undefined,
    dataUpdatedAt: 0,
    refetch: () => Promise.resolve(),
  } as CloudListAnswer,
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: () => cloudList.current,
}));

function setCloudList(answer: CloudListAnswer): void {
  cloudList.current = answer;
}

function settledEmptyCloudList(): CloudListAnswer {
  return {
    isEnabled: false,
    isSuccess: false,
    isError: false,
    isFetching: false,
    data: undefined,
    dataUpdatedAt: 0,
    refetch: () => Promise.resolve(),
  };
}

function pendingCloudList(): CloudListAnswer {
  return {
    ...settledEmptyCloudList(),
    isEnabled: true,
    isFetching: true,
  };
}

function cloudBot(chatId: string): CloudChatSummaryV13 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: "teammate-owner" },
    ownerHostId: "teammate-host",
    createdAt: 1,
    visibility: "task",
    title: "Teammate helper",
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    chatKind: "bot",
  };
}

function expectLoadingRows(): void {
  expect(screen.queryByText("No bots in this task yet.")).toBeNull();
  const loading = screen.getByText("Loading", { selector: "span.sr-only" });
  expect(loading.parentElement?.getAttribute("aria-busy")).toBe("true");
}

function expectNoEmptyOrLoading(): void {
  expect(screen.queryByText("No bots in this task yet.")).toBeNull();
  expect(
    screen.queryByText("Loading", { selector: "span.sr-only" }),
  ).toBeNull();
}

function setTeammateRow(chat: CloudChatSummaryV13): void {
  botsListState.teammates = teammateTaskBots([chat], {
    statesKinds: true,
    artifactIds: [],
  });
}

beforeEach(() => {
  resetBotsListBeforeEach();
  useAuthStore.setState({ status: "signed-in" });
  setCloudList(settledEmptyCloudList());
});

afterEach(() => {
  cleanupBotsListAfterEach();
  useAuthStore.setState({ status: "signed-out" });
});

describe("the empty Bots list", () => {
  it("waits for authoritative task records before saying there are no bots", () => {
    const mounted = mountBotsList([]);
    setChatRecordListState({ authoritative: false, failed: false });
    expectLoadingRows();

    setChatRecordListState({ authoritative: true, failed: false });
    expect(screen.getByText("No bots in this task yet.")).toBeTruthy();
    expect(
      screen.queryByText("Loading", { selector: "span.sr-only" }),
    ).toBeNull();
    mounted.view.unmount();
  });

  it("waits for the teammate cloud list, then shows its bot row", () => {
    setCloudList(pendingCloudList());
    const mounted = mountBotsList([]);
    expectLoadingRows();

    const teammate = cloudBot("teammate-bot");
    setCloudList({
      ...pendingCloudList(),
      isSuccess: true,
      isFetching: false,
      data: { chats: [teammate] },
      dataUpdatedAt: 1,
    });
    setTeammateRow(teammate);
    act(() => mounted.view.rerender(mounted.panelTree("visible")));

    expect(
      screen.getByTestId("task-panel-teammate-bot-row").textContent,
    ).toContain("Teammate helper");
    expect(screen.queryByText("No bots in this task yet.")).toBeNull();
    expect(
      screen.queryByText("Loading", { selector: "span.sr-only" }),
    ).toBeNull();
  });

  it("does not claim emptiness or keep loading rows after the task record list fails", () => {
    mountBotsList([]);
    setChatRecordListState({ authoritative: false, failed: true });
    expectNoEmptyOrLoading();
  });

  it.each([
    {
      why: "the teammate cloud list failed",
      answer: { ...pendingCloudList(), isError: true },
    },
    {
      why: "the session is not cloud-authorized",
      answer: settledEmptyCloudList(),
      signedIn: false,
    },
  ])("does not claim emptiness when $why", ({ answer, signedIn = true }) => {
    useAuthStore.setState({ status: signedIn ? "signed-in" : "signed-out" });
    setCloudList(answer);
    mountBotsList([]);
    expectNoEmptyOrLoading();
  });

  it("keeps the archived row visible when Show archived is on", () => {
    mountBotsList([archived(bot("archived-bot", 20))]);
    setShowArchived(true);

    const row = screen.getByTestId("task-panel-archived-bot-row");
    expect(row.getAttribute("data-chat-id")).toBe("archived-bot");
    expect(screen.queryByText("No bots in this task yet.")).toBeNull();
  });

  it("says the task has no bots when Show archived has no archived bots", () => {
    mountBotsList([]);
    setShowArchived(true);

    expect(screen.getByText("No bots in this task yet.")).toBeTruthy();
    expect(screen.getByText("No archived bots.")).toBeTruthy();
  });
});
