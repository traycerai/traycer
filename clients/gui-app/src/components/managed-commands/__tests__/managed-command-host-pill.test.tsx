import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { ChatManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type { ToolCallManagedCommand } from "@traycer/protocol/persistence/epic/content-blocks";
import type { FakeSandboxAuth } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";

/**
 * Which host a shell's surfaces name, read through a real host directory and
 * the sandbox list's own cache entry. Only the binding that carries the two is
 * supplied by the test.
 */
const mocks = vi.hoisted<{
  binding: {
    readonly auth: FakeSandboxAuth;
    readonly directory: HostDirectoryService;
  } | null;
}>(() => ({ binding: null }));

const stopAll = vi.hoisted(() => vi.fn());

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => mocks.binding,
}));

// The lifecycle RPCs behind a row's hover actions: nothing here presses one.
vi.mock(
  "@/hooks/managed-command/use-managed-command-lifecycle-mutations",
  () => {
    const idle = () => ({ mutate: vi.fn(), isPending: false });
    return {
      useManagedCommandStart: idle,
      useManagedCommandStop: idle,
      useManagedCommandStopAll: () => ({ mutate: stopAll, isPending: false }),
      useManagedCommandDelete: idle,
      useManagedCommandConfigure: idle,
      useManagedCommandDeliverHeld: idle,
      useManagedCommandStopAllIsPending: () => false,
      useManagedCommandDeliverHeldIsPending: () => false,
      useManagedCommandConfigureIsPending: () => false,
    };
  },
);

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  useStreamMethodSupport: () => "supported",
  useStreamMethodSchemaVersion: () => null,
}));

import { BackgroundItemsPanel } from "@/components/chat/chat-background-items-panel";
import {
  ChatHostContext,
  ChatTranscriptProvider,
} from "@/components/chat/chat-transcript-context";
import { ManagedCommandBadge } from "@/components/chat/queued-message-surface";
import { AutonomousResumeSegment } from "@/components/chat/segments/autonomous-resume-segment";
import { ToolSegment } from "@/components/chat/segments/tool-segment";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxHostEntryFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostDirectoryService as RealHostDirectoryService } from "@/lib/host/host-directory-service";
import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordEndedSandboxHost,
  useEndedSandboxHostsStore,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  disposeManagedCommandChatSessions,
  installManagedCommandChatSession,
} from "@/stores/managed-commands/test-support/managed-command-chat-session";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const CHAT_ID = "chat-1";
const COMMAND_ID = "cmd-1";
const CHAT_HOST = "host-chat";
const SHELL_HOST = "host-shell";
const VIEWER_HOST = "host-viewer";
const USER_ID = "u1";

let epicHandle: OpenedStoreForTest;
let queryClient: QueryClient;
let auth: FakeSandboxAuth;
let listed: readonly HostDirectoryEntry[];
let directory: HostDirectoryService | null;

function computer(hostId: string, name: string): HostDirectoryEntry {
  return listedComputerEntry(hostId, name, "connectable");
}

/** The viewer's window: what its directory lists, and its own computer. */
async function mountDirectory(
  entries: readonly HostDirectoryEntry[],
  viewerHostId: string,
): Promise<HostDirectoryService> {
  listed = entries;
  const service = new RealHostDirectoryService({
    runnerHost: new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "https://authn.traycer.invalid",
      localHost: {
        hostId: viewerHostId,
        websocketUrl: "ws://127.0.0.1:4917/rpc",
        version: "1.4.2",
        pid: 4242,
        systemHostName: "My Laptop",
        displayName: "My Laptop",
        availability: "available",
      },
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    }),
    remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: listed }),
    onRegistryPollTick: null,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: () => Promise.resolve(null),
  });
  await service.start();
  directory = service;
  mocks.binding = { auth, directory: service };
  return service;
}

function cacheSandboxList(rows: SandboxSummary[]): void {
  queryClient.setQueryData(sandboxQueryKeys.list(auth, USER_ID), {
    sandboxes: rows,
  });
}

