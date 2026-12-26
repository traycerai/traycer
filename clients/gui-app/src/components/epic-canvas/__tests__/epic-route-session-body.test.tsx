/**
 * WHICH effects this component mounts, and under which gate.
 *
 * Placement only. The record channel's own behaviour across a park - that the
 * 20s poll really runs while the tab is merely hidden and really stops at the
 * park, observed as `epic.listChatRecords` frames on a
 * real transport - lives in `epic-route-record-polls-parking.test.tsx`, which
 * mounts the REAL hook. It has to be a separate file because `vi.mock` is
 * file-scoped: the mocks below are what let this file ask "is the hook mounted
 * for an INACTIVE pane", and they are exactly what makes a poll unobservable.
 *
 * So do not add a claim about polling, refetching or intervals here. A hook
 * invocation count moves with React re-renders and says nothing about either.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import {
  EpicSurfaceActiveContext,
  EpicSurfaceAddressContext,
} from "@/components/epic-tabs/epic-surface-route-context";
import type { EpicFocusSearch } from "@/routes/epic-route-search";
import { EpicRouteSessionBody } from "@/components/epic-canvas/epic-route-session-body";

const useInitialChatHandoffMock = vi.hoisted(() => vi.fn());
const useEpicRouteSynchronizationMock = vi.hoisted(() => vi.fn());
const useEpicSyncChatRecordsMock = vi.hoisted(() => vi.fn());
const useChatLookupSenderMock = vi.hoisted(() => vi.fn());
const useTabChatLookupsMock = vi.hoisted(() => vi.fn());
const parkingHarness = vi.hoisted(() => ({ parked: false }));

vi.mock("@/lib/epics/epic-parking", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epics/epic-parking")>()),
  useEpicParked: () => parkingHarness.parked,
}));

vi.mock("@/components/epic-canvas/hooks/use-initial-chat-handoff", () => ({
  useInitialChatHandoff: useInitialChatHandoffMock,
}));

vi.mock(
  "@/components/epic-canvas/hooks/use-epic-route-synchronization",
  () => ({
    useEpicRouteSynchronization: useEpicRouteSynchronizationMock,
  }),
);

// Both exports, not just the hook this component calls: a factory that lists
// only what today's importer uses answers `undefined` for the rest, and the
// next importer of this module gets a silent no-op instead of a failure.
vi.mock("@/hooks/chats/use-epic-chat-records", () => ({
  useEpicSyncChatRecords: useEpicSyncChatRecordsMock,
  invalidateEpicChatRecords: () => undefined,
}));

vi.mock("@/hooks/chats/use-chat-lookups", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/chats/use-chat-lookups")>()),
  useChatLookupSender: useChatLookupSenderMock,
}));

vi.mock("@/hooks/chats/use-tab-chat-lookups", () => ({
  useTabChatLookups: useTabChatLookupsMock,
}));

vi.mock("@/providers/epic-session-gate", () => ({
  EpicSessionGate: (props: { readonly children: ReactNode }) => props.children,
}));

vi.mock("@/components/epic-canvas/epic-shell", () => ({
  EpicShell: (props: { readonly epicId: string; readonly tabId: string }) => (
    <div
      data-testid="epic-shell"
      data-epic-id={props.epicId}
      data-tab-id={props.tabId}
    />
  ),
}));

vi.mock("@/components/epic-canvas/dialogs/epic-conversion-loss-dialog", () => ({
  EpicConversionLossDialog: () => null,
}));

vi.mock("@/components/epic-canvas/dialogs/epic-migration-modal", () => ({
  EpicMigrationModal: (props: { readonly tabId: string }) => (
    <div data-testid="epic-migration-modal" data-tab-id={props.tabId} />
  ),
}));

vi.mock("@/components/task-move/task-move-moving", () => ({
  TaskMoveLayer: () => <div data-testid="task-move-layer-host" />,
}));

// The tab-level owners of a staged sandbox's send: placement only.
vi.mock("@/components/epic-canvas/sidebar/new-conversation-modal", () => ({
  NewConversationModalHost: () => (
    <div data-testid="new-conversation-modal-host" />
  ),
}));
vi.mock("@/components/epic-canvas/sidebar/new-terminal-staged-handoff", () => ({
  NewTerminalStagedHandoff: () => (
    <div data-testid="new-terminal-staged-handoff" />
  ),
}));

vi.mock("@/components/epic-canvas/epic-plain-terminal-create-owner", () => ({
  EpicPlainTerminalCreateOwner: () => null,
}));

const BODY_PROPS = { epicId: "epic-a", tabId: "tab-a" };
const ADDRESS: EpicFocusSearch = {
  focusedAt: 123,
  focusArtifactId: "artifact-a",
  focusAgentPublicId: undefined,
  focusThreadId: "thread-a",
  migrationSource: undefined,
  focusPaneId: "pane-a",
  focusTileInstanceId: "tile-a",
};

function renderBody(active: boolean): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Wrapper = (wrapperProps: { readonly children: ReactNode }): ReactNode =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      wrapperProps.children,
    );
  render(
    <EpicSurfaceAddressContext value={ADDRESS}>
      <EpicSurfaceActiveContext value={active}>
        <EpicRouteSessionBody {...BODY_PROPS} />
      </EpicSurfaceActiveContext>
    </EpicSurfaceAddressContext>,
    { wrapper: Wrapper },
  );
}

describe("<EpicRouteSessionBody />", () => {
  afterEach(() => {
    cleanup();
    parkingHarness.parked = false;
    useInitialChatHandoffMock.mockReset();
    useEpicRouteSynchronizationMock.mockReset();
    useEpicSyncChatRecordsMock.mockReset();
    useEpicSyncChatRecordsMock.mockReturnValue(null);
    useChatLookupSenderMock.mockReset();
    useTabChatLookupsMock.mockReset();
  });

  it("keeps visual state mounted but suppresses route-global effects when inactive", () => {
    renderBody(false);

    expect(screen.getByTestId("epic-shell").dataset.tabId).toBe("tab-a");
    expect(screen.queryByTestId("task-move-layer-host")).toBeNull();
    expect(useInitialChatHandoffMock).toHaveBeenCalledWith("epic-a", "tab-a");
    expect(useEpicRouteSynchronizationMock).not.toHaveBeenCalled();
    // Session-scoped, NOT route-active-scoped: the chat record channel backs
    // the sidebar tree and every open tile of a background epic, which would
    // lose their swept chats again if it stopped while another tab is in front.
    expect(useEpicSyncChatRecordsMock).toHaveBeenCalledWith("epic-a");
    // So are the reads by id of the chats its tabs name.
    expect(useChatLookupSenderMock).toHaveBeenCalled();
    expect(useTabChatLookupsMock).toHaveBeenCalledWith("epic-a");
    expect(screen.queryByTestId("epic-migration-modal")).toBeNull();
    // A staged sandbox's send started in this tab finishes in the background.
    expect(screen.getByTestId("new-conversation-modal-host")).toBeDefined();
    expect(screen.getByTestId("new-terminal-staged-handoff")).toBeDefined();
  });

  it("runs route synchronization and migration modal only for the active pane", () => {
    renderBody(true);

    expect(screen.getByTestId("task-move-layer-host")).toBeDefined();
    expect(useEpicRouteSynchronizationMock).toHaveBeenCalledWith({
      ...BODY_PROPS,
      focusedAt: ADDRESS.focusedAt,
      focusArtifactId: ADDRESS.focusArtifactId,
      focusAgentPublicId: ADDRESS.focusAgentPublicId,
      focusThreadId: ADDRESS.focusThreadId,
      focusPaneId: ADDRESS.focusPaneId,
      focusTileInstanceId: ADDRESS.focusTileInstanceId,
      poolChats: null,
    });
    expect(screen.getByTestId("epic-migration-modal").dataset.tabId).toBe(
      "tab-a",
    );
  });

  it("stops record polling when an inactive task parks while keeping TaskMoveLayer out", () => {
    parkingHarness.parked = true;
    renderBody(false);

    expect(screen.queryByTestId("task-move-layer-host")).toBeNull();
    expect(useEpicSyncChatRecordsMock).not.toHaveBeenCalled();
  });
});
