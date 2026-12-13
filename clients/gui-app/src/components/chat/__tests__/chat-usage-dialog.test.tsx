import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { ChatUsageDialog } from "@/components/chat/chat-usage-dialog";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useChatUsageDialogStore } from "@/stores/chats/chat-usage-dialog-store";

type UsageSummaryResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;

const usageSummaryCallCount = { current: 0 };
const usageSummaryRequests: RequestOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>[] = [];

const liveHostClientSpine = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  schedulingPolicy: hostRpcSchedulingPolicy,
  invalidator: { invalidateHostScope: () => undefined },
  findHostById: (hostId) =>
    hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `req-${Math.random().toString(36).slice(2, 8)}`,
    handlers: {
      "host.usage.summary": (params) => {
        usageSummaryCallCount.current += 1;
        usageSummaryRequests.push(params);
        return handlerHolder.current();
      },
    },
  }),
});
liveHostClientSpine.setRequestContext(
  createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
);
const liveHostClient = liveHostClientSpine.createRequester(mockLocalHostEntry);

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => liveHostClient,
}));

const handlerHolder: { current: () => UsageSummaryResponse } = {
  current: () => usageSummaryResponse(),
};

afterEach(() => {
  cleanup();
  act(() => {
    useChatUsageDialogStore.getState().close();
  });
  handlerHolder.current = () => usageSummaryResponse();
});

const ZERO_PROVENANCE_SPLIT: UsageSummaryResponse["summary"]["totals"]["provenanceSplit"] =
  {
    providerReported: { costUsd: 0, factCount: 0, tokenCount: 0 },
    modelPriced: { costUsd: 0, factCount: 0, tokenCount: 0 },
    unpriced: { costUsd: 0, factCount: 0, tokenCount: 0 },
  };

function usageSummaryResponse(): UsageSummaryResponse {
  return {
    servedBy: "cloud",
    summary: {
      window: {
        timezone: "UTC",
        windowDays: 12,
        startAtInclusive: 0,
        endAtExclusive: 1,
      },
      epicId: "epic-1",
      chatId: "chat-1",
      totals: {
        factCount: 1,
        tokens: {
          uncachedInputTokens: 100,
          cacheReadInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 50,
        },
        knownCostUsd: 0.42,
        knownCacheSavingsUsd: 0,
        knownReasoningTokens: 0,
        costProvenance: "providerReported",
        provenanceSplit: ZERO_PROVENANCE_SPLIT,
      },
      buckets: [],
      chatBuckets: [],
      hostBuckets: [],
      distinctEpicCount: 1,
      distinctChatCount: 1,
      outcomeBreakdown: {
        completed: 1,
        stopped: 0,
        interrupted: 0,
        abnormal_exit: 0,
      },
      usageCompletenessBreakdown: { measured: 1, partial: 0, absent: 0 },
      turnRows: [
        {
          factId: "fact-1",
          occurredAt: Date.UTC(2026, 7, 9, 14, 30),
          harnessId: "claude",
          model: "claude-sonnet-5",
          outcome: "completed",
          usageCompleteness: "measured",
          tokens: {
            uncachedInputTokens: 100,
            cacheReadInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 50,
          },
          reasoningTokens: null,
          costUsd: 0.42,
          costProvenance: "providerReported",
          cacheSavingsUsd: null,
          toolCallCount: 2,
          toolCallErrorCount: 0,
        },
      ],
      turnRowsTruncated: false,
    },
    coverage: {
      pricedFactCount: 1,
      unpricedFactCount: 0,
      pricedTokenCount: 150,
      unpricedTokenCount: 0,
    },
  };
}

function emptyUsage(): void {
  handlerHolder.current = () => {
    const base = usageSummaryResponse();
    return {
      ...base,
      summary: {
        ...base.summary,
        totals: { ...base.summary.totals, factCount: 0, knownCostUsd: 0 },
        buckets: [],
        chatBuckets: [],
        turnRows: [],
      },
    };
  };
}

function renderWithClient(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  render(<ChatUsageDialog />, { wrapper });
}

