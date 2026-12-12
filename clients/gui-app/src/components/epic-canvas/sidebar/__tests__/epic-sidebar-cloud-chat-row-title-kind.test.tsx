import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { SingleCloudChatTree } from "@/components/epic-canvas/sidebar/__tests__/cloud-chat-tree";
import type { HostReachabilityStatus } from "@/hooks/agent/use-host-reachability";

/**
 * A cloud row names an untitled chat by the kind its own computer stated, and
 * by nothing else: a row that states none keeps "Untitled agent" however it
 * is placed. Mocks mirror the active-state suite beside it.
 */

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-a",
}));

const reachability: { status: HostReachabilityStatus; hostLabel: string } = {
  status: "reachable",
  hostLabel: "Tanveer's laptop",
};

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => reachability,
}));

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation:
    () => (_epicId: string, _tabId: string, prepare: () => unknown) =>
      prepare(),
}));

const CHAT_ID = "56254cae-aa80-4d06-914c-5086cdd65e3c";

const BASE: CloudChatSummary = {
  identity: {
    taskId: "d60781ca-e0d3-4318-bf2a-e03d8ce4e3a7",
    chatId: CHAT_ID,
    ownerUserId: "user-1",
  },
  ownerHostId: "host-b",
  createdAt: 100,
  visibility: "task",
  title: null,
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 300,
  headSha256: null,
  publishedAt: 300,
  throughRecordSeq: null,
  isOwnedByViewer: true,
};

afterEach(cleanup);

function rowText(chat: CloudChatSummary): string {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SingleCloudChatTree chat={chat} tabId="tab-1" />
    </QueryClientProvider>,
  );
  return screen.getByTestId(`epic-sidebar-cloud-item-${CHAT_ID}`).textContent;
}

describe("EpicSidebarCloudChatRow names an untitled chat by its stated kind", () => {
  it("reads New bot for a stated bot", () => {
    const chat: CloudChatSummaryV13 = { ...BASE, chatKind: "bot" };
    expect(rowText(chat)).toContain("New bot");
  });

  it("reads New thread for a stated thread", () => {
    const chat: CloudChatSummaryV13 = { ...BASE, chatKind: "thread" };
    expect(rowText(chat)).toContain("New thread");
  });

  it("reads Untitled worker for a stated agent", () => {
    const chat: CloudChatSummaryV13 = { ...BASE, chatKind: "agent" };
    expect(rowText(chat)).toContain("Untitled worker");
  });

  it("reads Untitled agent for a row that states no kind, though it is top-level", () => {
    expect(rowText(BASE)).toContain("Untitled agent");
  });

  it("reads the stated kind, not the row's place, for a child row", () => {
    const chat: CloudChatSummaryV13 = {
      ...BASE,
      parentChatId: "some-parent",
      chatKind: "bot",
    };
    expect(rowText(chat)).toContain("New bot");
  });

  it("shows a real title as it is", () => {
    const chat: CloudChatSummaryV13 = {
      ...BASE,
      title: "Walkthrough",
      chatKind: "bot",
    };
    const text = rowText(chat);
    expect(text).toContain("Walkthrough");
    expect(text).not.toContain("New bot");
  });
});
