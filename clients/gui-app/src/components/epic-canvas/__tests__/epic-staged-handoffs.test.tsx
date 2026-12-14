import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { EpicStagedHandoffs } from "@/components/epic-canvas/epic-staged-handoffs";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
} from "@/lib/registries/epic-session-registry";
import { TaskPresentationContext } from "@/lib/registries/task-presentation";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";

const EPIC_ID = "epic-staged-handoffs";
const TAB_ID = "epic-staged-handoffs-tab";

const modalHarness = vi.hoisted(() => ({ nextId: 0 }));
vi.mock("@/components/epic-canvas/sidebar/new-conversation-modal", async () => {
  const React = await import("react");
  return {
    NewConversationModalHost: (props: { readonly active: boolean }) => {
      const [instanceId] = React.useState(() => ++modalHarness.nextId);
      return React.createElement("div", {
        "data-testid": "new-conversation-modal-host",
        "data-active": String(props.active),
        "data-instance": String(instanceId),
      });
    },
  };
});

vi.mock("@/components/epic-canvas/sidebar/new-terminal-staged-handoff", () => ({
  NewTerminalStagedHandoff: () => (
    <div data-testid="new-terminal-staged-handoff" />
  ),
}));

const hostClient = {
  createRequesterForHostId: (hostId: string) => ({
    ...hostClient,
    getActiveHostId: () => hostId,
  }),
  getActiveHostId: () => "host-test",
  getActiveHost: () => null,
  getRequestContextUserId: () => null,
  onChange: () => () => undefined,
  request: vi.fn(() => Promise.resolve({ tasks: [], hasMore: false })),
};

const authService = {
  revalidateCurrentContext: vi.fn(() => Promise.resolve({ kind: "valid" })),
};

vi.mock("@/lib/host", () => ({
  useHostClient: () => hostClient,
  useHostRuntimeClient: () => hostClient,
  useHostBinding: () => ({ hostClient }),
  useAuthService: () => authService,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

describe("EpicStagedHandoffs", () => {
  beforeEach(() => {
    modalHarness.nextId = 0;
    useStagedSandboxStore.setState({ bySurface: {} });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    __getOpenEpicRegistryForTests().disposeAll();
    useStagedSandboxStore.setState({ bySurface: {} });
  });

  it("holds the same pending modal across hide, with no background controls, then removes it after handoff", async () => {
    let acquired: OpenEpicStoreHandle | null = null;
    const rememberHandle = (handle: OpenEpicStoreHandle) => {
      acquired = handle;
    };
    function Capture(): null {
      const handle = useMaybeOpenEpicHandle();
      useEffect(() => {
        if (handle !== null) rememberHandle(handle);
      }, [handle]);
      return null;
    }

    const queryClient = new QueryClient();
    const holdOwedWrite = vi.spyOn(getEpicSessionController(), "holdOwedWrite");
    const renderFixture = (
      visible: boolean,
      active: boolean,
      current: OpenEpicStoreHandle | null,
    ) =>
      render(
        <TestRouterProvider>
          <PaneVisibilityContext.Provider value={visible}>
            <QueryClientProvider client={queryClient}>
              <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
                <Capture />
              </TestEpicSessionTab>
              <EpicSessionContext.Provider value={current}>
                <TaskPresentationContext value={null}>
                  <EpicStagedHandoffs
                    epicId={EPIC_ID}
                    tabId={TAB_ID}
                    active={active}
                  />
                </TaskPresentationContext>
              </EpicSessionContext.Provider>
            </QueryClientProvider>
          </PaneVisibilityContext.Provider>
        </TestRouterProvider>,
      );

    const view = renderFixture(true, true, null);
    await waitFor(() => expect(acquired).not.toBeNull());
    const sessionHandle = acquired;
    expect(sessionHandle).not.toBeNull();

    const surfaceKey = newConversationSurfaceKey(EPIC_ID);
    act(() => {
      const store = useStagedSandboxStore.getState();
      store.stage(surfaceKey, STAGED_NEW_TARGET);
      store.report(surfaceKey, {
        phase: "creating",
        ownerId: TAB_ID,
        sendTaken: true,
      });
    });
    view.rerender(
      <TestRouterProvider>
        <PaneVisibilityContext.Provider value>
          <QueryClientProvider client={queryClient}>
            <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
              <Capture />
            </TestEpicSessionTab>
            <EpicSessionContext.Provider value={sessionHandle}>
              <TaskPresentationContext value={null}>
                <EpicStagedHandoffs epicId={EPIC_ID} tabId={TAB_ID} active />
              </TaskPresentationContext>
            </EpicSessionContext.Provider>
          </QueryClientProvider>
        </PaneVisibilityContext.Provider>
      </TestRouterProvider>,
    );

    const modal = await screen.findByTestId("new-conversation-modal-host");
    const modalInstance = modal.getAttribute("data-instance");
    expect(modal.getAttribute("data-active")).toBe("true");
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(sessionHandle);

    view.rerender(
      <TestRouterProvider>
        <PaneVisibilityContext.Provider value={false}>
          <QueryClientProvider client={queryClient}>
            <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
              <Capture />
            </TestEpicSessionTab>
            <EpicSessionContext.Provider value={null}>
              <TaskPresentationContext value={null}>
                <EpicStagedHandoffs
                  epicId={EPIC_ID}
                  tabId={TAB_ID}
                  active={false}
                />
              </TaskPresentationContext>
            </EpicSessionContext.Provider>
          </QueryClientProvider>
        </PaneVisibilityContext.Provider>
      </TestRouterProvider>,
    );

    const hiddenModal = screen.getByTestId("new-conversation-modal-host");
    expect(hiddenModal.getAttribute("data-instance")).toBe(modalInstance);
    expect(hiddenModal.getAttribute("data-active")).toBe("false");
    expect(screen.queryByTestId("new-terminal-staged-handoff")).toBeNull();
    expect(holdOwedWrite).toHaveBeenCalledWith(EPIC_ID);
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(sessionHandle);

    act(() => useStagedSandboxStore.getState().clear(surfaceKey));
    expect(screen.queryByTestId("new-conversation-modal-host")).toBeNull();
    queryClient.clear();
  });
});
