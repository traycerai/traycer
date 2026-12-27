/**
 * The ended view of a new task's first chat: the real tile, driver, strip,
 * New bot body, editor and stores. The host and control plane reads are the
 * pending-send fixture's.
 */
// Load the shared boundary mocks before importing the components under test.
import {
  CODEX_DOWNLOADING,
  CODEX_READY,
  NEW_TARGET,
  RESUME_TARGET,
  RUNNER_HOST,
  SANDBOX_HOST,
  SANDBOX_ID,
  SEEDED,
  SEND_ID,
  SURFACE,
  TASK_PIN_HOST,
  answerHost,
  answerSandboxRows,
  createChatCalls,
  deferred,
  installImmediateExclusiveLocks,
  installLocksAndHydrateComposer,
  listAnswers,
  mocks,
  mountDroppableStrip,
  seed,
  openTask,
} from "@/components/sandboxes/__tests__/pending-sandbox-send-fixture";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  type RenderResult,
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { PENDING_SEND_SURFACE_PREFIX } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { NewConversationModalHost } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { renderTile } from "@/components/epic-canvas/renderers/tile-render";
import {
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  PendingSandboxSendStrip,
  PendingSandboxSendsDriver,
} from "@/components/sandboxes/pending-sandbox-sends";
import { TooltipProvider } from "@/components/ui/tooltip";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { registerActiveModelPicker } from "@/lib/commands/active-model-picker-registry";
import * as retirement from "@/lib/drafts/landing-draft-retirement";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { returnPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxFailure,
} from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  SPEC_A,
  asPane,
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
  readOpeningSend,
  recordOpeningSend,
  showOpeningNewBot,
  useOpeningSendStore,
} from "@/stores/sandboxes/opening-send-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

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

const CHAT_ID = pendingSandboxSendChatId(SEND_ID);
const INSTANCE_ID = "opening-tile";
const TASK_KEY = newConversationSurfaceKey("epic-1");
const PIN_KEY = newBotSurfaceKey("epic-1");
const TYPED = "and then the tests";