describe("<ChatUsageDialog />", () => {
  it("renders nothing while the store target is null - cost is on-demand", async () => {
    usageSummaryCallCount.current = 0;
    renderWithClient();
    expect(screen.queryByTestId("chat-usage-dialog")).toBeNull();
    // "On-demand" is about the REQUEST, not just the markup: this dialog is
    // mounted for the whole session, so an ungated query here would price
    // every chat in the background. `enabled` is what has to hold.
    await act(async () => {
      await Promise.resolve();
    });
    expect(usageSummaryCallCount.current).toBe(0);

    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: mockLocalHostEntry.hostId,
        chatId: "chat-1",
        chatTitle: "Fix the flaky test",
      });
    });
    await screen.findByTestId("usage-cost-figure");
    expect(usageSummaryCallCount.current).toBeGreaterThan(0);
    // A chat read is not scoped to an owner: the request says so explicitly.
    expect(usageSummaryRequests.at(0)).toMatchObject({
      chatId: "chat-1",
      owner: null,
    });
  });

  it("shows the layout skeleton, not a spinner, while the summary loads", async () => {
    renderWithClient();
    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: mockLocalHostEntry.hostId,
        chatId: "chat-1",
        chatTitle: "Fix the flaky test",
      });
    });

    // Synchronously after opening the query has not resolved yet.
    expect(screen.getByTestId("usage-dialog-skeleton")).toBeTruthy();
    // Skeleton visually, sr-only status audibly - the blocks themselves are
    // `aria-hidden`, so without this the state has no accessible name.
    expect(screen.getByRole("status").getAttribute("data-testid")).toBe(
      "usage-dialog-skeleton",
    );
    expect(screen.getByText("Loading usage…").className).toContain("sr-only");

    await screen.findByTestId("usage-cost-figure");
    expect(screen.queryByTestId("usage-dialog-skeleton")).toBeNull();
  });

  it("qualifies an empty local-plane read rather than claiming no usage anywhere", async () => {
    handlerHolder.current = () => {
      const base = usageSummaryResponse();
      return {
        ...base,
        servedBy: "local",
        summary: {
          ...base.summary,
          totals: { ...base.summary.totals, factCount: 0, knownCostUsd: 0 },
          buckets: [],
          chatBuckets: [],
          turnRows: [],
        },
      };
    };
    renderWithClient();
    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: mockLocalHostEntry.hostId,
        chatId: "chat-1",
        chatTitle: "Fix the flaky test",
      });
    });

    await screen.findByTestId("usage-dialog-empty");
    // Without this the dialog makes an account-wide claim out of a
    // machine-local result - the qualification the cost figure carries on
    // the loaded branch has to survive the route into empty.
    expect(
      screen.getByTestId("usage-served-by-local-note").textContent,
    ).toContain("This computer's usage only");
  });

  it("absorbs the sheet's bottom safe-area inset in the body, having no footer", async () => {
    renderWithClient();
    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: mockLocalHostEntry.hostId,
        chatId: "chat-1",
        chatTitle: "Fix the flaky test",
      });
    });
    await screen.findByTestId("usage-cost-figure");

    // The epic dialog's footer takes this inset for it; this dialog has no
    // footer, so the body is what reaches the sheet's `bottom-0` and an
    // expanded drilldown would otherwise scroll under the home indicator.
    expect(screen.getByTestId("chat-usage-dialog").className).toContain(
      "max-[28rem]:bottom-0",
    );
    expect(screen.getByTestId("usage-dialog-body").className).toContain(
      "max-[28rem]:pb-safe-bottom",
    );
  });

  it("opens on a store target and renders the chat's headline + title", async () => {
    renderWithClient();
    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: mockLocalHostEntry.hostId,
        chatId: "chat-1",
        chatTitle: "Fix the flaky test",
      });
    });

    expect(await screen.findByText("Usage — Fix the flaky test")).toBeTruthy();
    const costFigure = await screen.findByTestId("usage-cost-figure");
    expect(costFigure.textContent).toContain("$0.42");
  });

  it("expands to the per-turn drill-down on click, honoring the truncation flag", async () => {
    const user = userEvent.setup();
    renderWithClient();
    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: mockLocalHostEntry.hostId,
        chatId: "chat-1",
        chatTitle: "Fix the flaky test",
      });
    });
    await screen.findByTestId("usage-cost-figure");

    expect(screen.queryByTestId("usage-turn-drilldown")).toBeNull();
    await user.click(screen.getByTestId("chat-usage-drilldown-toggle"));

    await waitFor(() => {
      expect(screen.getByTestId("usage-turn-drilldown")).toBeTruthy();
    });
    expect(screen.getByText("claude-sonnet-5")).toBeTruthy();
  });

  it("closing via the dialog's own close control clears the store target", async () => {
    const user = userEvent.setup();
    renderWithClient();
    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: mockLocalHostEntry.hostId,
        chatId: "chat-1",
        chatTitle: "Fix the flaky test",
      });
    });
    await screen.findByTestId("usage-cost-figure");

    await user.click(screen.getByRole("button", { name: /close/i }));

    await waitFor(() => {
      expect(useChatUsageDialogStore.getState().target).toBeNull();
    });
  });
});

