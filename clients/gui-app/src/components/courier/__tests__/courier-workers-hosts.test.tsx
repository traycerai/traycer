import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostNotificationsIndicatorState } from "@traycer/protocol/host/notifications/contracts";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { useCourierWorkerLists } from "@/components/courier/courier-worker-lists";
import { CourierWorkersProvider } from "@/components/courier/courier-workers";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  clientsByHostId,
  feedMode,
  HOST_A,
  HOST_B,
  indicatorReadBehavior,
  observedDirectories,
  servingHost,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-state";
import {
  createHarness,
  fetchesSettled,
  lit,
  type Harness,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * The bot's dock asks each owning host about its workers' failures with no
 * panel above it to have asked first: no inherited indicators, real clients
 * over a mock messenger, so what each host was asked is seen on the wire.
 */

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { ...actual, useHostBinding: state.fixtureHostBinding };
});
vi.mock("@/hooks/host/use-host-directory-reading", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-reading")
    >();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { ...actual, useHostDirectoryReading: state.fixtureDirectoryReading };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { useHostClientForHostId: state.fixtureClientForHostId };
});
vi.mock("@/hooks/host/use-notifications-serving-host-entry", async () => {
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { useNotificationsServingHostId: () => state.servingHost.value };
});
vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return {
    ...actual,
    useNotificationFeedMode: () => state.feedMode.value,
    useNotificationFeedModeSettling: () => false,
  };
});
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const EPIC_ID = "epic-worker-hosts";
const BOT = "bot";

function Failed(): ReactNode {
  const lists = useCourierWorkerLists();
  return (
    <output data-testid="failed">
      {lists.failed.map((worker) => worker.id).join(",")}
    </output>
  );
}

function mount(harness: Harness): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, { chatKind: "bot", hostId: HOST_A }),
    chatProjection("w-a", { chatKind: "agent", parentId: BOT, hostId: HOST_A }),
    chatProjection("w-b", { chatKind: "agent", parentId: BOT, hostId: HOST_B }),
    chatProjection("w-hostless", {
      chatKind: "agent",
      parentId: BOT,
      hostId: null,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  render(
    <QueryClientProvider client={harness.queryClient}>
      <EpicSessionContext value={handle}>
        <CourierSkinContext value>
          <CourierWorkersProvider epicId={EPIC_ID} chatId={BOT}>
            <Failed />
          </CourierWorkersProvider>
        </CourierSkinContext>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
}

const failed = (): string => screen.getByTestId("failed").textContent;

afterEach(() => {
  cleanup();
  coolAllEpics();
  feedMode.value = "local";
  servingHost.value = null;
  clientsByHostId.value = new Map();
  observedDirectories.value = [];
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  indicatorReadBehavior.hostId = null;
  indicatorReadBehavior.mode = "normal";
  useSelectionAuthorityStore.setState({ leases: [] });
});

describe("a bot's workers on two hosts, with no panel open", () => {
  it("asks each owning host once about its own workers, never a hostless one, and counts a remote failure until it clears", async () => {
    const remoteRows: Record<string, HostNotificationsIndicatorState> = {
      "w-b": lit({ unreadFailure: true }),
    };
    const harness = createHarness([
      [HOST_A, { "w-a": lit({}) }],
      [HOST_B, remoteRows],
    ]);

    mount(harness);

    await waitFor(() => {
      expect(failed()).toBe("w-b");
    });
    await act(async () => {
      await fetchesSettled(harness.queryClient);
    });
    expect(harness.hosts.get(HOST_A)?.asked).toEqual([["w-a"]]);
    expect(harness.hosts.get(HOST_B)?.asked).toEqual([["w-b"]]);

    delete remoteRows["w-b"];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) =>
          JSON.stringify(query.queryKey).includes("w-b") &&
          JSON.stringify(query.queryKey).includes(HOST_B),
      });
    });

    await waitFor(() => {
      expect(failed()).toBe("");
    });
  });
});