const NODE: ChatOpeningTileRef = {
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

function newClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

/** The tile draws its ended box only in its task's session. */
let session: OpenedStoreForTest;

/** The tile alone, so a case can take it away while the driver stays. */
function tileTree(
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

function driverTree(client: QueryClient, around: ReactNode) {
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
function open(around: ReactNode) {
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

async function editor(): Promise<HTMLElement> {
  const found = await screen.findByTestId("composer-editor");
  await waitFor(() => expect(editorOf(found).isInitialized).toBe(true));
  return found;
}

/** The New bot box the tile draws once the start ended. */
async function endedEditor(): Promise<HTMLElement> {
  await screen.findByTestId("chat-ended-view");
  return editor();
}

function draftText(): string {
  const content =
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.content ?? null;
  return content === null
    ? ""
    : extractPlainTextFromComposerJSONContent(content);
}

/** Closes the host list: its ask is module state, which the next case would read. */
async function closeHostList(): Promise<void> {
  const list = await screen.findByTestId("settings-host-switcher-list");
  fireEvent.keyDown(list, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull(),
  );
}

async function refuse(failure: StagedSandboxFailure): Promise<void> {
  act(() => useStagedSandboxStore.getState().report(SURFACE, { failure }));
  await screen.findByTestId("sandbox-refusal-line");
}

async function cancelMessage(): Promise<void> {
  await refuse({ kind: "shape" });
  fireEvent.click(
    await screen.findByRole("button", { name: "Cancel the message" }),
  );
}

/** A second tab of the task, where a button can be pressed. */
function addTab(): void {
  useEpicCanvasStore
    .getState()
    .seedEpic("epic-1", { tabId: "tab-2", name: "Sandbox task" }, []);
}

/** The driver and a second tab's strip; the tile's own tab is not drawn yet. */
function openInOtherTab(around: ReactNode): () => void {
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

function noPick(): void {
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

describe("the tile once the start ended with no chat", () => {
  it("draws the message with the typed text below it, and says so once with nothing else to press", async () => {
    open(<PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />);

    await cancelMessage();
    const box = await endedEditor();

    expect(editorOf(box).getText()).toBe(`fix the login bug\n\n${TYPED}`);
    const lines = screen.getAllByTestId("sandbox-stopped-line");
    expect(lines).toHaveLength(1);
    expect(screen.getByTestId("chat-ended-view").contains(lines[0])).toBe(true);
    expect(
      within(screen.getByTestId("chat-ended-view"))
        .getAllByRole("status")
        .filter((status) => status.contains(lines[0])),
    ).toHaveLength(1);
    expect(
      within(lines[0]).queryByRole("button", {
        name: /Open draft|Add bot|Start/,
      }),
    ).toBeNull();

    act(() =>
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(PIN_KEY, SANDBOX_HOST),
    );

    expect(screen.getAllByTestId("sandbox-stopped-line")).toHaveLength(1);
  });

  it("leaves another message in the box, offers the returned one, and stages nothing", async () => {
    useNewConversationModalStore.getState().setContent("epic-1", {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "mine" }] },
      ],
    });
    open(<PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />);
    await refuse({ kind: "shape" });

    fireEvent.click(await screen.findByTestId("sandbox-refusal-change-shape"));
    const box = await endedEditor();

    expect(editorOf(box).getText()).toBe("mine");
    expect(
      within(screen.getByTestId("chat-ended-view")).getByRole("button", {
        name: "Open draft",
      }),
    ).toBeDefined();
    expect(readStagedSandbox(TASK_KEY)).toBeNull();
    expect(screen.queryByTestId("sandbox-shape-sheet")).toBeNull();
  });

  it("keeps the message when the first key is pressed in its box", async () => {
    open(null);
    await cancelMessage();
    const box = await endedEditor();

    typeInto(box, " now");

    await waitFor(() =>
      expect(draftText()).toBe(`fix the login bug\n${TYPED} now`),
    );
  });

  it("replaces an empty New bot dialog that was open, whose first key would have erased the message", async () => {
    useNewConversationModalOpenStore.getState().open({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: null,
      parentId: null,
      hostId: null,
    });
    open(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-1" />
      </EpicSurfaceActiveContext>,
    );
    await screen.findByRole("dialog");

    // A word held in the tile's box keeps the start from ending in it.
    reportChatTileComposing(INSTANCE_ID, true);
    // The dialog is over the tile: the strip's Cancel is what a person has.
    act(() => {
      useStagedSandboxStore
        .getState()
        .report(SURFACE, { failure: { kind: "shape" } });
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Cancel the message",
        hidden: true,
      }),
    );
    // Gone before the box is drawn: it would not show the message.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByTestId("chat-ended-view")).toBeNull();
    act(() => reportChatTileComposing(INSTANCE_ID, false));
    const box = await endedEditor();
    typeInto(box, " now");

    await waitFor(() =>
      expect(draftText()).toBe(`fix the login bug\n${TYPED} now`),
    );
  });

  it("mounts a dialog opened after the message was written again, and its first key keeps the text typed below", async () => {
    addTab();
    open(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
      </EpicSurfaceActiveContext>,
    );
    // A word held in the tile's box keeps the typed text out of the draft.
    reportChatTileComposing(INSTANCE_ID, true);
    await cancelMessage();
    await waitFor(() => expect(draftText()).toBe("fix the login bug"));
    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    const dialogBox = async (): Promise<HTMLElement> => {
      const dialog = await screen.findByRole("dialog");
      const box = await within(dialog).findByTestId("composer-editor");
      await waitFor(() => expect(editorOf(box).isInitialized).toBe(true));
      return box;
    };
    await dialogBox();

    act(() => reportChatTileComposing(INSTANCE_ID, false));
    // Behind the modal dialog, and so hidden from role queries.
    await screen.findByTestId("chat-ended-view");
    typeInto(await dialogBox(), " now");

    await waitFor(() =>
      expect(draftText()).toBe(`fix the login bug\n${TYPED} now`),
    );
  });

  it("takes a later request for the New bot dialog itself, and comes to the front", async () => {
    open(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-1" />
      </EpicSurfaceActiveContext>,
    );
    await cancelMessage();
    await endedEditor();
    act(() => {
      useEpicCanvasStore
        .getState()
        .prepareSetActiveTileTabFocusTarget(
          "tab-1",
          "pane-1",
          SPEC_A.instanceId,
        );
    });

    act(() => {
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-1",
        placement: null,
        parentId: null,
        hostId: null,
      });
    });

    await waitFor(() =>
      expect(useNewConversationModalOpenStore.getState().request).toBeNull(),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
    const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-1"];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    expect(asPane(canvas.root).activeTabId).toBe(INSTANCE_ID);
  });

  it("fills the draft behind another tab, and mounts the box only when the tile shows", async () => {
    const client = newClient();
    render(driverTree(client, null));
    const tile = render(tileTree(client, NODE, true));
    await refuse({ kind: "shape" });
    tile.rerender(tileTree(client, NODE, false));
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel the message" }),
    );

    await screen.findByTestId("chat-ended-view");
    expect(draftText()).toBe(`fix the login bug\n${TYPED}`);
    expect(screen.queryByTestId("composer-editor")).toBeNull();

    tile.rerender(tileTree(client, NODE, true));

    expect(editorOf(await editor()).getText()).toContain(TYPED);
  });

  it("waits for the word being composed, and keeps all of it", async () => {
    open(null);
    await refuse({ kind: "shape" });
    reportChatTileComposing(INSTANCE_ID, true);
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel the message" }),
    );
    await waitFor(() =>
      expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
    );
    expect(screen.queryByTestId("chat-ended-view")).toBeNull();

    holdOpeningText(CHAT_ID, {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: `${TYPED} too` }],
        },
      ],
    });
    act(() => reportChatTileComposing(INSTANCE_ID, false));

    expect(editorOf(await endedEditor()).getText()).toBe(
      `fix the login bug\n\n${TYPED} too`,
    );
  });
});

