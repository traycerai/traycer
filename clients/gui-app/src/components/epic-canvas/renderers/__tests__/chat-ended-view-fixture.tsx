/**
 * The rig of the `chat-ended-view*.test.tsx` suites: the ended view of a new
 * task's first chat with the real tile, driver, strip, New bot body, editor
 * and stores. The host and control plane reads are the pending-send fixture's.
 * Import it before the components under test. It sets up and clears each case.
 */
// Load the shared boundary mocks before importing the components under test.
import {
  RUNNER_HOST,
  SANDBOX_HOST,
  SEEDED,
  SEND_ID,
  SURFACE,
  installLocksAndHydrateComposer,
  mocks,
  seed,
} from "@/components/sandboxes/__tests__/pending-sandbox-send-fixture";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { ReactNode } from "react";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { renderTile } from "@/components/epic-canvas/renderers/tile-render";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { PendingSandboxSendStrip } from "@/components/sandboxes/pending-sandbox-sends";
import { PendingSandboxSendsDriver } from "@/components/sandboxes/pending-sandbox-sends-driver";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  useStagedSandboxStore,
  type StagedSandboxFailure,
} from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  SPEC_A,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatOpeningTileRef } from "@/stores/epics/canvas/types";
import {
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  clearOpeningSends,
  holdOpeningText,
  recordOpeningSend,
} from "@/stores/sandboxes/opening-send-store";

vi.mock("@/hooks/sandboxes/use-sandbox-default-agent", () => ({
  useSandboxDefaultAgent: () => null,
}));
vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) =>
    props.children,
}));
// The mention and slash menus need a host runtime.
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock(
  "@/hooks/host/use-host-negotiated-method-version",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-host-negotiated-method-version")
    >()),
    useHostNegotiatedMethodVersion: () => null,
  }),
);
vi.mock(
  "@/components/chat/composer/use-task-profile-rate-limit-switch",
  () => ({
    useTaskProfileRateLimitSwitch: () => ({
      affectedChatCount: 0,
      switchOtherTaskChats: () => undefined,
    }),
  }),
);
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: false,
  }),
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => null,
}));
// The model picker reads a catalogue this fixture answers only in part.
vi.mock("@/components/home/toolbar/composer-toolbar", () => ({
  ComposerToolbar: () => null,
}));
// The host list's Refresh reads a live host directory.
vi.mock("@/components/settings/host-scope/host-refresh-buttons", () => ({
  HostPickerRefreshControl: () => null,
}));
// The New bot box reads its task's room, which no session holds here.
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => "owner",
  useEpicConnectionStatus: () => "open",
  useEpicNodeOwnerKind: () => "chat",
  useEpicTitle: () => "Sandbox task",
}));
vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useEpicStore: () => ({ chats: { byId: {}, allIds: [] } }),
  useMaybeEpicStore: (_selector: unknown, fallback: unknown) => fallback,
}));
vi.mock("@/hooks/worktree/use-latest-conversation-workspace-seed", () => ({
  useLatestConversationWorkspaceSeed: () => ({ seed: null, pending: false }),
  latestCreatedConversationOwner: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));
vi.mock(
  "@/hooks/environment/use-environment-status-lifecycle",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-status-lifecycle")
    >()),
    useEnvironmentStatusLifecycle: () => undefined,
  }),
);

export const CHAT_ID = pendingSandboxSendChatId(SEND_ID);
export const INSTANCE_ID = "opening-tile";
export const TASK_KEY = newConversationSurfaceKey("epic-1");
export const PIN_KEY = newBotSurfaceKey("epic-1");
export const TYPED = "and then the tests";

export const NODE: ChatOpeningTileRef = {
  type: "chat-opening",
  id: CHAT_ID,
  instanceId: INSTANCE_ID,
  name: "New chat",
  hostId: UNKNOWN_HOST_PLACEHOLDER,
};

const hostStub = {
  getRequestContextUserId: () => "user-1",
  getActiveHostId: () => SANDBOX_HOST,
  resolveHostById: () => null,
  onChange: () => () => undefined,
  request: () => new Promise<never>(() => undefined),
  requestWithOptions: () => new Promise<never>(() => undefined),
  createRequesterForHostId: (): unknown => hostStub,
};

export function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

/** The tile draws its ended box only in its task's session. */
let session: OpenedStoreForTest;

