import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { ChatContinueHereResponse } from "@traycer/protocol/host/chat-serving/index";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostRpcRegistry } from "@/lib/host";
import { ChangeHostDialogMount } from "@/components/epic-canvas/renderers/change-host-dialog-mount";
import { ChatDeadTileBannerContainer } from "@/components/epic-canvas/renderers/chat-tile";
import {
  chatMoveClient,
  chatMoveRunnerHost,
  computer,
  ENVIRONMENTS,
  offline,
  openMovedChatTab,
  PERSONAL_ENVIRONMENT_ID,
  personalSandbox,
  registryRows,
  SANDBOX_HOST_ID,
  sandboxRow,
  SOURCE_HOST_ID,
  VIEWER_ID,
} from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { resetChatLiveMovesForTests } from "@/lib/chats/chat-live-move-state";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  closeChangeHost,
  openChangeHost,
  useChangeHostDialogStore,
} from "@/stores/chats/change-host-dialog-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";

/**
 * The dialog drawn by its task tab, not by the control that opened it: the real
 * banner, mount, destinations and move. The stubs are the ones the dialog's own
 * tests use, and the banner's reads of the chat and its sandbox.
 */

const harness = vi.hoisted(() => ({
  directory: [] as HostDirectoryEntry[],
  sandboxes: [] as SandboxSummary[],
  runnerHost: null as MockRunnerHost | null,
  client: null as HostClient<HostRpcRegistry> | null,
  reach: vi.fn<(hostId: string, signal: AbortSignal) => Promise<boolean>>(),
}));

vi.mock("sonner", () => ({ toast: vi.fn() }));
vi.mock("@/lib/host-error-toast", () => ({ toastFromHostError: vi.fn() }));
vi.mock("@/lib/host", () => ({ useHostBinding: () => null }));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => harness.runnerHost,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useDerivedEffectiveHostId: () => null,
  useEffectiveHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: harness.directory,
    isError: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) =>
    harness.directory.find((entry) => entry.hostId === hostId) ?? null,
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data: { hosts: registryRows(harness.directory) },
    isError: false,
    refetch: () => undefined,
  }),
  useRegisteredHostsPollLiveness: () => undefined,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRows: () => ({
    data: harness.sandboxes,
    isError: false,
    isLoading: false,
    refetch: () => undefined,
  }),
  useSandboxRow: () => undefined,
}));
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => ({
  useRemoteSessionsPollReadiness: () => () => false,
}));
vi.mock("@/hooks/host/use-host-lease", () => ({ useHostLeases: () => [] }));
vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => true,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "viewer-1",
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: ENVIRONMENTS },
    isLoading: false,
    isError: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  readsHostBindingsFromPool: () => true,
  useHostEnvironmentBindings: () => ({
    byHostId: new Map<string, EnvironmentHostBinding>(),
    ownSettingsHostIds: [],
    failedHostIds: [],
    retryFailed: () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => harness.client,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
}));
vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>()),
  wakeSandboxOnPick: () => undefined,
  wakeSandboxOnPickAndReach: (
    host: { readonly hostId: string },
    signal: AbortSignal,
  ) => harness.reach(host.hostId, signal),
}));
vi.mock("@/hooks/sandboxes/use-chat-sandbox-state", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-chat-sandbox-state")
  >()),
  useChatSandboxState: () => ({ kind: "none" }),
}));
vi.mock(
  "@/components/epic-canvas/renderers/use-chat-clone-on-host-switch",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/renderers/use-chat-clone-on-host-switch")
    >()),
    useChatCloneTargetLabel: () => null,
  }),
);
vi.mock("@/components/epic-canvas/renderers/use-chat-clone-offer", () => ({
  useChatOfferOwner: () => "viewer-1",
  useChatCloneOffer: () => ({
    sourceOwnerUserId: "viewer-1",
    sourceTitle: "Agent",
    chatKind: "bot",
    ownedByViewer: true,
    environmentOwned: false,
    offer: {
      cloning: false,
      unavailableOnPool: false,
      readUnavailableOnPool: () => false,
      clone: () => undefined,
    },
  }),
}));

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const CHAT_ID = "chat-1";
const CHAT = {
  epicId: EPIC_ID,
  tabId: TAB_ID,
  chatId: CHAT_ID,
  sourceHostId: SOURCE_HOST_ID,
  sourceOwnerUserId: VIEWER_ID,
};

const request = vi.fn<() => Promise<ChatContinueHereResponse>>();
let queryClient = new QueryClient();