/** `tabHostId` serves the tab; `chatHostId` is where the chat itself runs. */
function mountServed(
  node: ReactNode,
  tabHostId: string,
  chatHostId: string,
): void {
  render(
    <QueryClientProvider client={queryClient}>
      <ChatTranscriptProvider
        value={{
          chatId: CHAT_ID,
          hostId: tabHostId,
          payerHostId: tabHostId,
        }}
      >
        <EpicSessionContext.Provider value={epicHandle}>
          <TabHostContext.Provider value={tabHostId}>
            <ChatHostContext value={chatHostId}>
              <TooltipProvider>{node}</TooltipProvider>
            </ChatHostContext>
          </TabHostContext.Provider>
        </EpicSessionContext.Provider>
      </ChatTranscriptProvider>
    </QueryClientProvider>,
  );
}

/** The ordinary case: the chat runs on the host that serves its tab. */
function mount(node: ReactNode, chatHostId: string): void {
  mountServed(node, chatHostId, chatHostId);
}

function shell(hostId: string): ChatManagedCommand {
  return {
    id: COMMAND_ID,
    hostId,
    monitoring: true,
    description: "deploy watcher",
    command: "tail -f deploy.log",
    cwd: "/work/repo",
    cadence: { debounceMs: 500, maxWaitMs: 15_000, throttleMs: 5_000 },
    status: { state: "running", pid: 4410, startedAtMs: 10 },
    chatId: CHAT_ID,
    relaunchOnHostRestart: false,
    createdAtMs: 10,
    updatedAtMs: 10,
  };
}

function panel(): ReactNode {
  return (
    <BackgroundItemsPanel
      items={[]}
      epicId={EPIC_ID}
      chatId={CHAT_ID}
      viewTabId={TAB_ID}
      canAct
      readOnly={false}
      pendingStopTaskIds={new Set()}
      stopAllPending={false}
      sessionStopPending={false}
      turnActive={false}
      scrollRegionMaxHeightClass="max-h-96"
      separated={false}
      onItemClick={() => undefined}
      onStopItem={() => null}
      onStopAll={() => null}
      onStopSession={() => null}
    />
  );
}

function mountPanel(shellHostId: string, held: boolean): void {
  const session = installManagedCommandChatSession({
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    hostId: CHAT_HOST,
  });
  mount(panel(), CHAT_HOST);
  act(() => {
    session.setCommands([shell(shellHostId)]);
    if (held) {
      session.setHeldUpdates([
        { commandId: COMMAND_ID, description: "deploy watcher", heldAtMs: 10 },
      ]);
    }
  });
  fireEvent.click(screen.getByRole("button", { name: /Background/ }));
}

function runningRow(): HTMLElement {
  return screen.getByTestId(`managed-command-background-row-${COMMAND_ID}`);
}

function toolCard(managedCommand: ToolCallManagedCommand): ReactNode {
  return (
    <ToolSegment
      id="tool-1"
      toolName={
        managedCommand.event === "started"
          ? "mcp__traycer_a2a__traycer_run_shell"
          : "mcp__traycer_a2a__traycer_restart_shell"
      }
      inputSummary={null}
      inputDetail={null}
      error={null}
      agentMessageSend={null}
      managedCommand={managedCommand}
      agentMessageReceipt={null}
      agentMessageDelivery={null}
      isStreaming={false}
      endState={null}
      stopped={false}
      progress={null}
      backgroundOutput={null}
      backgroundTask={false}
      startedAt={10}
      durationMs={null}
      imageResults={[]}
      artifact={null}
      mcpApp={null}
      feedbackDraft={null}
      skillChange={null}
      variant="card"
      headerFindUnitId={null}
    />
  );
}

function badge(shellHostId: string): ReactNode {
  return (
    <ManagedCommandBadge
      commandId={COMMAND_ID}
      monitoring
      hostId={shellHostId}
    />
  );
}

function label(hostId: string): HTMLElement | null {
  return screen.queryByTestId(`managed-command-host-pill-${hostId}`);
}

function anyLabel(): HTMLElement | null {
  return screen.queryByTestId(/^managed-command-host-pill-/);
}

function openTooltip(trigger: HTMLElement): HTMLElement {
  fireEvent.focus(trigger);
  return screen.getByRole("tooltip");
}