describe("<ChatUsageDialog /> names the chat by its kind", () => {
  const CHAT_ROW: ChatProjection = {
    id: "chat-1",
    title: "",
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: mockLocalHostEntry.hostId,
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
  };
  const opened: OpenedStoreForTest[] = [];

  afterEach(() => {
    for (const handle of opened) handle.dispose();
    opened.length = 0;
  });

  function renderInTask(chat: ChatProjection | null): void {
    const handle = openStoreForTest({
      epicId: "epic-usage-kind",
      userId: null,
      factories: {
        streamClientFactory: () => ({
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => undefined,
        }),
        laneSelection: null,
      },
      writeCommand: null,
    });
    opened.push(handle);
    if (chat !== null) {
      handle.store.setState({
        chats: { allIds: [chat.id], byId: { [chat.id]: chat } },
      });
    }
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <EpicSessionContext.Provider value={handle}>
        <QueryClientProvider client={queryClient}>
          <ChatUsageDialog />
        </QueryClientProvider>
      </EpicSessionContext.Provider>,
    );
    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: mockLocalHostEntry.hostId,
        chatId: "chat-1",
        chatTitle: "Fix the flaky test",
      });
    });
  }

  it("says 'this bot' in the description and the empty hint for a root chat of the task", async () => {
    emptyUsage();
    renderInTask(CHAT_ROW);
    const empty = await screen.findByTestId("usage-dialog-empty");
    expect(empty.textContent).toContain(
      "Turns in this bot haven't reported any usage yet.",
    );
    expect(screen.getByTestId("chat-usage-dialog").textContent).toContain(
      "Cost and token usage for this bot's full history.",
    );
  });

  it("says 'this thread' for a thread of the task", async () => {
    emptyUsage();
    renderInTask({ ...CHAT_ROW, chatKind: "thread" });
    const empty = await screen.findByTestId("usage-dialog-empty");
    expect(empty.textContent).toContain(
      "Turns in this thread haven't reported any usage yet.",
    );
    expect(screen.getByTestId("chat-usage-dialog").textContent).toContain(
      "Cost and token usage for this thread's full history.",
    );
  });

  it("keeps 'this agent' for a chat the task does not hold", async () => {
    emptyUsage();
    renderInTask(null);
    const empty = await screen.findByTestId("usage-dialog-empty");
    expect(empty.textContent).toContain(
      "Turns in this agent haven't reported any usage yet.",
    );
    expect(screen.getByTestId("chat-usage-dialog").textContent).toContain(
      "Cost and token usage for this agent's full history.",
    );
  });
});

