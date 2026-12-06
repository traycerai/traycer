/**
 * The time half of the indicator fleet's burst contract: one synchronous loop
 * that updates the query results of 500 computers. That work runs inside the
 * fleet's single TanStack observer batch before React renders, and it grows
 * with the square of the number of computers.
 *
 * This is a BUDGET, not a benchmark. It sits an order of magnitude above what
 * the loop costs today (under 10 ms on a developer machine), so a machine under
 * load does not turn it red, while a change that makes each update cost a
 * render or a per-computer rescan still does. The deterministic half, that the
 * burst commits as often as a single update, is in
 * `chat-indicator-host-scopes.test.tsx`.
 */
import { Profiler, createElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChatIndicatorHostScopes } from "@/components/notifications/chat-indicator-host-scopes";
import { indicatorRequests } from "@/hooks/notifications/use-host-notification-indicators-query";
import { chatIndicatorHostScopes } from "@/lib/notifications/chat-indicator-scopes";
import { notificationsQueryKeys, queryKeys } from "@/lib/query-keys";
import {
  createHarnessForHosts,
  fetchesSettled,
  lit,
  primeChatQueries,
} from "./chat-indicator-host-scopes-fixture";
import { Probe } from "./chat-indicator-host-scopes-probe";

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const state = await import("./chat-indicator-host-scopes-state");
  return { ...actual, useHostBinding: state.fixtureHostBinding };
});
vi.mock("@/hooks/host/use-host-directory-reading", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-reading")
    >();
  const state = await import("./chat-indicator-host-scopes-state");
  return { ...actual, useHostDirectoryReading: state.fixtureDirectoryReading };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const state = await import("./chat-indicator-host-scopes-state");
  return { useHostClientForHostId: state.fixtureClientForHostId };
});
vi.mock("@/hooks/host/use-notifications-serving-host-entry", async () => {
  const state = await import("./chat-indicator-host-scopes-state");
  return { useNotificationsServingHostId: () => state.servingHost.value };
});
vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  const state = await import("./chat-indicator-host-scopes-state");
  return {
    ...actual,
    useNotificationFeedMode: () => state.feedMode.value,
    useNotificationFeedModeSettling: () => false,
  };
});

/** Today's cost is under 10 ms; see the file comment for the margin. */
const BURST_BUDGET_MS = 100;
const COMPUTERS = 500;

describe("indicator fleet observer burst", () => {
  it(`updates ${String(COMPUTERS)} computers' results within ${String(BURST_BUDGET_MS)} ms before React commits`, async () => {
    const hostIds = Array.from(
      { length: COMPUTERS },
      (_unused, index) => `burst-host-${String(index).padStart(3, "0")}`,
    );
    const tabs = hostIds.map((hostId, index) => ({
      hostId,
      chatId: `burst-chat-${String(index).padStart(3, "0")}`,
    }));
    const harness = createHarnessForHosts([], hostIds);
    for (const tab of tabs)
      primeChatQueries(harness.queryClient, tab.hostId, [tab.chatId]);
    let commits = 0;
    const view = render(
      createElement(
        QueryClientProvider,
        { client: harness.queryClient },
        createElement(
          Profiler,
          {
            id: "burst",
            onRender: () => {
              commits += 1;
            },
          },
          createElement(ChatIndicatorHostScopes, {
            freshnessMode: "base",
            scopes: chatIndicatorHostScopes(tabs),
            children: tabs.map((tab) =>
              createElement(Probe, {
                key: tab.hostId,
                hostId: tab.hostId,
                chatId: tab.chatId,
              }),
            ),
          }),
        ),
      ),
    );
    await act(async () => {
      await fetchesSettled(harness.queryClient);
    });
    const keys = tabs.map((tab) => [
      ...queryKeys.hostMethod(
        tab.hostId,
        "host.notifications.indicatorState",
        indicatorRequests([], [tab.chatId], {}, undefined)[0],
      ),
      notificationsQueryKeys.indicatorIdentity("user-a"),
    ]);

    let elapsedMs = 0;
    act(() => {
      const commitsBefore = commits;
      const started = performance.now();
      tabs.forEach((tab, index) => {
        harness.queryClient.setQueryData(keys[index], {
          epics: {},
          chats: { [tab.chatId]: lit({ pendingFork: true }) },
          complete: true,
        });
      });
      elapsedMs = performance.now() - started;
      expect(commits).toBe(commitsBefore);
    });
    await waitFor(() => {
      expect(
        screen.getByTestId(`probe-${tabs[0].hostId}-${tabs[0].chatId}`)
          .textContent,
      ).toBe("fork");
    });
    expect(elapsedMs).toBeLessThan(BURST_BUDGET_MS);
    view.unmount();
  });
});