/** The text of the tooltip `trigger` opens. */
function tooltipOf(trigger: HTMLElement): string {
  return openTooltip(trigger).textContent;
}

/** The cube that says the host named inside `element` is a sandbox. */
function cubeIn(element: HTMLElement): HTMLElement | null {
  return within(element).queryByRole("img", { name: "Sandbox" });
}

function pill(hostId: string): HTMLElement {
  return screen.getByTestId(`managed-command-host-pill-${hostId}`);
}

beforeEach(() => {
  auth = createFakeSandboxBinding().auth;
  queryClient = new QueryClient();
  directory = null;
  mocks.binding = null;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER_ID, username: "ada" },
  });
  epicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Epic 1" } },
    openTabOrder: [TAB_ID],
    activeTabId: TAB_ID,
  });
  stopAll.mockClear();
});

afterEach(() => {
  cleanup();
  directory?.dispose();
  queryClient.clear();
  epicHandle.dispose();
  disposeManagedCommandChatSessions();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useToolOpenStore.setState(useToolOpenStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEndedSandboxHostsStore.setState(
    useEndedSandboxHostsStore.getInitialState(),
    true,
  );
});

describe("which shells are labelled with their host", () => {
  it("names a shell's other host on the running row and in its tooltip", async () => {
    await mountDirectory([computer(SHELL_HOST, "Build Mac")], VIEWER_HOST);
    mountPanel(SHELL_HOST, false);

    expect(label(SHELL_HOST)?.textContent).toContain("Build Mac");
    expect(tooltipOf(runningRow())).toContain("On Build Mac");
  });

  it("leaves a shell on the chat's host unlabelled for a viewer on a third computer", async () => {
    await mountDirectory([computer(CHAT_HOST, "Chat Mac")], VIEWER_HOST);
    mountPanel(CHAT_HOST, false);

    expect(anyLabel()).toBeNull();
    expect(tooltipOf(runningRow())).not.toContain("On ");
  });

  it("labels a shell on the viewer's own computer when its chat is elsewhere", async () => {
    await mountDirectory([computer(CHAT_HOST, "Chat Mac")], SHELL_HOST);
    mountPanel(SHELL_HOST, false);

    expect(label(SHELL_HOST)?.textContent).toContain("My Laptop");
    expect(cubeIn(pill(SHELL_HOST))).toBeNull();
  });

  it.each([
    { side: "shell", shellHostId: UNKNOWN_HOST_PLACEHOLDER, chat: CHAT_HOST },
    { side: "shell", shellHostId: "", chat: CHAT_HOST },
    { side: "shell", shellHostId: POOL_HOST_ID, chat: CHAT_HOST },
    { side: "chat", shellHostId: SHELL_HOST, chat: UNKNOWN_HOST_PLACEHOLDER },
  ])(
    "claims no other host while the $side host is unknown ($shellHostId in a chat on $chat)",
    async ({ shellHostId, chat }) => {
      await mountDirectory([computer(SHELL_HOST, "Build Mac")], VIEWER_HOST);
      mount(badge(shellHostId), chat);

      expect(anyLabel()).toBeNull();
      expect(
        tooltipOf(screen.getByTestId("queued-managed-command-badge")),
      ).not.toContain("On ");
    },
  );
});

describe("what the label calls the host", () => {
  it("names a sandbox from the directory ahead of the sandbox list", async () => {
    await mountDirectory(
      [sandboxHostEntryFixture(SHELL_HOST, "awake", false)],
      VIEWER_HOST,
    );
    cacheSandboxList([
      sandboxSummaryFixture({ hostId: SHELL_HOST, displayName: "stale-name" }),
    ]);
    mountPanel(SHELL_HOST, false);

    expect(label(SHELL_HOST)?.textContent).toContain("build-box");
    expect(label(SHELL_HOST)?.textContent).not.toContain("stale-name");
  });

  it.each([
    { directoryState: "does not list it", entries: [] },
    {
      directoryState: "labels it with its id",
      entries: [computer(SHELL_HOST, SHELL_HOST)],
    },
  ])(
    "names a sandbox from the cached list, without fetching it, when the directory $directoryState",
    async ({ entries }) => {
      await mountDirectory(entries, VIEWER_HOST);
      cacheSandboxList([
        sandboxSummaryFixture({ hostId: SHELL_HOST, displayName: "new-box" }),
      ]);
      mountPanel(SHELL_HOST, false);

      expect(label(SHELL_HOST)?.textContent).toContain("new-box");
      expect(cubeIn(pill(SHELL_HOST))).not.toBeNull();
      expect(auth.listSandboxes).not.toHaveBeenCalled();
    },
  );

  it("keeps the name of a computer that is offline", async () => {
    await mountDirectory(
      [listedComputerEntry(SHELL_HOST, "Build Mac", "offline")],
      VIEWER_HOST,
    );
    mountPanel(SHELL_HOST, false);

    expect(label(SHELL_HOST)?.textContent).toContain("Build Mac");
  });

  it("calls a host nothing names Another computer, without its id or an On line", async () => {
    await mountDirectory([], VIEWER_HOST);
    mountPanel(SHELL_HOST, false);

    expect(label(SHELL_HOST)?.textContent).toContain("Another computer");
    expect(runningRow().textContent).not.toContain(SHELL_HOST);
    const tooltip = tooltipOf(runningRow());
    expect(tooltip).not.toContain("On ");
    expect(tooltip).not.toContain(SHELL_HOST);
    expect(auth.listSandboxes).not.toHaveBeenCalled();
  });

  it("follows a rename while the label is mounted", async () => {
    const service = await mountDirectory(
      [computer(SHELL_HOST, "Build Mac")],
      VIEWER_HOST,
    );
    mountPanel(SHELL_HOST, false);

    listed = [computer(SHELL_HOST, "Release Mac")];
    await act(async () => {
      await service.refresh();
    });

    expect(label(SHELL_HOST)?.textContent).toContain("Release Mac");
  });

  it.each([
    {
      ending: "exited",
      stamp: {
        lastStatus: {
          state: "exited",
          exitCode: 1,
          signal: null,
          exitedAtMs: 90,
        },
      },
    },
    { ending: "deleted", stamp: { deleted: true } },
  ] as const)(
    "keeps the label on the start card of a shell that has $ending",
    async ({ stamp }) => {
      await mountDirectory([computer(SHELL_HOST, "Build Mac")], VIEWER_HOST);
      mount(
        toolCard({
          event: "started",
          commandId: COMMAND_ID,
          description: "deploy watcher",
          monitoring: true,
          cwd: "/work/repo",
          hostId: SHELL_HOST,
          ...stamp,
        }),
        CHAT_HOST,
      );

      const pill = screen.getByTestId(
        `managed-command-host-pill-${SHELL_HOST}`,
      );
      expect(pill.textContent).toContain("Build Mac");
      expect(tooltipOf(pill)).toBe("On Build Mac");
    },
  );
});

interface Surface {
  readonly surface: string;
  readonly show: (shellHostId: string) => void;
  /** What a viewer hovers to read the host in full. */
  readonly tooltipTrigger: (shellHostId: string) => HTMLElement;
}

/** `shellHostId` null is a card stamped before hosts were recorded. */
function startCard(shellHostId: string | null): ReactNode {
  return toolCard({
    event: "started",
    commandId: COMMAND_ID,
    description: "deploy watcher",
    monitoring: true,
    cwd: "/work/repo",
    ...(shellHostId === null ? {} : { hostId: shellHostId }),
  });
}

function restartCard(shellHostId: string | null): ReactNode {
  return toolCard({
    event: "restarted",
    commandId: COMMAND_ID,
    description: "deploy watcher",
    monitoring: true,
    effectiveCommand: "tail -f deploy.log",
    effectiveCwd: "/work/repo",
    commandChanged: false,
    cwdChanged: false,
    outcome: { state: "running", pid: 4410, startedAtMs: 10 },
    ...(shellHostId === null ? {} : { hostId: shellHostId }),
  });
}

function resumeCard(shellHostId: string | null): ReactNode {
  return (
    <AutonomousResumeSegment
      variant="card"
      ending={null}
      folded={[]}
      triggers={[
        {
          kind: "monitor",
          blockId: "block-1",
          title: "deploy watcher",
          status: "completed",
          summary: "",
          live: false,
          outputFile: null,
          mcp: null,
          managedCommand: {
            commandId: COMMAND_ID,
            monitoring: true,
            hostId: shellHostId,
          },
          conversationMessage: null,
        },
      ]}
    />
  );
}

const SURFACES: readonly Surface[] = [
  {
    surface: "held row",
    show: (shellHostId) => mountPanel(shellHostId, true),
    tooltipTrigger: () =>
      screen.getByTestId(`held-managed-command-row-${COMMAND_ID}`),
  },
  {
    surface: "restart card",
    show: (shellHostId) => mount(restartCard(shellHostId), CHAT_HOST),
    tooltipTrigger: pill,
  },
  {
    surface: "resume card",
    show: (shellHostId) => mount(resumeCard(shellHostId), CHAT_HOST),
    tooltipTrigger: pill,
  },
  {
    surface: "queued output badge",
    show: (shellHostId) => mount(badge(shellHostId), CHAT_HOST),
    tooltipTrigger: () => screen.getByTestId("queued-managed-command-badge"),
  },
];

describe.each(SURFACES)("the $surface", ({ show, tooltipTrigger }) => {
  function mountWith(shellHost: HostDirectoryEntry) {
    return mountDirectory(
      [computer(CHAT_HOST, "Chat Mac"), shellHost],
      VIEWER_HOST,
    );
  }

  it.each([
    {
      kind: "computer",
      shellHost: computer(SHELL_HOST, "Build Mac"),
      name: "Build Mac",
      cube: false,
    },
    {
      kind: "sandbox",
      shellHost: sandboxHostEntryFixture(SHELL_HOST, "awake", false),
      name: "build-box",
      cube: true,
    },
  ])(
    "names another $kind, in the label and its tooltip",
    async ({ shellHost, name, cube }) => {
      await mountWith(shellHost);
      show(SHELL_HOST);

      expect(label(SHELL_HOST)?.textContent).toContain(name);
      expect(cubeIn(pill(SHELL_HOST)) !== null).toBe(cube);
      const tooltip = openTooltip(tooltipTrigger(SHELL_HOST));
      expect(tooltip.textContent).toContain(`On ${name}`);
      expect(cubeIn(tooltip) !== null).toBe(cube);
    },
  );

  it("carries no label for a shell on the chat's own host", async () => {
    await mountWith(computer(SHELL_HOST, "Build Mac"));
    show(CHAT_HOST);

    expect(anyLabel()).toBeNull();
  });
});

/** The host the opened output window is pinned to. */
function openedOutputHost(): string | null {
  const tiles =
    useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.tilesByInstanceId ??
    {};
  const [ref] = Object.values(tiles);
  return ref?.type === "managed-command-output" ? ref.hostId : null;
}

/**
 * A published copy: the chat runs on `CHAT_HOST` and its tab is served by
 * `SHELL_HOST`.
 */
describe.each([
  { card: "start card", show: startCard },
  { card: "restart card", show: restartCard },
  { card: "resume card", show: resumeCard },
])("the $card of a chat served from another host", ({ show }) => {
  beforeEach(async () => {
    await mountDirectory(
      [computer(CHAT_HOST, "Chat Mac"), computer(SHELL_HOST, "Build Mac")],
      VIEWER_HOST,
    );
  });

  it("leaves a shell on the chat's own host unlabelled", () => {
    mountServed(show(CHAT_HOST), SHELL_HOST, CHAT_HOST);

    expect(anyLabel()).toBeNull();
  });

  it("labels a shell on the serving host", () => {
    mountServed(show(SHELL_HOST), SHELL_HOST, CHAT_HOST);

    expect(label(SHELL_HOST)?.textContent).toContain("Build Mac");
  });

  it.each([
    { owner: "empty", chatHostId: "" },
    { owner: "the pool", chatHostId: POOL_HOST_ID },
  ])("claims no other host when the owner is $owner", ({ chatHostId }) => {
    mountServed(show(SHELL_HOST), SHELL_HOST, chatHostId);

    expect(anyLabel()).toBeNull();
  });
});

describe.each([
  { card: "start card", element: () => startCard(null) },
  { card: "restart card", element: () => restartCard(null) },
])("the $card of a live shell that names no host", ({ element }) => {
  it("reads it as on the chat's own host, and opens the output there", async () => {
    await mountDirectory([computer(SHELL_HOST, "Build Mac")], VIEWER_HOST);
    const session = installManagedCommandChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: SHELL_HOST,
    });
    mount(element(), SHELL_HOST);
    act(() => {
      session.setConnectionStatus("open");
      session.setCommands([{ ...shell(SHELL_HOST), hostId: undefined }]);
    });

    expect(anyLabel()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open in tab" }));
    expect(openedOutputHost()).toBe(SHELL_HOST);
  });
});