describe("the control a button that ended the start leaves open", () => {
  async function chooseAnotherHost(): Promise<void> {
    await refuse({ kind: "shape" });
    fireEvent.click(
      await screen.findByTestId("sandbox-refusal-choose-another-host"),
    );
  }

  it("Use another host: the host list", async () => {
    noPick();
    open(null);

    await chooseAnotherHost();
    await endedEditor();

    await closeHostList();
  });

  it("Use another host, then the tile closed: the next New bot box opens with the list closed", async () => {
    noPick();
    const { tile } = open(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-1" />
      </EpicSurfaceActiveContext>,
    );
    await chooseAnotherHost();
    await endedEditor();
    await screen.findByTestId("settings-host-switcher-list");

    act(() =>
      useEpicCanvasStore
        .getState()
        .closeCanvasTab("tab-1", "pane-1", INSTANCE_ID),
    );
    tile.unmount();
    act(() => {
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-1",
        placement: null,
        parentId: null,
        hostId: null,
      });
    });
    await editor();

    expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull();
  });

  it("Use a named computer: that computer picked, the list closed and the caret in the box", async () => {
    open(null);

    await chooseAnotherHost();
    // Whatever the box held for this task before the message is back.
    noPick();
    const box = await endedEditor();

    // The message that came back occupies the draft, so the pick is the draft's.
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.placedHost,
    ).toEqual({ hostId: TASK_PIN_HOST, chosenBy: "person" });
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull();
  });

  it("Use a computer that died before the message was back: the host list, and no other pick", async () => {
    open(null);

    await chooseAnotherHost();
    noPick();
    const authority = mountTestSelectionAuthority({
      accountId: "user-1",
      hosts: [
        {
          hostId: TASK_PIN_HOST,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
    });
    authority.goCold(TASK_PIN_HOST);
    await endedEditor();

    expect(
      useSurfaceHostSelectionStore.getState().selections[PIN_KEY],
    ).toBeUndefined();
    await closeHostList();
  });

  it("Change shape or region: the sandbox it asked for staged, with its shape sheet open", async () => {
    open(null);
    await refuse({ kind: "shape" });

    fireEvent.click(await screen.findByTestId("sandbox-refusal-change-shape"));
    await endedEditor();

    expect(readStagedSandbox(TASK_KEY)?.target).toEqual(NEW_TARGET);
    expect(await screen.findByTestId("sandbox-shape-sheet")).toBeTruthy();
  });

  /** The New bot box's model picker, which this file's toolbar mock leaves out. */
  function modelPicker() {
    const openForHarness = vi.fn<(harnessId: string) => void>();
    onTestFinished(
      registerActiveModelPicker({
        toggle: () => undefined,
        openForHarness,
        getSurfaceKey: () => TASK_KEY,
        getSelectionSummary: () => null,
      }),
    );
    return openForHarness;
  }

  async function chooseModel(): Promise<void> {
    await refuse({ kind: "no-provider" });
    fireEvent.click(await screen.findByTestId("sandbox-refusal-choose-model"));
  }

  it("Choose a model: the model picker opens once, not again after another tab", async () => {
    answerHost(SANDBOX_HOST, { harnesses: [], providers: [] });
    const opened = modelPicker();
    const { client, tile } = open(null);

    await chooseModel();
    await endedEditor();
    expect(opened.mock.calls).toEqual([["traycer"]]);

    tile.rerender(tileTree(client, NODE, false));
    tile.rerender(tileTree(client, NODE, true));
    await editor();

    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("Choose a model in another tab: the dialog there opens the models, and the tile's box does not", async () => {
    answerHost(SANDBOX_HOST, { harnesses: [], providers: [] });
    const opened = modelPicker();
    const showTile = openInOtherTab(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
      </EpicSurfaceActiveContext>,
    );

    await chooseModel();
    await screen.findByRole("dialog");
    await editor();
    expect(opened.mock.calls).toEqual([["traycer"]]);
    act(() => useNewConversationModalOpenStore.getState().close());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    showTile();
    await endedEditor();

    expect(opened).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "closed before its list was opened",
      () => useNewConversationModalOpenStore.getState().close(),
    ],
    [
      "taken by another task",
      () =>
        useNewConversationModalOpenStore.getState().open({
          epicId: "epic-2",
          tabId: "tab-2",
          placement: null,
          parentId: null,
          hostId: null,
        }),
    ],
  ])(
    "Use another host in another tab, the dialog there %s: the next box opens with the list closed",
    async (_name, leave) => {
      noPick();
      const showTile = openInOtherTab(null);
      await refuse({ kind: "shape" });
      fireEvent.click(
        await screen.findByTestId("sandbox-refusal-choose-another-host"),
      );
      await waitFor(() =>
        expect(
          useNewConversationModalOpenStore.getState().request,
        ).toMatchObject({ tabId: "tab-2" }),
      );

      act(leave);
      showTile();
      await endedEditor();

      expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull();
    },
  );

  it("Use another host, then another tab: the list is closed on the way back", async () => {
    noPick();
    const { client, tile } = open(null);
    await refuse({ kind: "shape" });
    fireEvent.click(
      await screen.findByTestId("sandbox-refusal-choose-another-host"),
    );
    await endedEditor();
    await screen.findByTestId("settings-host-switcher-list");

    tile.rerender(tileTree(client, NODE, false));
    tile.rerender(tileTree(client, NODE, true));
    await editor();

    expect(screen.queryByTestId("settings-host-switcher-list")).toBeNull();
  });
});

describe("a split with the ended view beside the focused tab", () => {
  it("draws no box while the New bot dialog is open there, and draws it again after", async () => {
    addTab();
    const client = newClient();
    render(driverTree(client, null));
    const beside = (node: ReactNode) => (
      <PaneSurfaceActivityContext.Provider
        value={{ visible: true, focused: false }}
      >
        {node}
      </PaneSurfaceActivityContext.Provider>
    );
    render(beside(tileTree(client, NODE, true)));
    await cancelMessage();
    await endedEditor();

    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    act(() => useNewConversationModalOpenStore.getState().close());

    expect(editorOf(await editor()).getText()).toContain(TYPED);
  });
});

describe("a return that main refuses", () => {
  it("keeps the message held, says so, and leaves a later ending alone", async () => {
    const error = vi.spyOn(toast, "error");
    onTestFinished(() => error.mockRestore());
    // Another message in the box sends this one to Drafts, which main can't read.
    useNewConversationModalStore.getState().setContent("epic-1", {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "mine" }] },
      ],
    });
    const unreadable = vi
      .spyOn(retirement, "landingDraftAdmission")
      .mockReturnValue("unavailable");
    onTestFinished(() => unreadable.mockRestore());
    open(null);
    await refuse({ kind: "shape" });

    fireEvent.click(await screen.findByTestId("sandbox-refusal-change-shape"));

    expect(error).toHaveBeenCalledWith("Couldn't give this message back.");
    expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toBeDefined();
    expect(screen.getByTestId("sandbox-refusal-change-shape")).toBeDefined();
    expect(readOpeningSend(CHAT_ID)?.ended).toBeNull();

    // It goes back later with nobody at a button.
    unreadable.mockRestore();
    act(() =>
      useNewConversationModalStore.getState().clearDraft("epic-1", null),
    );
    act(() => {
      returnPendingSandboxSend(SEND_ID);
    });
    expect(editorOf(await endedEditor()).getText()).toContain(
      "fix the login bug",
    );
    expect(readStagedSandbox(TASK_KEY)).toBeNull();
  });
});