/** The tile alone, so a case can take it away while the driver stays. */
export function tileTree(
  client: QueryClient,
  node: ChatOpeningTileRef,
  visible: boolean,
) {
  return (
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <EpicSessionContext value={session}>
            <PaneVisibilityContext.Provider value={visible}>
              {renderTile({
                node,
                viewTabId: "tab-1",
                tileId: "pane-1",
                epicId: "epic-1",
                isActive: true,
              })}
            </PaneVisibilityContext.Provider>
          </EpicSessionContext>
        </TooltipProvider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
}

export function driverTree(client: QueryClient, around: ReactNode) {
  return (
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <PendingSandboxSendsDriver />
          {around}
        </TooltipProvider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
}

/** The driver, and beside the tile what `around` adds to the task tab. */
export function open(around: ReactNode) {
  const client = newClient();
  render(driverTree(client, around));
  const tile = render(tileTree(client, NODE, true));
  return { client, tile };
}

function holdPane(front: string): void {
  useEpicCanvasStore.setState({
    tabsById: {},
    canvasByTabId: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
  });
  useEpicCanvasStore
    .getState()
    .seedEpic("epic-1", { tabId: "tab-1", name: "Sandbox task" }, []);
  useEpicCanvasStore.setState({
    canvasByTabId: {
      "tab-1": {
        root: {
          ...pane("pane-1", [SPEC_A.instanceId, INSTANCE_ID]),
          activeTabId: front,
        },
        activePaneId: "pane-1",
        tilesByInstanceId: {
          [SPEC_A.instanceId]: SPEC_A,
          [INSTANCE_ID]: NODE,
        },
        sizesByGroupId: {},
      },
    },
  });
}

function record(): void {
  recordOpeningSend({
    sendId: SEND_ID,
    epicId: "epic-1",
    instanceId: INSTANCE_ID,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    createdAt: 1_000,
    typed: null,
    selection: null,
  });
  holdOpeningText(CHAT_ID, {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: TYPED }] }],
  });
}

export async function editor(): Promise<HTMLElement> {
  const found = await screen.findByTestId("composer-editor");
  await waitFor(() => expect(editorOf(found).isInitialized).toBe(true));
  return found;
}

/** The New bot box the tile draws once the start ended. */
export async function endedEditor(): Promise<HTMLElement> {
  await screen.findByTestId("chat-ended-view");
  return editor();
}

export function draftText(): string {
  const content =
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.content ?? null;
  return content === null
    ? ""
    : extractPlainTextFromComposerJSONContent(content);
}

/** Closes the host list: its ask is module state, which the next case would read. */
export async function closeHostList(): Promise<void> {
  const list = await screen.findByTestId("settings-host-switcher-list");
  fireEvent.keyDown(list, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull(),
  );
}

export async function refuse(failure: StagedSandboxFailure): Promise<void> {
  act(() => useStagedSandboxStore.getState().report(SURFACE, { failure }));
  await screen.findByTestId("sandbox-refusal-line");
}

export async function cancelMessage(): Promise<void> {
  await refuse({ kind: "shape" });
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel the message" }),
  );
}

/** A second tab of the task, where a button can be pressed. */
export function addTab(): void {
  useEpicCanvasStore
    .getState()
    .seedEpic("epic-1", { tabId: "tab-2", name: "Sandbox task" }, []);
}

/** The driver and a second tab's strip; the tile's own tab is not drawn yet. */
export function openInOtherTab(around: ReactNode): () => void {
  addTab();
  const client = newClient();
  render(
    driverTree(
      client,
      <>
        <PendingSandboxSendStrip epicId="epic-1" tabId="tab-2" />
        {around}
      </>,
    ),
  );
  return () => {
    render(tileTree(client, NODE, true));
  };
}

export function noPick(): void {
  useSurfaceHostSelectionStore.setState({ selections: {} });
}

let restoreLocks: () => void = () => undefined;

beforeEach(async () => {
  restoreLocks = await installLocksAndHydrateComposer();
  session = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  clearOpeningSends();
  seed({ ...SEEDED, phase: "creating", created: false });
  mocks.hostClient = hostStub;
  mocks.sandboxCatalogue = { providers: [] };
  holdPane(INSTANCE_ID);
  record();
});

afterEach(() => {
  cleanup();
  session.dispose();
  restoreLocks();
  reportChatTileComposing(INSTANCE_ID, false);
  clearOpeningSends();
  useNewConversationModalOpenStore.getState().close();
  useEpicCanvasStore.setState({
    tabsById: {},
    canvasByTabId: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
  });
});