describe.each([
  {
    door: "start card",
    says: "Open in tab",
    element: (shellHostId: string) => startCard(shellHostId),
  },
  {
    door: "start card of a deleted shell",
    says: "This shell was deleted",
    element: (shellHostId: string) =>
      toolCard({
        event: "started",
        commandId: COMMAND_ID,
        description: "deploy watcher",
        monitoring: true,
        cwd: "/work/repo",
        hostId: shellHostId,
        deleted: true,
      }),
  },
  {
    door: "restart card",
    says: "Open in tab",
    element: (shellHostId: string) => restartCard(shellHostId),
  },
  {
    door: "resume card",
    says: "Open in tab",
    element: (shellHostId: string) => resumeCard(shellHostId),
  },
])("the door on the $door, focused", ({ says, element }) => {
  async function doorTooltip(shellHostId: string): Promise<string> {
    await mountDirectory(
      [computer(CHAT_HOST, "Chat Mac"), computer(SHELL_HOST, "Build Mac")],
      VIEWER_HOST,
    );
    mount(element(shellHostId), CHAT_HOST);
    return tooltipOf(screen.getByRole("button", { name: /^Open in tab/ }));
  }

  it("names another host under what it says", async () => {
    expect(await doorTooltip(SHELL_HOST)).toBe(`${says}On Build Mac`);
  });

  it("names no host for a shell on the chat's own", async () => {
    expect(await doorTooltip(CHAT_HOST)).toBe(says);
  });
});

