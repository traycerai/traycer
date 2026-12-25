/**
 * The ended view while its task's session comes and goes: the real tile, its
 * error boundary, the New bot body and the task's own reads, over a live
 * session with an empty task.
 */
// Load the shared boundary mocks before importing the components under test.
import {
  RUNNER_HOST,
  SANDBOX_HOST,
  SEEDED,
  SEND_ID,
  installLocksAndHydrateComposer,
  mocks,
  seed,
} from "@/components/sandboxes/__tests__/pending-sandbox-send-fixture";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { renderTile } from "@/components/epic-canvas/renderers/tile-render";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { pane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import type { ChatOpeningTileRef } from "@/stores/epics/canvas/types";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  clearOpeningSends,
  recordOpeningSend,
  showOpeningNewBot,
} from "@/stores/sandboxes/opening-send-store";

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

const CHAT_ID = pendingSandboxSendChatId(SEND_ID);

const NODE: ChatOpeningTileRef = {
  type: "chat-opening",
  id: CHAT_ID,
  instanceId: "opening-tile",
  name: "New chat",
  hostId: UNKNOWN_HOST_PLACEHOLDER,
};

const hostStub = {
  getRequestContextUserId: () => "user-1",
  getActiveHostId: () => SANDBOX_HOST,
  onChange: () => () => undefined,
  request: () => new Promise<never>(() => undefined),
  requestWithOptions: () => new Promise<never>(() => undefined),
  createRequesterForHostId: (): unknown => hostStub,
};

/** The tile in its own error boundary, with the task's session or without it. */
function tile(client: QueryClient, session: OpenEpicStoreHandle | null) {
  return (
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <EpicSessionContext value={session}>
            {renderTile({
              node: NODE,
              viewTabId: "tab-1",
              tileId: "pane-1",
              epicId: "epic-1",
              isActive: true,
            })}
          </EpicSessionContext>
        </TooltipProvider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
}

function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

async function editor(): Promise<HTMLElement> {
  const found = await screen.findByTestId("composer-editor");
  await waitFor(() => expect(editorOf(found).isInitialized).toBe(true));
  return found;
}

let restoreLocks: () => void = () => undefined;

beforeEach(async () => {
  restoreLocks = await installLocksAndHydrateComposer();
  clearOpeningSends();
  seed({ ...SEEDED, phase: "creating", created: false });
  mocks.hostClient = hostStub;
  mocks.sandboxCatalogue = { providers: [] };
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
  useEpicCanvasStore
    .getState()
    .seedEpic("epic-1", { tabId: "tab-1", name: "Sandbox task" }, []);
  useEpicCanvasStore.setState({
    canvasByTabId: {
      "tab-1": {
        root: pane("pane-1", [NODE.instanceId]),
        activePaneId: "pane-1",
        tilesByInstanceId: { [NODE.instanceId]: NODE },
        sizesByGroupId: {},
      },
    },
  });
  recordOpeningSend({
    sendId: SEND_ID,
    epicId: "epic-1",
    instanceId: NODE.instanceId,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    createdAt: 1_000,
    typed: null,
    selection: null,
  });
  // The start ended: its message is in the task's New bot draft.
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
  useNewConversationModalStore.getState().setContent("epic-1", MESSAGE_CONTENT);
  showOpeningNewBot(CHAT_ID, {
    epicId: "epic-1",
    tabId: "tab-1",
    placement: null,
    parentId: null,
    hostId: null,
  });
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  restoreLocks();
  clearOpeningSends();
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
  useLandingDraftStore.setState({ drafts: [] });
});

describe("an ended chat whose task has no session", () => {
  it("shows a spinner, and draws its box with the message by itself once the session is there", async () => {
    const client = newClient();
    const view = render(tile(client, null));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("chat-ended-loading")).toBeTruthy();

    view.rerender(
      tile(client, newEmptyEpicSession("epic-1", SANDBOX_HOST).handle),
    );

    const box = await editor();
    expect(screen.queryByTestId("chat-ended-loading")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("chat-ended-view").contains(box)).toBe(true);
    await waitFor(() =>
      expect(editorOf(box).getText()).toBe("fix the login bug"),
    );
  });

  it("keeps what was typed in the box while the session is away", async () => {
    const client = newClient();
    const session = newEmptyEpicSession("epic-1", SANDBOX_HOST).handle;
    const view = render(tile(client, session));
    typeInto(await editor(), " typed before it left");

    act(() => view.rerender(tile(client, null)));
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    view.rerender(tile(client, session));

    const box = await editor();
    await waitFor(() =>
      expect(editorOf(box).getText()).toBe(
        "fix the login bug typed before it left",
      ),
    );
  });
});