describe("<ChatUsageDialog /> marks its chat from the task named by epicId", () => {
  const EPIC_ID = "epic-usage-marks";
  const HOST_ID = mockLocalHostEntry.hostId;
  const LOOK: ChatAppearance = {
    mark: { kind: "mascot", shape: "cat" },
    color: "#63c58e",
    eyewear: "none",
    accessory: "horns",
  };

  afterEach(() => {
    coolAllEpics();
  });

  function warmTask(overrides: Partial<ChatProjection>): void {
    warmEpic(EPIC_ID, [
      chatProjection("bot", {
        chatKind: "bot",
        hostId: HOST_ID,
        appearance: LOOK,
        ...overrides,
      }),
      chatProjection("thread", {
        chatKind: "thread",
        threadOf: "bot",
        hostId: HOST_ID,
        ...overrides,
      }),
      chatProjection("worker", {
        chatKind: "agent",
        parentId: "bot",
        hostId: HOST_ID,
        ...overrides,
      }),
    ]);
  }

  async function openFor(
    chatId: string,
    extra: {
      epicId: string | null;
      ownerUserId: string | null;
      hostId: string;
    },
  ): Promise<HTMLElement> {
    renderWithClient();
    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: extra.hostId,
        chatId,
        chatTitle: "Fix the flaky test",
        epicId: extra.epicId,
        ownerUserId: extra.ownerUserId,
      });
    });
    await screen.findByTestId("usage-cost-figure");
    return screen.getByTestId("chat-usage-dialog");
  }

  const OPEN = { epicId: EPIC_ID, ownerUserId: null, hostId: HOST_ID };

  it("draws a bot's mascot in its saved look in the title, and calls it a bot", async () => {
    warmTask({});
    const dialog = await openFor("bot", OPEN);
    const mascot = within(dialog).getByTestId("bot-mascot-bot");
    const drawn = (element: Element): string =>
      element.outerHTML.replace(/_r_[a-z0-9]+_/g, "id");
    const { container, unmount } = render(
      <BotMascot chatId="bot" appearance={LOOK} />,
    );
    const standalone = drawn(within(container).getByTestId("bot-mascot-bot"));
    unmount();
    expect(drawn(mascot)).toBe(standalone);
    expect(dialog.textContent).toContain("Usage — Fix the flaky test");
    expect(dialog.textContent).toContain("this bot's full history");
  });

  it("draws a thread's mark and calls it a thread", async () => {
    warmTask({});
    const dialog = await openFor("thread", OPEN);
    expect(within(dialog).getByTestId("thread-mark")).not.toBeNull();
    expect(dialog.textContent).toContain("this thread's full history");
  });

  it("draws a worker's mark and calls it a worker", async () => {
    warmTask({});
    const dialog = await openFor("worker", OPEN);
    expect(within(dialog).getByTestId("worker-mark")).not.toBeNull();
    expect(dialog.textContent).toContain("this worker's full history");
  });

  it("draws no mark, and keeps 'agent', for a task that is not open", async () => {
    const dialog = await openFor("bot", OPEN);
    expect(dialog.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(within(dialog).queryByTestId("thread-mark")).toBeNull();
    expect(within(dialog).queryByTestId("worker-mark")).toBeNull();
    expect(dialog.textContent).toContain("this agent's full history");
  });

  it("draws no mark when the target names no task", async () => {
    warmTask({});
    const dialog = await openFor("bot", { ...OPEN, epicId: null });
    expect(dialog.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
  });

  it("draws no mark when the target's host is not the record's host", async () => {
    warmTask({});
    const dialog = await openFor("bot", { ...OPEN, hostId: "host-elsewhere" });
    expect(dialog.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(dialog.textContent).toContain("this agent's full history");
    expect(dialog.textContent).not.toContain("this bot's full history");
  });

  it("draws no mark when the target's owner did not write the record", async () => {
    warmTask({ userId: "owner-1" });
    const dialog = await openFor("bot", { ...OPEN, ownerUserId: "owner-2" });
    expect(dialog.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(dialog.textContent).toContain("this agent's full history");
    expect(dialog.textContent).not.toContain("this bot's full history");
  });

  it("says 'this agent' in the empty state when the target's owner did not write the record", async () => {
    emptyUsage();
    warmTask({ userId: "owner-1" });
    renderWithClient();
    act(() => {
      useChatUsageDialogStore.getState().open({
        hostId: HOST_ID,
        chatId: "bot",
        chatTitle: "Fix the flaky test",
        epicId: EPIC_ID,
        ownerUserId: "owner-2",
      });
    });
    const empty = await screen.findByTestId("usage-dialog-empty");
    expect(empty.textContent).toContain(
      "Turns in this agent haven't reported any usage yet.",
    );
  });

  it("draws the mark when the target's owner wrote the record", async () => {
    warmTask({ userId: "owner-1" });
    const dialog = await openFor("thread", { ...OPEN, ownerUserId: "owner-1" });
    expect(within(dialog).getByTestId("thread-mark")).not.toBeNull();
    expect(dialog.textContent).toContain("this thread's full history");
  });
});