function resumeDoor(): HTMLElement | null {
  return screen.queryByTestId("resume-managed-command-door-block-1");
}

/** A session on `hostId` under the chat's id, holding `commands`. */
function sameIdChatOn(
  hostId: string,
  commands: readonly ChatManagedCommand[],
): void {
  const session = installManagedCommandChatSession({
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    hostId,
  });
  act(() => {
    session.setConnectionStatus("open");
    session.setCommands(commands);
  });
}

/** A digest naming no host means the chat's own, not the copy's serving one. */
describe("the resume card of a chat served from another host", () => {
  beforeEach(async () => {
    await mountDirectory([computer(CHAT_HOST, "Chat Mac")], VIEWER_HOST);
  });

  it.each([
    { serving: "holds that command", commands: [shell(SHELL_HOST)] },
    { serving: "has no command", commands: [] },
  ])(
    "opens a hostless digest on the chat's host when the serving host's same-id chat $serving",
    ({ commands }) => {
      sameIdChatOn(SHELL_HOST, commands);
      mountServed(resumeCard(null), SHELL_HOST, CHAT_HOST);

      fireEvent.click(screen.getByRole("button", { name: "Open in tab" }));

      expect(openedOutputHost()).toBe(CHAT_HOST);
    },
  );

  it.each([
    { owner: "empty", chatHostId: "" },
    { owner: "the pool", chatHostId: POOL_HOST_ID },
  ])(
    "has no door for a hostless digest when the owner is $owner",
    ({ chatHostId }) => {
      mountServed(resumeCard(null), SHELL_HOST, chatHostId);

      expect(screen.getByText("deploy watcher")).not.toBeNull();
      expect(resumeDoor()).toBeNull();
    },
  );

  it.each([
    { owner: "empty", chatHostId: "" },
    { owner: "the pool", chatHostId: POOL_HOST_ID },
  ])(
    "still opens a digest's named host when the owner is $owner",
    ({ chatHostId }) => {
      mountServed(resumeCard("host-far"), SHELL_HOST, chatHostId);

      fireEvent.click(screen.getByRole("button", { name: "Open in tab" }));

      expect(openedOutputHost()).toBe("host-far");
    },
  );
});