describe("a start its sandbox ended by itself", () => {
  it.each([
    [
      "suspended",
      "build-box is suspended. Your message wasn't sent. It's back in the composer.",
    ],
    ["destroyed", "Destroyed build-box · pending"],
  ] as const)(
    "the tile says the sandbox's own line: %s",
    async (state, words) => {
      onTestFinished(installImmediateExclusiveLocks());
      // A loaded task with no chat has a line for the strip, which the tile says.
      openTask(true, []);
      onTestFinished(() => __getOpenEpicRegistryForTests().disposeAll());
      seed({
        ...SEEDED,
        target: RESUME_TARGET,
        phase: "creating",
        created: true,
      });
      const rows = [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state,
        }),
      ];
      mocks.listReadAt = Date.now() + 60_000;
      mocks.sandboxes = rows;
      mocks.listSandboxes.mockResolvedValue(listAnswers(rows));
      answerHost(SANDBOX_HOST, CODEX_READY);
      open(<PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />);
      await endedEditor();

      const line = await screen.findByTestId("sandbox-stopped-line");
      expect(line.textContent).toBe(words);
    },
  );
});

describe("sending again from the ended view", () => {
  it("to a sandbox: a new chat on its way in the same pane, which Cancel brings back again", async () => {
    // The message stays on the sandbox it was to wake, so Send holds it again.
    useStagedSandboxStore.getState().stage(SURFACE, RESUME_TARGET);
    answerSandboxRows(
      [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "suspended",
        }),
      ],
      Date.now(),
    );
    mocks.wake.mockReturnValue(new Promise(() => undefined));
    answerHost(SANDBOX_HOST, CODEX_READY);
    open(null);
    await cancelMessage();
    const box = await endedEditor();

    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(readOpeningSend(CHAT_ID)).toBeNull());
    const [[nextChatId, next]] = Object.entries(
      useOpeningSendStore.getState().byChatId,
    );
    expect(nextChatId).not.toBe(CHAT_ID);
    const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-1"];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    expect(asPane(canvas.root).tabInstanceIds).toEqual([
      SPEC_A.instanceId,
      next.instanceId,
    ]);
    const node = canvas.tilesByInstanceId[next.instanceId];
    if (node?.type !== "chat-opening")
      throw new Error("expected an opening tile");
    cleanup();

    const client = newClient();
    render(driverTree(client, null));
    render(tileTree(client, node, true));
    await screen.findByTestId("sandbox-setup-line");
    act(() =>
      useStagedSandboxStore
        .getState()
        .report(`${PENDING_SEND_SURFACE_PREFIX}${next.sendId}`, {
          failure: { kind: "shape" },
        }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Cancel the message" }),
    );

    expect(editorOf(await endedEditor()).getText()).toContain(
      "fix the login bug",
    );
  });

  it("to a computer that is on: its chat in the same pane, and no record left", async () => {
    answerHost(TASK_PIN_HOST, CODEX_READY);
    answerHost(SANDBOX_HOST, CODEX_READY);
    open(null);
    await refuse({ kind: "shape" });
    fireEvent.click(
      await screen.findByTestId("sandbox-refusal-choose-another-host"),
    );
    const box = await endedEditor();

    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(createChatCalls()).toHaveLength(1));
    await waitFor(() =>
      expect(useOpeningSendStore.getState().byChatId).toEqual({}),
    );
    const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-1"];
    if (canvas === undefined) throw new Error("expected the task's canvas");
    const [, instanceId] = asPane(canvas.root).tabInstanceIds;
    expect(canvas.tilesByInstanceId[instanceId]).toMatchObject({
      type: "chat",
      id: createChatCalls()[0]?.input.chatId,
    });
  });
});

