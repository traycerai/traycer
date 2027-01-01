/**
 * The ended view over a live session with an empty task, as the session comes
 * and goes and as another held message returns: the real tile, its error
 * boundary, the New bot body, the task's own reads and the send driver.
 */
// Load the shared boundary mocks before importing the components under test.
import {
  CODEX_READY,
  RESUME_TARGET,
  RUNNER_HOST,
  SANDBOX_HOST,
  SANDBOX_ID,
  SEEDED,
  SEND_ID,
  SURFACE,
  answerHost,
  answerSandboxRows,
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
import { NewConversationModalHost } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { PendingSandboxSendsDriver } from "@/components/sandboxes/pending-sandbox-sends-driver";
import { TooltipProvider } from "@/components/ui/tooltip";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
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
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { pane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import type { ChatOpeningTileRef } from "@/stores/epics/canvas/types";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  clearOpeningSends,
  recordOpeningSend,
  showOpeningNewBot,
} from "@/stores/sandboxes/opening-send-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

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
  useNewConversationModalOpenStore.getState().close();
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

const SECOND = "and the second message";

function newBotText(): string {
  const content =
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.content ?? null;
  return content === null
    ? ""
    : extractPlainTextFromComposerJSONContent(content);
}

/** The ended box, beside the driver that holds the task's other sends. */
async function openBesideDriver(): Promise<HTMLElement> {
  // The ended chat's own send is over.
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.getState().clear(SURFACE);
  const client = newClient();
  render(
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <PendingSandboxSendsDriver />
      </QueryClientProvider>
    </RunnerHostContext.Provider>,
  );
  render(tile(client, newEmptyEpicSession("epic-1", SANDBOX_HOST).handle));
  const box = await editor();
  await waitFor(() =>
    expect(editorOf(box).getText()).toBe("fix the login bug"),
  );
  return box;
}

/** A second held message of the task, whose sandbox then suspends. */
function secondMessageReturns(): void {
  act(() =>
    seed({
      ...SEEDED,
      send: {
        id: "send-2",
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: SECOND }] },
          ],
        },
        text: SECOND,
      },
      target: RESUME_TARGET,
      phase: "creating",
      created: true,
    }),
  );
  const rows = [
    sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "suspended",
    }),
  ];
  mocks.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: { sandboxes: rows },
  });
  answerHost(SANDBOX_HOST, CODEX_READY);
  answerSandboxRows(rows, Date.now() + 60_000);
}

describe("another held message that returns to an ended chat's task", () => {
  it("is drawn in the emptied box, and the first key adds to it", async () => {
    const box = await openBesideDriver();
    act(() => {
      editorOf(box).commands.clearContent(true);
    });
    await waitFor(() => expect(newBotText()).toBe(""));

    secondMessageReturns();
    await waitFor(() => expect(newBotText()).toBe(SECOND));
    typeInto(await editor(), "!");

    await waitFor(() => expect(newBotText()).toContain("!"));
    expect(newBotText()).toBe(`${SECOND}!`);
  });

  it("leaves a box that holds text as it is, and is saved as a draft", async () => {
    const box = await openBesideDriver();

    secondMessageReturns();
    await waitFor(() =>
      expect(JSON.stringify(useLandingDraftStore.getState().drafts)).toContain(
        SECOND,
      ),
    );

    expect(await editor()).toBe(box);
    expect(editorOf(box).getText()).toBe("fix the login bug");
    expect(newBotText()).toBe("fix the login bug");
  });
});

/** The task's New bot dialog, open over an empty draft, beside the driver. */
async function openDialogBesideDriver(): Promise<HTMLElement> {
  // No chat of this task ended: the dialog is the only box.
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.getState().clear(SURFACE);
  clearOpeningSends();
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
  const client = newClient();
  render(
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <PendingSandboxSendsDriver />
          <EpicSessionContext
            value={newEmptyEpicSession("epic-1", SANDBOX_HOST).handle}
          >
            <EpicSurfaceActiveContext value>
              <NewConversationModalHost epicId="epic-1" tabId="tab-1" />
            </EpicSurfaceActiveContext>
          </EpicSessionContext>
        </TooltipProvider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>,
  );
  act(() => {
    useNewConversationModalOpenStore.getState().open({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: null,
      parentId: null,
      hostId: null,
    });
  });
  const box = await editor();
  expect(editorOf(box).getText()).toBe("");
  return box;
}

describe("a held message that returns while the New bot dialog is open", () => {
  it("is drawn in the empty dialog, which has the keyboard, and the first key adds to it", async () => {
    await openDialogBesideDriver();

    secondMessageReturns();
    await waitFor(async () =>
      expect(editorOf(await editor()).getText()).toBe(SECOND),
    );
    const box = await editor();
    await waitFor(() =>
      expect(box.contains(document.activeElement)).toBe(true),
    );
    // A key goes where the caret is.
    act(() => {
      const { state, view } = editorOf(box);
      view.dispatch(state.tr.insertText("!"));
    });

    await waitFor(() => expect(newBotText()).toBe(`${SECOND}!`));
    expect(editorOf(box).getText()).toBe(`${SECOND}!`);
  });

  it("leaves a dialog that holds text as it is, and is saved as a draft", async () => {
    const box = await openDialogBesideDriver();
    typeInto(box, "my own words");
    act(() => {
      editorOf(box).commands.setTextSelection(4);
    });
    await waitFor(() => expect(newBotText()).toBe("my own words"));

    secondMessageReturns();
    await waitFor(() =>
      expect(JSON.stringify(useLandingDraftStore.getState().drafts)).toContain(
        SECOND,
      ),
    );

    expect(await editor()).toBe(box);
    expect(editorOf(box).getText()).toBe("my own words");
    expect(editorOf(box).state.selection.from).toBe(4);
    expect(editorOf(box).state.selection.to).toBe(4);
    expect(newBotText()).toBe("my own words");
  });
});