describe("the resume card of an ordinary chat, for a digest naming no host", () => {
  beforeEach(async () => {
    await mountDirectory([computer(CHAT_HOST, "Chat Mac")], VIEWER_HOST);
  });

  it("opens on the chat's host", () => {
    sameIdChatOn(CHAT_HOST, [shell(CHAT_HOST)]);
    mount(resumeCard(null), CHAT_HOST);

    fireEvent.click(screen.getByRole("button", { name: "Open in tab" }));

    expect(openedOutputHost()).toBe(CHAT_HOST);
  });

  it("shows the deleted door once the chat's host lacks the shell", () => {
    sameIdChatOn(CHAT_HOST, []);
    mount(resumeCard(null), CHAT_HOST);

    expect(resumeDoor()?.getAttribute("aria-disabled")).toBe("true");
  });
});

describe("a held shell that has ended", () => {
  it("keeps its host on the row and its door, and stays out of Stop all", async () => {
    await mountDirectory([computer(SHELL_HOST, "Build Mac")], VIEWER_HOST);
    const session = installManagedCommandChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      hostId: CHAT_HOST,
    });
    mount(panel(), CHAT_HOST);
    act(() => {
      session.setCommands([
        {
          ...shell(SHELL_HOST),
          status: {
            state: "exited",
            exitCode: 1,
            signal: null,
            exitedAtMs: 90,
          },
        },
        { ...shell(CHAT_HOST), id: "cmd-running" },
      ]);
      session.setHeldUpdates([
        { commandId: COMMAND_ID, description: "deploy watcher", heldAtMs: 10 },
      ]);
    });

    expect(screen.getByTestId("background-header-summary").textContent).toBe(
      "1 running · 1 held",
    );
    fireEvent.click(screen.getByRole("button", { name: /Background/ }));
    expect(label(SHELL_HOST)?.textContent).toContain("Build Mac");
    expect(
      screen.queryByTestId(`managed-command-stop-${COMMAND_ID}`),
    ).toBeNull();

    fireEvent.click(screen.getByTestId("background-stop-all"));
    expect(stopAll).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      chatHostId: CHAT_HOST,
      targets: [{ hostId: CHAT_HOST, commandId: "cmd-running" }],
    });

    fireEvent.click(
      screen.getByTestId(`held-managed-command-row-${COMMAND_ID}`),
    );
    expect(openedOutputHost()).toBe(SHELL_HOST);
  });
});