describe("Waiting for room", () => {
  const OPERATION_ID = "550e8400-e29b-41d4-a716-446655440000";

  async function queue(): Promise<{
    readonly client: QueryClient;
    readonly dropStrip: () => void;
  }> {
    mocks.capacityWaitSupported = true;
    onTestFinished(installImmediateExclusiveLocks());
    seed({
      ...SEEDED,
      target: RESUME_TARGET,
      phase: "creating",
      created: true,
      elapsedSeconds: 240,
    });
    const queued = {
      ...sandboxSummaryFixture({
        id: SANDBOX_ID,
        hostId: SANDBOX_HOST,
        state: "resuming",
      }),
      capacityWait: {
        operationId: OPERATION_ID,
        since: Date.now() - 240_000,
      },
      wakeOperationId: OPERATION_ID,
      capacityWaitSupported: true as const,
    } satisfies SandboxSummary;
    mocks.listReadAt = Date.now() + 60_000;
    mocks.sandboxes = [queued];
    mocks.listSandboxes.mockResolvedValue(listAnswers([queued]));
    const view = mountDroppableStrip();
    await waitFor(() =>
      expect(readStagedSandbox(SURFACE)?.wakeOperationId).toBe(OPERATION_ID),
    );
    return view;
  }

  it("has one Cancel in the tile, which takes the message back", async () => {
    const view = await queue();
    view.dropStrip();
    render(tileTree(view.client, NODE, true));
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Cancel the message" }),
    ).toBeNull();
    fireEvent.click(cancel);

    expect(editorOf(await endedEditor()).getText()).toContain(
      "fix the login bug",
    );
    expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
  });

  it("brings the message back when the tile is gone before the wait's Cancel answers", async () => {
    const held = deferred<{ kind: "ok" }>();
    mocks.cancelSandboxWake.mockReturnValue(held.promise);
    const view = await queue();
    view.dropStrip();
    const tile = render(tileTree(view.client, NODE, true));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1),
    );

    tile.unmount();
    await act(async () => {
      held.resolve({ kind: "ok" });
      await held.promise;
    });

    await waitFor(() => expect(draftText()).toContain("fix the login bug"));
    expect(draftText()).toContain(TYPED);
  });

  it("keeps Cancel and Cancel the message in the strip outside it", async () => {
    clearOpeningSends();
    await queue();

    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Cancel the message" }),
    ).toBeTruthy();
  });
});