/** The banner stays while its computer is offline; the mount stays either way. */
function TaskTab(props: {
  readonly onBanner: (remove: () => void) => void;
}): ReactNode {
  const [offlineSource, setOfflineSource] = useState(true);
  props.onBanner(() => setOfflineSource(false));
  return (
    <>
      {offlineSource ? (
        <ChatDeadTileBannerContainer
          {...CHAT}
          hostLabel="Old Mac"
          reason="host-offline"
          showsPublishedCopy={false}
          testId="banner"
          renderExtraActions={undefined}
        />
      ) : null}
      <ChangeHostDialogMount tabId={TAB_ID} />
    </>
  );
}

function renderTaskTab(): { readonly removeBanner: () => void } {
  let remove: () => void = () => undefined;
  render(
    <QueryClientProvider client={queryClient}>
      <TaskTab
        onBanner={(next) => {
          remove = next;
        }}
      />
    </QueryClientProvider>,
  );
  return { removeBanner: () => act(() => remove()) };
}

function openChatTab(tabId: string): void {
  openMovedChatTab({
    tabId,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    hostId: SOURCE_HOST_ID,
  });
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

beforeEach(() => {
  harness.runnerHost = chatMoveRunnerHost();
  harness.directory = [
    offline(computer(SOURCE_HOST_ID, "Old Mac")),
    personalSandbox(SANDBOX_HOST_ID, "Box", "suspended"),
  ];
  harness.sandboxes = [
    sandboxRow(SANDBOX_HOST_ID, {
      displayName: "Box",
      state: "suspended",
      environmentId: PERSONAL_ENVIRONMENT_ID,
    }),
  ];
  harness.reach.mockReset();
  request.mockReset();
  request.mockResolvedValue({
    kind: "accepted",
    operationId: "5f0b1d1e-5c3a-4a55-9b52-2f1e0c9a7d11",
    ownerHostId: SANDBOX_HOST_ID,
  });
  harness.client = chatMoveClient(request);
  queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  closeChangeHost();
  resetNegotiatedManifests();
  resetChatLiveMovesForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __getChatSessionRegistryForTests().disposeAll();
});

/** Opens the dialog from the banner and moves to the sleeping sandbox. */
function moveFromBanner(): {
  readonly reached: PromiseWithResolvers<boolean>;
  readonly removeBanner: () => void;
} {
  const reached = Promise.withResolvers<boolean>();
  harness.reach.mockReturnValue(reached.promise);
  openChatTab(TAB_ID);
  const tab = renderTaskTab();
  fireEvent.click(button("Change host"));
  fireEvent.click(screen.getByRole("option", { name: /Box/ }));
  fireEvent.click(button("Move"));
  return { reached, removeBanner: tab.removeBanner };
}

async function answer(reached: PromiseWithResolvers<boolean>): Promise<void> {
  await act(async () => {
    reached.resolve(true);
    await reached.promise;
  });
}

describe("the Change host dialog of a task tab", () => {
  it("keeps waiting for the woken host after its banner goes, then moves once", async () => {
    const { reached, removeBanner } = moveFromBanner();

    removeBanner();

    expect(screen.queryByTestId("banner")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(button("Move").getAttribute("aria-busy")).toBe("true");
    expect(button("Cancel").disabled).toBe(false);
    expect(request).not.toHaveBeenCalled();

    await answer(reached);

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0]).toEqual(
      expect.arrayContaining([
        "chat.continueHere",
        expect.objectContaining({ chatId: CHAT_ID }),
      ]),
    );
  });

  it("goes with the chat's tab, ending the wait and sending nothing", async () => {
    const { reached } = moveFromBanner();
    const root =
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root ?? null;
    const pane = collectPanes(root).at(0);
    if (pane === undefined) throw new Error("the tab has no pane");

    act(() => {
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(TAB_ID, pane.id, `tile-${CHAT_ID}`);
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.reach.mock.calls[0][1].aborted).toBe(true);
    expect(useChangeHostDialogStore.getState().request).toBeNull();

    await answer(reached);

    expect(request).not.toHaveBeenCalled();
  });

  it("draws nothing for a request of another task tab", () => {
    openChatTab("tab-2");
    openChatTab(TAB_ID);
    renderTaskTab();

    act(() => {
      openChangeHost({
        chat: { ...CHAT, tabId: "tab-2" },
        name: "Agent",
        pickedHostId: null,
        mobileTarget: null,
      });
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useChangeHostDialogStore.getState().request).not.toBeNull();
  });
});