describe("a destroyed sandbox", () => {
  function destroyed(name: string): void {
    recordEndedSandboxHost(SHELL_HOST, {
      name,
      at: 1_791_000_020_000,
      actor: { userId: USER_ID, displayName: "Ada" },
    });
  }

  it("keeps its name on a mounted label once the directory and list drop it", async () => {
    const service = await mountDirectory(
      [sandboxHostEntryFixture(SHELL_HOST, "awake", false)],
      VIEWER_HOST,
    );
    cacheSandboxList([sandboxSummaryFixture({ hostId: SHELL_HOST })]);
    mountPanel(SHELL_HOST, false);

    listed = [];
    await act(async () => {
      destroyed("build-box");
      cacheSandboxList([]);
      await service.refresh();
    });

    expect(service.findById(SHELL_HOST)).toBeNull();
    expect(label(SHELL_HOST)?.textContent).toContain("build-box");
    expect(cubeIn(pill(SHELL_HOST))).not.toBeNull();
  });

  it.each([
    { recorded: "blank", name: "  " },
    { recorded: "its own id", name: SHELL_HOST },
  ])(
    "is Another computer when the name it was destroyed under is $recorded",
    async ({ name }) => {
      await mountDirectory([], VIEWER_HOST);
      destroyed(name);
      mountPanel(SHELL_HOST, false);

      expect(label(SHELL_HOST)?.textContent).toContain("Another computer");
      expect(label(SHELL_HOST)?.textContent).not.toContain(SHELL_HOST);
      expect(cubeIn(pill(SHELL_HOST))).toBeNull();
    },
  );
});