describe("Stop pressed in the tile, which is gone before the sandbox has stopped", () => {
  it("still brings the message back with its sandbox staged", async () => {
    const answer = deferred<{ kind: "settled"; state: "stopped" }>();
    mocks.verbAnswer = answer.promise;
    seed({ ...SEEDED, elapsedSeconds: 120 });
    answerHost(SANDBOX_HOST, CODEX_DOWNLOADING);
    const { tile } = open(null);
    await screen.findByTestId("sandbox-setup-line");
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "settings", code: "SBX-0520" },
      });
    });
    fireEvent.click(await screen.findByTestId("sandbox-setup-stop"));
    await waitFor(() => expect(mocks.stopSandbox).toHaveBeenCalledWith("stop"));

    tile.unmount();
    answerSandboxRows(
      [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "stopped",
        }),
      ],
      Date.now() + 60_000,
    );
    await act(async () => {
      answer.resolve({ kind: "settled", state: "stopped" });
      await answer.promise;
    });

    await waitFor(() => expect(draftText()).toContain("fix the login bug"));
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.returnedSandbox?.target,
    ).toMatchObject({ sandboxId: SANDBOX_ID });
    expect(draftText()).toContain(TYPED);
  });
});

describe("the computer picked for an empty ended box", () => {
  async function startEmptyBoxWithPick(around: ReactNode) {
    noPick();
    const view = open(around);
    await cancelMessage();
    await endedEditor();
    // Clearing the returned message and settings leaves the box truly empty
    // (no text, settings or folders) so `pickNewBotHost` stores the pick on `PIN_KEY`.
    act(() =>
      useNewConversationModalStore.getState().clearDraft("epic-1", null),
    );
    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(
      await screen.findByTestId(
        `settings-host-switcher-option-${TASK_PIN_HOST}`,
      ),
    );
    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
    ).toBeUndefined();
    return view;
  }

  function closeTile(
    tile: RenderResult,
    paneId: string,
    instanceId: string,
  ): void {
    act(() =>
      useEpicCanvasStore.getState().closeCanvasTab("tab-1", paneId, instanceId),
    );
    tile.unmount();
  }

  function closeTaskTab(tile: RenderResult): void {
    act(() => useEpicCanvasStore.getState().closeTab("tab-1"));
    tile.unmount();
  }

  it("keeps the picked computer across switching to another tab and back when the box is empty", async () => {
    const { client, tile } = await startEmptyBoxWithPick(null);

    tile.rerender(tileTree(client, NODE, false));
    await waitFor(() =>
      expect(screen.queryByTestId("composer-editor")).toBeNull(),
    );
    tile.rerender(tileTree(client, NODE, true));
    await editor();

    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );
  });

  it("drops the picked computer when the empty ended tile is closed", async () => {
    const { tile } = await startEmptyBoxWithPick(null);

    closeTile(tile, "pane-1", INSTANCE_ID);

    expect(
      useSurfaceHostSelectionStore.getState().selections[PIN_KEY],
    ).toBeUndefined();
  });

  it("keeps the picked computer when the empty ended tile closes while the task's New bot dialog is open", async () => {
    addTab();
    const { tile } = await startEmptyBoxWithPick(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
      </EpicSurfaceActiveContext>,
    );

    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    await screen.findByRole("dialog");

    closeTile(tile, "pane-1", INSTANCE_ID);

    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );
  });

  it("keeps the draft's picked computer when the ended tile closes with a returned message", async () => {
    noPick();
    const { tile } = open(null);
    await cancelMessage();
    await endedEditor();

    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(
      await screen.findByTestId(
        `settings-host-switcher-option-${TASK_PIN_HOST}`,
      ),
    );
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.placedHost,
    ).toEqual({ hostId: TASK_PIN_HOST, chosenBy: "person" });

    closeTile(tile, "pane-1", INSTANCE_ID);

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.placedHost,
    ).toEqual({ hostId: TASK_PIN_HOST, chosenBy: "person" });
  });

  it("keeps the picked computer when the task's New bot dialog opens and closes while the empty ended tile is open", async () => {
    addTab();
    await startEmptyBoxWithPick(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
      </EpicSurfaceActiveContext>,
    );

    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    const dialog = await screen.findByTestId(
      "epic-sidebar-new-conversation-modal",
    );
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-new-conversation-modal"),
      ).toBeNull(),
    );
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();

    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );
  });

  it("keeps the picked computer while a second ended tile stays open, and drops it once the second closes too", async () => {
    const { client, tile } = await startEmptyBoxWithPick(null);
    const secondSendId = "send-2";
    const secondChatId = pendingSandboxSendChatId(secondSendId);
    const secondNode: ChatOpeningTileRef = {
      type: "chat-opening",
      id: secondChatId,
      instanceId: "opening-tile-2",
      name: "New chat",
      hostId: UNKNOWN_HOST_PLACEHOLDER,
    };
    act(() => {
      useEpicCanvasStore.getState().openTileInTab("tab-1", secondNode);
      recordOpeningSend({
        sendId: secondSendId,
        epicId: "epic-1",
        instanceId: secondNode.instanceId,
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
        createdAt: 2_000,
        typed: null,
        selection: null,
      });
      showOpeningNewBot(secondChatId, {
        epicId: "epic-1",
        tabId: "tab-1",
        placement: null,
        parentId: null,
        hostId: null,
      });
    });
    const secondTile = render(tileTree(client, secondNode, true));

    closeTile(tile, "pane-1", INSTANCE_ID);
    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );

    closeTile(secondTile, "pane-1", secondNode.instanceId);
    expect(
      useSurfaceHostSelectionStore.getState().selections[PIN_KEY],
    ).toBeUndefined();
  });

  it("drops the picked computer when its task tab is closed, and keeps the opening record for when the tab reopens", async () => {
    const { client, tile } = await startEmptyBoxWithPick(null);

    closeTaskTab(tile);

    expect(
      useSurfaceHostSelectionStore.getState().selections[PIN_KEY],
    ).toBeUndefined();
    expect(readOpeningSend(CHAT_ID)).not.toBeNull();
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain("tab-1");

    let reopenedTabId = "";
    act(() => {
      reopenedTabId = useEpicCanvasStore
        .getState()
        .resolveTargetTabForEpic("epic-1", undefined);
    });
    expect(reopenedTabId).toBe("tab-1");
    expect(useEpicCanvasStore.getState().openTabOrder).toContain("tab-1");
    const canvas = useEpicCanvasStore.getState().canvasByTabId[reopenedTabId];
    const reopenedNode = canvas?.tilesByInstanceId[INSTANCE_ID];
    if (reopenedNode?.type !== "chat-opening")
      throw new Error("expected the opening tile in the reopened tab");

    render(tileTree(client, reopenedNode, true));
    await endedEditor();
  });

  it("drops a computer picked in the task's empty New bot dialog when the ended tile sits in a closed task tab", async () => {
    noPick();
    addTab();
    const { tile } = open(
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
      </EpicSurfaceActiveContext>,
    );
    await cancelMessage();
    await endedEditor();
    act(() =>
      useNewConversationModalStore.getState().clearDraft("epic-1", null),
    );

    closeTaskTab(tile);

    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    const dialog = await screen.findByTestId(
      "epic-sidebar-new-conversation-modal",
    );
    fireEvent.click(
      await within(dialog).findByTestId("settings-host-switcher"),
    );
    fireEvent.click(
      await screen.findByTestId(
        `settings-host-switcher-option-${TASK_PIN_HOST}`,
      ),
    );
    expect(useSurfaceHostSelectionStore.getState().selections[PIN_KEY]).toBe(
      TASK_PIN_HOST,
    );

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByTestId("epic-sidebar-new-conversation-modal"),
      ).toBeNull(),
    );

    expect(
      useSurfaceHostSelectionStore.getState().selections[PIN_KEY],
    ).toBeUndefined();
  });

  it("keeps the draft's picked computer and text when its task tab closes with text in the box", async () => {
    noPick();
    const { tile } = open(null);
    await cancelMessage();
    await endedEditor();
    const textBefore = draftText();
    expect(textBefore).toContain("fix the login bug");

    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    fireEvent.click(
      await screen.findByTestId(
        `settings-host-switcher-option-${TASK_PIN_HOST}`,
      ),
    );
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.placedHost,
    ).toEqual({ hostId: TASK_PIN_HOST, chosenBy: "person" });

    closeTaskTab(tile);

    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.placedHost,
    ).toEqual({ hostId: TASK_PIN_HOST, chosenBy: "person" });
    expect(draftText()).toBe(textBefore);
  });
});
