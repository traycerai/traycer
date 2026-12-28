import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import { mentionAttachmentFromAttrs } from "@traycer/protocol/common/composer-mention-attrs";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import { ChatMarkdownLinkProvider } from "@/components/chat/chat-markdown-link-provider";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer/composer-content-renderer";
import { ComposerMentionDecorator } from "@/components/chat/composer/nodes/composer-mention-decorator";
import {
  artifactProjection,
  lookupAnswer,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import {
  chatProjection,
  coolAllEpics,
  titleWarmEpic,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import {
  BROWSER_TILE_DND_TYPE,
  CHAT_ARTIFACT_DND_TYPE,
  TERMINAL_TILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { queryKeys } from "@/lib/query-keys";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { stubHostQueryResult } from "@/lib/host/test-support/stub-host-query-result";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  acquireBrowserSessionsCoordinator,
  type BrowserSessionsCoordinatorRuntime,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import {
  coordinatorKey,
  epicScope,
  owner,
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import {
  replacePlainTerminalState,
  settlePlainTerminalSnapshot,
  type PlainTerminalCollection,
} from "@/lib/terminals/plain-terminal-authority";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { EpicRouteFocus } from "@/lib/tab-navigation/intents";
import { TraycerEpicReference } from "@/markdown/components/traycer-epic-reference";
import { MarkdownLinkContext } from "@/markdown/links/markdown-link-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  recordTaskLoss,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";

type PlainTerminalCoverage = "complete-fleet" | "partial-serving-host";

/**
 * What the terminals panel's two sources hold. The durable stream is a
 * long-lived subscription; this stands for what it has delivered, and the
 * list read below it is a real host request.
 */
const authority = vi.hoisted(
  (): {
    capability: "unknown" | "legacy" | "capable";
    collection: PlainTerminalCollection | undefined;
  } => ({ capability: "capable", collection: undefined }),
);
const harness = vi.hoisted(
  (): {
    windowClient: HostClient<HostRpcRegistry> | null;
    terminalReachable: boolean;
  } => ({
    windowClient: null,
    terminalReachable: true,
  }),
);
const spies = vi.hoisted(() => ({
  navigate: vi.fn(),
  activateTabIntent: vi.fn(),
  openEpicFromList: vi.fn(),
  openEpicInBackground: vi.fn(),
  openTaskChat: vi.fn(),
  openTaskArtifact: vi.fn(),
  openFileLink: vi.fn(),
  openLink: vi.fn(),
  openTile: vi.fn(),
  toast: vi.fn(),
  toastError: vi.fn(),
  dragged: vi.fn<(source: EpicCanvasDragSourceData | null) => void>(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => spies.navigate,
  useRouter: () => ({ state: { location: { pathname: "/somewhere" } } }),
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: spies.activateTabIntent,
}));
vi.mock("@/lib/commands/actions/open-epic-from-list", () => ({
  openEpicFromList: spies.openEpicFromList,
}));
vi.mock("@/lib/commands/actions/open-epic-in-background", () => ({
  openEpicInBackground: spies.openEpicInBackground,
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskChat: spies.openTaskChat,
    openTaskArtifact: spies.openTaskArtifact,
  }),
);
vi.mock("@/lib/links/open-link", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/links/open-link")>()),
  useOpenLink: () => spies.openLink,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: spies.openTile }),
}));
// The window's own client and its directory: the rest of `@/lib/host` is real.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => harness.windowClient,
  useHostDirectory: () => ({ findById: () => null }),
}));
vi.mock("@/hooks/terminal/use-plain-terminal-authority", () => ({
  useHostPlainTerminalAuthority: (args: { readonly hostId: string }) => ({
    hostId: args.hostId,
    scope: { kind: "epic", epicId: "open-task" },
    capability:
      authority.capability === "capable"
        ? { status: "capable", schemaVersion: { major: 2, minor: 1 } }
        : { status: authority.capability },
    canMutate: true,
    query: stubHostQueryResult(undefined),
    collection: authority.collection,
    coverage: authority.collection?.coverage ?? null,
  }),
}));
// The panel's close and rename actions, which a chip never calls.
vi.mock("@/hooks/terminal/use-plain-terminal-mutations", () => ({
  useHostPlainTerminalMutations: () => ({
    close: { mutateAsync: vi.fn(), isPending: false },
    rename: { mutate: vi.fn(), isPending: false },
  }),
}));
vi.mock("@/hooks/terminal/use-terminal-kill-for-mutation", () => ({
  useTerminalKillFor: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmTerminals: () => [],
}));
vi.mock("@/lib/terminals/resolve-plain-terminal-owner-client", () => ({
  useResolvePlainTerminalOwnerHostClient: () => () =>
    harness.terminalReachable ? { request: vi.fn() } : null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => harness.windowClient,
}));
vi.mock("sonner", async (importOriginal) => {
  const original = await importOriginal<typeof import("sonner")>();
  return {
    ...original,
    toast: Object.assign(spies.toast, { error: spies.toastError }),
  };
});

const OPEN_TASK = "open-task";
const OTHER_TASK = "other-task";
const OTHER_TITLE = "The other task";
const VIEW_TAB = "view-tab";
const TRACY_TASK = assistantTaskIdFor("user-1");
const HOST_A = "host-a";
const HOST_B = "host-b";
const COMPUTER_A = remoteEntry(HOST_A, null);
const COMPUTER_B = remoteEntry(HOST_B, null);

const EMPTY_TERMINAL_LIST = { sessions: [], homeCwd: null };

let queryClient: QueryClient;
let messenger: MockHostMessenger<HostRpcRegistry>;
let sessionClient: HostClient<HostRpcRegistry>;
/** Whether the open task's `terminal.list` has been answered yet. */
let terminalListAnswers: boolean;
/** The answer a `terminal.list` read waits for while it has none. */
let terminalList: PromiseWithResolvers<typeof EMPTY_TERMINAL_LIST>;
let fileRead: PromiseWithResolvers<void>;
const releasers: Array<() => void> = [];

beforeEach(() => {
  terminalListAnswers = true;
  terminalList = Promise.withResolvers<typeof EMPTY_TERMINAL_LIST>();
  fileRead = Promise.withResolvers<void>();
  harness.terminalReachable = true;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req",
    handlers: {
      "epic.getTaskContexts": (params) =>
        lookupAnswer(
          { [OTHER_TASK]: OTHER_TITLE, [TRACY_TASK]: "Tracy" },
          params,
        ),
      "terminal.list": () =>
        terminalListAnswers ? EMPTY_TERMINAL_LIST : terminalList.promise,
      "workspace.readFile": async ({ workspacePath, filePath }) => {
        await fileRead.promise;
        return {
          workspacePath,
          filePath,
          content: "x",
          truncated: false,
          error: null,
        };
      },
    },
  });
  const directory = new Map<string, HostDirectoryEntry>(
    [COMPUTER_A, COMPUTER_B, poolEntry].map((entry) => [entry.hostId, entry]),
  );
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => directory.get(hostId) ?? null,
    messenger,
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () => ({
        servingPeer: poolEntry,
        servingPeerMethods: null,
        servingPeerEnvironmentId: null,
      }),
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  mountTestSelectionAuthority({
    hosts: [
      { hostId: HOST_A, kind: "remote", teamOwned: false, route: "relay" },
    ],
    readyComputers: [HOST_A],
  });
  recordNegotiatedHostMethods(HOST_A, [
    "epic.getTaskContexts",
    "terminal.list",
    "workspace.readFile",
  ]);
  sessionClient = spine.createRequesterForHostId(HOST_A);
  harness.windowClient = sessionClient;
  authority.capability = "capable";
  authority.collection = undefined;

  warmEpic(OPEN_TASK, [chatProjection("bot", { chatKind: "bot" })]);
  // The person can open the task they are in: its live title says so.
  titleWarmEpic(OPEN_TASK, "The open task");
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not warm");
  handleHostIds.set(handle, HOST_A);
  handle.store.setState({
    artifacts: {
      allIds: ["art-1"],
      byId: { "art-1": artifactProjection("art-1") },
    },
    artifactRecordMode: WHOLE_LIST_MODE,
    snapshotLoaded: true,
  });
});

afterEach(() => {
  cleanup();
  for (const release of releasers.splice(0)) release();
  coolAllEpics();
  useTaskLossRegister.setState({ byUserId: {} });
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  harness.windowClient = null;
  for (const spy of Object.values(spies)) spy.mockReset();
});

function Surroundings(props: {
  readonly children: ReactNode;
  readonly links: boolean;
}): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not warm");
  return (
    <DragSurface onDrag={spies.dragged}>
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={handle}>
          <EpicSessionHostClientContext.Provider value={sessionClient}>
            <EpicViewTabContext value={VIEW_TAB}>
              <MarkdownLinkContext
                value={
                  props.links
                    ? {
                        openFileLink: spies.openFileLink,
                        supersedePendingFileLink: () => undefined,
                      }
                    : null
                }
              >
                {props.children}
              </MarkdownLinkContext>
            </EpicViewTabContext>
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    </DragSurface>
  );
}

function attachmentOf(attrs: Record<string, unknown>) {
  const mention = mentionAttachmentFromAttrs(attrs);
  if (mention === null) throw new Error("not a mention");
  return mention;
}

type Draw = (attrs: Record<string, unknown>) => ReactNode;

const PLAIN: Draw = (attrs) => {
  const mention = attachmentOf(attrs);
  return (
    <ChatUserMessageContent
      content={`See @${mention.path} now`}
      attachments={[mention]}
      openMentions
    />
  );
};

const STRUCTURED: Draw = (attrs) => {
  const doc: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "See " },
          { type: "mention", attrs },
          { type: "text", text: " now" },
        ],
      },
    ],
  };
  return (
    <ComposerContentRenderer
      content={doc}
      variant="message"
      className={undefined}
      testId={undefined}
    />
  );
};

const RENDERERS = [
  ["plain text", PLAIN],
  ["structured content", STRUCTURED],
] as const;

const chip = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    "[data-composer-chip='mention']",
  );
  if (found === null) throw new Error("no mention chip");
  return found;
};

function drawn(draw: Draw, attrs: Record<string, unknown>, links: boolean) {
  render(<Surroundings links={links}>{draw(attrs)}</Surroundings>);
}

/** The reads the chips make at mount have been answered. */
async function readsAnswered(method: string): Promise<void> {
  await waitFor(() => {
    expect(messenger.calls.some((call) => call.method === method)).toBe(true);
    expect(queryClient.isFetching()).toBe(0);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

const FILE = {
  contextType: "file",
  path: "src/app.tsx",
  relPath: "src/app.tsx",
  absolutePath: "/repo/src/app.tsx",
  pathKind: "file",
};
const PR = {
  contextType: "github_pull_request",
  organizationLogin: "traycerai",
  repositoryName: "traycer",
  issueNumber: 12,
  url: "https://github.com/traycerai/traycer/pull/12",
};
const ISSUE = {
  ...PR,
  contextType: "github_issue",
  url: "https://github.com/traycerai/traycer/issues/12",
};
const artifact = (epicId: string, id: string) => ({
  contextType: "spec",
  epicId,
  id,
  artifactId: id,
  label: "A spec",
});
const chat = (epicId: string, id: string) => ({
  contextType: "chat",
  epicId,
  id,
  chatId: id,
  label: "A chat",
});
const terminal = (epicId: string) => ({
  contextType: "terminal",
  epicId,
  id: "term-1",
  terminalId: "term-1",
  label: "A shell",
});
const TAB = {
  contextType: "browser-tab",
  tabId: "tab-1",
  sessionId: "session-1",
  label: "A page",
  url: "https://page.test/",
};

describe.each(RENDERERS)("a sent mention, %s", (_name, draw) => {
  it("opens a file as a file link in the chat does, and only a file found there", async () => {
    spies.openFileLink.mockReturnValue(true);
    drawn(draw, FILE, true);

    expect(chip().tagName).toBe("BUTTON");
    await userEvent.click(chip());

    expect(spies.openFileLink).toHaveBeenCalledExactlyOnceWith({
      path: "/repo/src/app.tsx",
      line: null,
      col: null,
      isDirectory: false,
      mustExist: true,
    });
    expect(spies.toastError).not.toHaveBeenCalled();
  });

  it("says a file can't be opened here when the link policy refuses it or there is none", async () => {
    spies.openFileLink.mockReturnValue(false);
    drawn(draw, FILE, true);
    await userEvent.click(chip());
    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This file can't be opened here",
    );

    cleanup();
    spies.toastError.mockClear();
    drawn(draw, FILE, false);
    await userEvent.click(chip());
    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This file can't be opened here",
    );
  });

  it.each([
    ["pull request", PR],
    ["issue", ISSUE],
  ])("opens a GitHub %s as a GitHub link", async (_kind, attrs) => {
    drawn(draw, attrs, true);

    await userEvent.click(chip());

    expect(spies.openLink).toHaveBeenCalledExactlyOnceWith(
      attrs.url,
      "github",
      expect.anything(),
    );
  });

  it("leaves a GitHub mention with no link a span", () => {
    drawn(draw, { ...PR, url: "" }, true);

    expect(chip().tagName).toBe("SPAN");
  });

  it("opens an artifact of the open task as its row in the task panel does", async () => {
    drawn(draw, artifact(OPEN_TASK, "art-1"), true);

    await userEvent.click(chip());

    expect(spies.openTaskArtifact).toHaveBeenCalledExactlyOnceWith(
      OPEN_TASK,
      expect.objectContaining({ id: "art-1" }),
      expect.any(String),
    );
  });

  it("says so and opens nothing for an artifact the open task no longer holds", async () => {
    drawn(draw, artifact(OPEN_TASK, "art-gone"), true);

    await userEvent.click(chip());

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This artifact is no longer in the task",
    );
    expect(spies.openTaskArtifact).not.toHaveBeenCalled();
  });

  it("says an absent artifact can't be opened yet while the whole list is unanswered", async () => {
    const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
    if (handle === null) throw new Error("the task is not warm");
    handle.store.setState({ snapshotLoaded: false });
    drawn(draw, artifact(OPEN_TASK, "art-gone"), true);

    await userEvent.click(chip());

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This artifact can't be opened yet",
    );
    expect(spies.openTaskArtifact).not.toHaveBeenCalled();
  });

  it("opens the other task on an artifact, in a tab named by the task's own title", async () => {
    drawn(draw, artifact(OTHER_TASK, "art-7"), true);
    await readsAnswered("epic.getTaskContexts");

    await userEvent.click(chip());

    expect(spies.toastError).not.toHaveBeenCalled();
    expect(spies.openEpicFromList).not.toHaveBeenCalled();
    expect(spies.activateTabIntent).toHaveBeenCalledExactlyOnceWith(
      spies.navigate,
      expect.objectContaining({
        kind: "open-epic",
        epicId: OTHER_TASK,
        name: OTHER_TITLE,
        focus: expect.objectContaining({
          focusArtifactId: "art-7",
        }) as EpicRouteFocus,
      }),
      undefined,
    );
  });

  it("opens the other task, not a chat in it, for a chat of another task", async () => {
    drawn(draw, chat(OTHER_TASK, "chat-9"), true);
    await readsAnswered("epic.getTaskContexts");

    await userEvent.click(chip());

    expect(spies.toastError).not.toHaveBeenCalled();
    expect(spies.openEpicFromList).toHaveBeenCalledExactlyOnceWith(
      spies.navigate,
      OTHER_TASK,
      "/somewhere",
      expect.objectContaining({ title: OTHER_TITLE }),
    );
  });

  it.each([
    [
      "folder",
      {
        contextType: "folder",
        path: "src",
        relPath: "src",
        pathKind: "folder",
      },
    ],
    [
      "git ref",
      {
        contextType: "git",
        path: "main",
        gitType: "against_branch",
        branchName: "main",
      },
    ],
    ["worktree", { contextType: "worktree", path: "/wt", worktreePath: "/wt" }],
  ])("leaves a %s a span that opens nothing", async (_kind, attrs) => {
    drawn(draw, attrs, true);

    expect(chip().tagName).toBe("SPAN");
    await userEvent.click(chip());

    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.openFileLink).not.toHaveBeenCalled();
    expect(spies.toastError).not.toHaveBeenCalled();
  });
});

function terminalOn(
  hostId: string,
  terminalId: string,
): PlainTerminalProjection {
  return {
    record: {
      terminalId,
      hostId,
      scope: { kind: "epic", epicId: OPEN_TASK },
      launch: { cwd: "/tmp/work", shellCommand: "/bin/zsh", shellArgs: [] },
      manualTitle: "A shell",
      revision: 1,
      createdAt: "2026-08-17T10:00:00.000Z",
      updatedAt: "2026-08-17T10:00:00.000Z",
    },
    runtime: { status: "unknown" },
  };
}

function listing(
  coverage: PlainTerminalCoverage,
  terminals: readonly PlainTerminalProjection[],
): PlainTerminalCollection {
  return settlePlainTerminalSnapshot(
    replacePlainTerminalState(undefined, {
      coverage,
      servingHostId: HOST_A,
      scope: { kind: "epic", epicId: OPEN_TASK },
      terminals: [...terminals],
    }),
  );
}

describe.each(RENDERERS)("a sent mention of a terminal, %s", (_name, draw) => {
  it("opens the one terminal listed, bound to the computer that lists it", async () => {
    authority.collection = listing("complete-fleet", [
      terminalOn(HOST_B, "term-1"),
    ]);
    drawn(draw, terminal(OPEN_TASK), true);
    await readsAnswered("terminal.list");

    await userEvent.click(chip());

    expect(spies.toastError).not.toHaveBeenCalled();
    expect(spies.openTile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        node: expect.objectContaining({
          type: "terminal",
          id: "term-1",
          hostId: HOST_B,
        }) as EpicCanvasTileRef,
        target: { tabId: VIEW_TAB },
        gesture: "explicit",
      }),
      "user",
    );
  });

  it("opens nothing for a terminal id two computers list", async () => {
    authority.collection = listing("complete-fleet", [
      terminalOn(HOST_A, "term-1"),
      terminalOn(HOST_B, "term-1"),
    ]);
    drawn(draw, terminal(OPEN_TASK), true);
    await readsAnswered("terminal.list");

    await userEvent.click(chip());

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This mention could name terminals on more than one computer",
    );
    expect(spies.openTile).not.toHaveBeenCalled();
  });

  it.each([
    ["the host's terminal support is not known yet", "unknown", "settled"],
    ["the list has not been answered", "capable", "pending"],
    [
      "a computer of the task has not listed its terminals",
      "capable",
      "partial",
    ],
  ])(
    "says the terminals aren't loaded, not that this one is closed, while %s",
    async (_why, capability, state) => {
      authority.capability = capability === "unknown" ? "unknown" : "capable";
      terminalListAnswers = state !== "pending";
      authority.collection =
        state === "partial"
          ? listing("partial-serving-host", [terminalOn(HOST_A, "other")])
          : listing("complete-fleet", []);
      drawn(draw, terminal(OPEN_TASK), true);
      await waitFor(() => {
        expect(
          messenger.calls.some((call) => call.method === "terminal.list"),
        ).toBe(true);
      });
      if (terminalListAnswers) await readsAnswered("terminal.list");

      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "The task's terminals aren't loaded yet",
      );
      expect(spies.openTile).not.toHaveBeenCalled();
    },
  );

  it("refuses a terminal id on two computers when only one has listed, and opens nothing", async () => {
    authority.collection = listing("partial-serving-host", [
      terminalOn(HOST_A, "term-1"),
    ]);
    drawn(draw, terminal(OPEN_TASK), true);
    await readsAnswered("terminal.list");

    await userEvent.click(chip());

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "The task's terminals aren't loaded yet",
    );
    expect(spies.openTile).not.toHaveBeenCalled();
  });

  it("says the terminal is no longer open once every computer has listed and it is not among them", async () => {
    authority.collection = listing("complete-fleet", [
      terminalOn(HOST_B, "another"),
    ]);
    drawn(draw, terminal(OPEN_TASK), true);
    await readsAnswered("terminal.list");

    await userEvent.click(chip());

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This terminal is no longer open",
    );
    expect(spies.openTile).not.toHaveBeenCalled();
  });

  it("opens the task of a terminal that belongs to another task", async () => {
    authority.collection = listing("complete-fleet", [
      terminalOn(HOST_A, "term-1"),
    ]);
    drawn(draw, terminal(OTHER_TASK), true);
    await readsAnswered("epic.getTaskContexts");

    await userEvent.click(chip());

    expect(spies.openEpicFromList).toHaveBeenCalledTimes(1);
    expect(spies.openTile).not.toHaveBeenCalled();
  });
});

/**
 * A real coordinator of a task on a computer, with the stream it listens to:
 * what the computer lists is what a snapshot frame on that stream says.
 */
function openCoordinator(epicId: string, hostId: string) {
  const client = new FakeStreamClient(true);
  const scope = epicScope(epicId);
  const runtime: BrowserSessionsCoordinatorRuntime = {
    browserView: null,
    userId: "user-1",
    localHostId: null,
    presentation: null,
    navigateNested: () => null,
    openTransport: () => ({ wsStreamClient: client, close: () => undefined }),
  };
  releasers.push(
    acquireBrowserSessionsCoordinator({
      key: coordinatorKey(scope, { hostId, identityKey: hostId }),
      consumerId: Symbol(hostId),
      scope,
      owner: owner({ hostId, identityKey: hostId }),
      runtime,
      createIfMissing: true,
    }),
  );
  const stream = client.sessions.at(0);
  if (stream === undefined)
    throw new Error("the coordinator did not subscribe");
  return {
    /** The stream drops and its subscription is held: the list is kept, not live. */
    reconnectsHeld: (): void => {
      act(() => {
        stream.emitContinuityStatus("reconnecting", "held");
      });
    },
    lists: (sessions: BrowserSessionInfo[]): void => {
      act(() => {
        stream.emit(
          { kind: "snapshot", hasBinaryPayload: false, sessions },
          null,
        );
      });
    },
  };
}

function sessionWithTab(hostId: string, epicId: string, tabId: string | null) {
  return sessionInfo({
    sessionId: "session-1",
    hostId,
    scope: epicScope(epicId),
    profile: "isolated",
    tabs:
      tabId === null
        ? []
        : [tabInfo({ tabId, url: "https://page.test/", title: "A page" })],
  });
}

describe.each(RENDERERS)(
  "a sent mention of a browser tab, %s",
  (_name, draw) => {
    it("opens the tab on the computer of the task's coordinator that lists it", async () => {
      openCoordinator(OPEN_TASK, HOST_A).lists([]);
      openCoordinator(OPEN_TASK, HOST_B).lists([
        sessionWithTab(HOST_B, OPEN_TASK, "tab-1"),
      ]);
      drawn(draw, TAB, true);

      expect(chip().tagName).toBe("BUTTON");
      await userEvent.click(chip());

      expect(spies.toastError).not.toHaveBeenCalled();
      expect(spies.openTile).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          node: expect.objectContaining({
            hostId: HOST_B,
            sessionId: "session-1",
            tabId: "tab-1",
          }) as EpicCanvasTileRef,
          target: { tabId: VIEW_TAB },
        }),
        "user",
      );
    });

    it("says the tab is no longer open when its session is listed without it", async () => {
      openCoordinator(OPEN_TASK, HOST_A).lists([
        sessionWithTab(HOST_A, OPEN_TASK, null),
      ]);
      drawn(draw, TAB, true);

      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "This browser tab is no longer open",
      );
      expect(spies.openTile).not.toHaveBeenCalled();
    });

    it("says the tab is no longer open when every coordinator has listed and none has it", async () => {
      openCoordinator(OPEN_TASK, HOST_A).lists([]);
      drawn(draw, TAB, true);

      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "This browser tab is no longer open",
      );
    });

    it("says the tabs aren't loaded while a coordinator of the task has not listed them", async () => {
      openCoordinator(OPEN_TASK, HOST_A).lists([
        sessionWithTab(HOST_A, OPEN_TASK, null),
      ]);
      // The second coordinator's stream has sent no inventory yet.
      openCoordinator(OPEN_TASK, HOST_B);
      drawn(draw, TAB, true);

      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "The task's browser tabs aren't loaded yet",
      );
      expect(spies.openTile).not.toHaveBeenCalled();
    });

    it("does not open a tab on the computer that lists it while another computer of the task has not listed", async () => {
      openCoordinator(OPEN_TASK, HOST_A).lists([
        sessionWithTab(HOST_A, OPEN_TASK, "tab-1"),
      ]);
      openCoordinator(OPEN_TASK, HOST_B);
      drawn(draw, TAB, true);

      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "The task's browser tabs aren't loaded yet",
      );
      expect(spies.openTile).not.toHaveBeenCalled();
    });

    it("does not open a tab on a computer whose stream is reconnecting, though its list is kept", async () => {
      openCoordinator(OPEN_TASK, HOST_A).lists([]);
      const held = openCoordinator(OPEN_TASK, HOST_B);
      held.lists([sessionWithTab(HOST_B, OPEN_TASK, "tab-1")]);
      held.reconnectsHeld();
      drawn(draw, TAB, true);

      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "The task's browser tabs aren't loaded yet",
      );
      expect(spies.openTile).not.toHaveBeenCalled();
    });

    it("does not use a coordinator of another task", async () => {
      openCoordinator(OPEN_TASK, HOST_A).lists([]);
      openCoordinator(OTHER_TASK, HOST_B).lists([
        sessionWithTab(HOST_B, OTHER_TASK, "tab-1"),
      ]);
      drawn(draw, TAB, true);

      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "This browser tab is no longer open",
      );
      expect(spies.openTile).not.toHaveBeenCalled();
    });

    it("opens nothing for a tab two computers of the task list", async () => {
      openCoordinator(OPEN_TASK, HOST_A).lists([
        sessionWithTab(HOST_A, OPEN_TASK, "tab-1"),
      ]);
      openCoordinator(OPEN_TASK, HOST_B).lists([
        sessionWithTab(HOST_B, OPEN_TASK, "tab-1"),
      ]);
      drawn(draw, TAB, true);

      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "This mention could name browser tabs on more than one computer",
      );
      expect(spies.openTile).not.toHaveBeenCalled();
    });

    it("keeps a closed tab's chip a button that says it is closed", async () => {
      openCoordinator(OPEN_TASK, HOST_A).lists([]);
      drawn(draw, TAB, true);

      expect(chip().tagName).toBe("BUTTON");
      expect(screen.getByText("A page")).toBeTruthy();
      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "This browser tab is no longer open",
      );
      expect(spies.openTile).not.toHaveBeenCalled();
    });
  },
);

describe.each(RENDERERS)(
  "a sent mention of the open task the person then loses, %s",
  (_name, draw) => {
    it.each([
      ["an artifact", artifact(OPEN_TASK, "art-1"), null],
      ["a terminal", terminal(OPEN_TASK), "terminal.list"],
      ["a browser tab", TAB, null],
    ])("refuses %s and opens nothing", async (_kind, attrs, read) => {
      authority.collection = listing("complete-fleet", [
        terminalOn(HOST_A, "term-1"),
      ]);
      openCoordinator(OPEN_TASK, HOST_A).lists([
        sessionWithTab(HOST_A, OPEN_TASK, "tab-1"),
      ]);
      drawn(draw, attrs, true);
      if (read !== null) await readsAnswered(read);
      act(() => {
        recordTaskLoss(
          { hostId: HOST_A, userId: "user-1" },
          [OPEN_TASK],
          "denied",
        );
      });

      await userEvent.click(chip());

      expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
        "This task isn't available",
      );
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.openTaskArtifact).not.toHaveBeenCalled();
    });
  },
);

describe("the prompt box's live browser-tab chip once it is sent", () => {
  it("opens the tab on the computer that lists it, as the sent chip does", async () => {
    openCoordinator(OPEN_TASK, HOST_B).lists([
      sessionWithTab(HOST_B, OPEN_TASK, "tab-1"),
    ]);
    render(
      <Surroundings links>
        <ComposerMentionDecorator
          mention={attachmentOf(TAB)}
          density="regular"
          clipboardTwin={null}
          openable
        />
      </Surroundings>,
    );

    await userEvent.click(screen.getByRole("button"));

    expect(spies.openTile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        node: expect.objectContaining({
          hostId: HOST_B,
          tabId: "tab-1",
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
  });

  it("says the tab is no longer open when no coordinator lists it", async () => {
    openCoordinator(OPEN_TASK, HOST_A).lists([]);
    render(
      <Surroundings links>
        <ComposerMentionDecorator
          mention={attachmentOf(TAB)}
          density="regular"
          clipboardTwin={null}
          openable
        />
      </Surroundings>,
    );

    await userEvent.click(screen.getByRole("button"));

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This browser tab is no longer open",
    );
  });
});

describe("a mention chosen during a markdown file lookup", () => {
  async function choose(
    attrs: Record<string, unknown>,
    read: string | null,
  ): Promise<void> {
    if (read === "terminal.list") {
      authority.collection = listing("complete-fleet", [
        terminalOn(HOST_B, "term-1"),
      ]);
    }
    if (attrs.contextType === "browser-tab") {
      openCoordinator(OPEN_TASK, HOST_B).lists([
        sessionWithTab(HOST_B, OPEN_TASK, "tab-1"),
      ]);
    }
    if (attrs.contextType === "chat" && attrs.epicId === OPEN_TASK) {
      const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
      if (handle === null) throw new Error("the task is not warm");
      handle.store.getState().markChatRecordListAuthoritative();
    }
    render(
      <Surroundings links={false}>
        <TabHostContext value={HOST_A}>
          <ChatMarkdownLinkProvider tabId={VIEW_TAB} workspaceRoots={["/repo"]}>
            <AgentReferenceMarkdown
              isStreaming={false}
              markdown="[Open app](src/app.tsx)"
              proseSize="compact"
              quotable={false}
              components={null}
            />
            {PLAIN(attrs)}
          </ChatMarkdownLinkProvider>
        </TabHostContext>
      </Surroundings>,
    );
    if (read !== null) await readsAnswered(read);
    await userEvent.click(screen.getByRole("link", { name: "Open app" }));
    await waitFor(() => {
      expect(
        messenger.calls.some((call) => call.method === "workspace.readFile"),
      ).toBe(true);
    });
    expect(spies.openTile).not.toHaveBeenCalled();
    await userEvent.click(chip());
  }

  it.each([
    ["artifact", artifact(OPEN_TASK, "art-1"), null, spies.openTaskArtifact],
    ["terminal", terminal(OPEN_TASK), "terminal.list", spies.openTile],
    ["browser tab", TAB, null, spies.openTile],
    [
      "other task",
      chat(OTHER_TASK, "chat-9"),
      "epic.getTaskContexts",
      spies.openEpicFromList,
    ],
    ["chat", chat(OPEN_TASK, "bot"), null, spies.openTaskChat],
  ] as const)(
    "keeps the selected %s open when the earlier file is found",
    async (_kind, attrs, read, open) => {
      spies.openTaskChat.mockReturnValue(true);
      await choose(attrs, read);
      expect(open).toHaveBeenCalledTimes(1);
      spies.openTile.mockClear();

      fileRead.resolve();
      await readsAnswered("workspace.readFile");

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();
      expect(spies.toastError).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["chat", chat(OPEN_TASK, "bot"), null, spies.toastError],
    ["terminal", terminal(OPEN_TASK), "terminal.list", spies.toast],
    ["artifact", artifact(OPEN_TASK, "gone"), null, spies.toastError],
  ] as const)(
    "keeps the file lookup when the %s refuses to open",
    async (_kind, attrs, read, notice) => {
      harness.terminalReachable = false;
      spies.openTaskChat.mockReturnValue(false);
      await choose(attrs, read);
      if (attrs.contextType === "chat")
        expect(spies.openTaskChat).toHaveBeenCalledTimes(1);
      expect(notice).toHaveBeenCalledTimes(1);
      expect(spies.openTile).not.toHaveBeenCalled();

      fileRead.resolve();
      await readsAnswered("workspace.readFile");

      expect(spies.openTile.mock.calls).toMatchObject([
        [{ node: { filePath: "src/app.tsx" } }, "user"],
      ]);
    },
  );
});

describe.each(RENDERERS)("a task mention's icon, %s", (_name, draw) => {
  it.each([
    ["a factory", { [OTHER_TASK]: { kind: "factory" } }, "lucide-factory"],
    ["no kind", {}, "lucide-layers"],
  ] as const)("is drawn for %s", (_case, taskKindByTaskId, icon) => {
    const params = { taskIds: [OTHER_TASK] };
    queryClient.setQueryData(
      queryKeys.hostEpicTaskContexts(HOST_A, "user-1", params.taskIds),
      {
        ...lookupAnswer({ [OTHER_TASK]: OTHER_TITLE }, params),
        taskKindByTaskId,
      },
    );
    drawn(draw, { contextType: "epic", epicId: OTHER_TASK, label: "A" }, true);

    const svgs = chip().querySelectorAll("svg");
    expect(Array.from(svgs, (svg) => svg.getAttribute("class"))).toEqual([
      expect.stringContaining(icon),
    ]);
  });
});

it("renders the factory icon in an epic reference", () => {
  const params = { taskIds: [OTHER_TASK] };
  queryClient.setQueryData(
    queryKeys.hostEpicTaskContexts(HOST_A, "user-1", params.taskIds),
    {
      ...lookupAnswer({ [OTHER_TASK]: OTHER_TITLE }, params),
      taskKindByTaskId: { [OTHER_TASK]: { kind: "factory" } },
    },
  );
  render(
    <Surroundings links={false}>
      <TraycerEpicReference data-epic-id={OTHER_TASK}>
        Factory
      </TraycerEpicReference>
    </Surroundings>,
  );
  expect(
    screen
      .getByRole("button", { name: "Factory" })
      .querySelector("svg.lucide-factory"),
  ).not.toBeNull();
});

function signInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "V", email: "v@example.com" },
      { userId, username: "V" },
      [],
    );
}

describe("Tracy chat mention chip", () => {
  const TRACY_CHAT = { ...chat(TRACY_TASK, "tracy-bot"), label: "Tracy" };

  function drawnInComposer() {
    render(
      <Surroundings links>
        <ComposerMentionDecorator
          mention={attachmentOf(TRACY_CHAT)}
          density="regular"
          clipboardTwin={null}
          openable={false}
        />
      </Surroundings>,
    );
  }

  it("wears her mark in the prompt box for its owner", () => {
    drawnInComposer();

    expect(screen.getByTestId("tracy-glyph")).toBeDefined();
  });

  describe.each(RENDERERS)("once sent, %s", (_name, draw) => {
    it("wears her mark and opens her task for its owner", async () => {
      drawn(draw, TRACY_CHAT, true);
      await readsAnswered("epic.getTaskContexts");
      expect(screen.getByTestId("tracy-glyph")).toBeDefined();
      await userEvent.click(chip());

      expect(spies.openEpicFromList).toHaveBeenCalledExactlyOnceWith(
        spies.navigate,
        TRACY_TASK,
        "/somewhere",
        expect.objectContaining({ title: "Tracy" }),
      );
    });

    it("stops and starts being hers as the account changes under it", async () => {
      drawnInComposer();
      drawn(draw, TRACY_CHAT, true);
      await readsAnswered("epic.getTaskContexts");
      expect(screen.getAllByTestId("tracy-glyph")).toHaveLength(2);

      act(() => signInAs("user-2"));
      expect(screen.getAllByText("Tracy")).toHaveLength(2);
      expect(screen.queryByTestId("tracy-glyph")).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();

      act(() => signInAs("user-1"));
      expect(screen.getAllByTestId("tracy-glyph")).toHaveLength(2);
    });

    it.each([
      {
        viewer: "another member",
        become: () => signInAs("user-2"),
      },
      {
        viewer: "a signed-out viewer",
        become: () => useAuthStore.getState().setSignedOut(),
      },
    ])(
      "is plain text, sent or not, that opens nothing for $viewer",
      async ({ become }) => {
        become();

        for (const show of [
          drawnInComposer,
          () => drawn(draw, TRACY_CHAT, true),
        ]) {
          show();
          await userEvent.click(screen.getByText("Tracy"));

          expect(screen.queryByRole("button")).toBeNull();
          expect(screen.queryByTestId("tracy-glyph")).toBeNull();
          cleanup();
        }

        expect(queryClient.isFetching()).toBe(0);
        expect(messenger.calls.map((call) => call.method)).not.toContain(
          "epic.getTaskContexts",
        );
        expectNothingOpenedOrSaid();
      },
    );
  });
});

/** Points at the chip and drags it away, as a mouse does. */
async function pointAndDrag(): Promise<void> {
  await userEvent.hover(chip());
  dragWithMouse(chip(), document.body);
}

/** What the last drag carried. */
function dragged(): EpicCanvasDragSourceData | null | undefined {
  return spies.dragged.mock.calls.at(-1)?.[0];
}

/** The click opened the dragged tile, as an instance of its own. */
function expectOpenedAsNewInstance(tile: { readonly id: string }): void {
  const node: unknown = {
    ...tile,
    instanceId: expect.any(String) as string,
  };
  expect(spies.openTile).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ node }),
    "user",
  );
}

function expectNothingOpenedOrSaid(): void {
  for (const spy of [
    spies.openTile,
    spies.openTaskArtifact,
    spies.openTaskChat,
    spies.openEpicFromList,
    spies.activateTabIntent,
    spies.openLink,
    spies.openFileLink,
    spies.toast,
    spies.toastError,
  ]) {
    expect(spy).not.toHaveBeenCalled();
  }
}

describe.each(RENDERERS)("dragging a sent mention, %s", (_name, draw) => {
  it("carries the artifact a click opens, and opens nothing itself", async () => {
    drawn(draw, artifact(OPEN_TASK, "art-1"), true);

    await pointAndDrag();

    const source = dragged();
    if (source?.kind !== CHAT_ARTIFACT_DND_TYPE) {
      throw new Error("no artifact was dragged");
    }
    expect(source).toMatchObject({
      epicId: OPEN_TASK,
      viewTabId: VIEW_TAB,
      artifact: { id: "art-1", type: "spec", name: "A spec" },
    });
    expectNothingOpenedOrSaid();
    await userEvent.click(chip());
    expect(spies.openTaskArtifact).toHaveBeenCalledExactlyOnceWith(
      OPEN_TASK,
      expect.objectContaining({ id: "art-1" }),
      source.artifact.hostId,
    );
  });

  it("carries the terminal a click opens, on the computer that lists it", async () => {
    authority.collection = listing("complete-fleet", [
      terminalOn(HOST_B, "term-1"),
    ]);
    drawn(draw, terminal(OPEN_TASK), true);
    await readsAnswered("terminal.list");

    await pointAndDrag();

    const source = dragged();
    if (source?.kind !== TERMINAL_TILE_DND_TYPE) {
      throw new Error("no terminal was dragged");
    }
    expect(source).toMatchObject({
      epicId: OPEN_TASK,
      viewTabId: VIEW_TAB,
      tile: { id: "term-1", hostId: HOST_B },
    });
    expectNothingOpenedOrSaid();
    await userEvent.click(chip());
    expectOpenedAsNewInstance(source.tile);
  });

  it("drags at the first press a terminal listed while the pointer rested on its chip", async () => {
    terminalListAnswers = false;
    authority.collection = listing("complete-fleet", [
      terminalOn(HOST_B, "term-1"),
    ]);
    drawn(draw, terminal(OPEN_TASK), true);
    await userEvent.hover(chip());
    expect(chip().classList).not.toContain("cursor-grab");

    terminalList.resolve(EMPTY_TERMINAL_LIST);
    await readsAnswered("terminal.list");
    expect(chip().classList).toContain("cursor-grab");
    dragWithMouse(chip(), document.body);

    expect(dragged()).toMatchObject({
      kind: TERMINAL_TILE_DND_TYPE,
      tile: { id: "term-1", hostId: HOST_B },
    });
  });

  it("carries the browser tab a click opens", async () => {
    openCoordinator(OPEN_TASK, HOST_B).lists([
      sessionWithTab(HOST_B, OPEN_TASK, "tab-1"),
    ]);
    drawn(draw, TAB, true);

    await pointAndDrag();

    const source = dragged();
    if (source?.kind !== BROWSER_TILE_DND_TYPE) {
      throw new Error("no browser tab was dragged");
    }
    expect(source).toMatchObject({
      epicId: OPEN_TASK,
      viewTabId: VIEW_TAB,
      tile: { hostId: HOST_B, sessionId: "session-1", tabId: "tab-1" },
    });
    expectNothingOpenedOrSaid();
    await userEvent.click(chip());
    expectOpenedAsNewInstance(source.tile);
  });

  it("offers no drag, and says nothing until the click, for a terminal whose computer is unreachable", async () => {
    harness.terminalReachable = false;
    authority.collection = listing("complete-fleet", [
      terminalOn(HOST_B, "term-1"),
    ]);
    drawn(draw, terminal(OPEN_TASK), true);
    await readsAnswered("terminal.list");

    await pointAndDrag();

    expect(chip().classList).not.toContain("cursor-grab");
    expect(spies.dragged).not.toHaveBeenCalled();
    expectNothingOpenedOrSaid();
    await userEvent.click(chip());
    expect(spies.toast).toHaveBeenCalledOnce();
  });

  it.each<{
    readonly chipFor: string;
    readonly attrs: Record<string, unknown>;
    readonly arrange: () => void;
    /** The read whose answer the chip waits for. */
    readonly read: string | null;
  }>([
    {
      chipFor: "an artifact the task no longer holds",
      attrs: artifact(OPEN_TASK, "art-gone"),
      arrange: () => undefined,
      read: null,
    },
    {
      chipFor: "a terminal id two computers list",
      attrs: terminal(OPEN_TASK),
      arrange: () => {
        authority.collection = listing("complete-fleet", [
          terminalOn(HOST_A, "term-1"),
          terminalOn(HOST_B, "term-1"),
        ]);
      },
      read: "terminal.list",
    },
    {
      chipFor: "a terminal before every computer has listed",
      attrs: terminal(OPEN_TASK),
      arrange: () => {
        authority.collection = listing("partial-serving-host", [
          terminalOn(HOST_A, "term-1"),
        ]);
      },
      read: "terminal.list",
    },
    {
      chipFor: "a terminal that is gone",
      attrs: terminal(OPEN_TASK),
      arrange: () => {
        authority.collection = listing("complete-fleet", []);
      },
      read: "terminal.list",
    },
    {
      chipFor: "a closed browser tab",
      attrs: TAB,
      arrange: () => {
        openCoordinator(OPEN_TASK, HOST_A).lists([]);
      },
      read: null,
    },
    {
      chipFor: "a browser tab two computers list",
      attrs: TAB,
      arrange: () => {
        for (const host of [HOST_A, HOST_B]) {
          openCoordinator(OPEN_TASK, host).lists([
            sessionWithTab(host, OPEN_TASK, "tab-1"),
          ]);
        }
      },
      read: null,
    },
    {
      chipFor: "a browser tab before every computer has listed",
      attrs: TAB,
      arrange: () => {
        openCoordinator(OPEN_TASK, HOST_A).lists([
          sessionWithTab(HOST_A, OPEN_TASK, "tab-1"),
        ]);
        openCoordinator(OPEN_TASK, HOST_B);
      },
      read: null,
    },
    {
      chipFor: "another task",
      attrs: {
        contextType: "epic",
        epicId: OTHER_TASK,
        id: OTHER_TASK,
        label: "A task",
        description: "A task",
      },
      arrange: () => undefined,
      read: "epic.getTaskContexts",
    },
    {
      chipFor: "another task's chat",
      attrs: chat(OTHER_TASK, "chat-9"),
      arrange: () => undefined,
      read: "epic.getTaskContexts",
    },
    {
      chipFor: "a pull request",
      attrs: PR,
      arrange: () => undefined,
      read: null,
    },
  ])("offers no drag on $chipFor", async ({ attrs, arrange, read }) => {
    arrange();
    drawn(draw, attrs, true);
    if (read !== null) await readsAnswered(read);

    await pointAndDrag();

    expect(chip().classList).not.toContain("cursor-grab");
    expect(spies.dragged).not.toHaveBeenCalled();
    expectNothingOpenedOrSaid();
  });

  // Neither closing re-renders the chip, so only the press can see it.
  it.each([
    {
      closes: "a browser tab that closes",
      attrs: TAB,
      arrange: () => {
        const coordinator = openCoordinator(OPEN_TASK, HOST_A);
        coordinator.lists([sessionWithTab(HOST_A, OPEN_TASK, "tab-1")]);
        return () => coordinator.lists([]);
      },
    },
    {
      closes: "an artifact that is deleted",
      attrs: artifact(OPEN_TASK, "art-1"),
      arrange: () => () => {
        __getOpenEpicRegistryForTests()
          .peek(OPEN_TASK)
          ?.store.setState({ artifacts: { allIds: [], byId: {} } });
      },
    },
  ])(
    "starts no drag for $closes while the pointer rests on its chip",
    async ({ attrs, arrange }) => {
      const close = arrange();
      drawn(draw, attrs, true);
      await userEvent.hover(chip());
      expect(chip().classList).toContain("cursor-grab");

      close();
      dragWithMouse(chip(), document.body);

      expect(spies.dragged).not.toHaveBeenCalled();
      expectNothingOpenedOrSaid();
    },
  );

  it("still opens on a click, Enter and Space once it can drag", async () => {
    drawn(draw, artifact(OPEN_TASK, "art-1"), true);
    const user = userEvent.setup();
    await user.hover(chip());
    expect(chip().classList).toContain("cursor-grab");

    await user.click(chip());
    act(() => chip().focus());
    await user.keyboard("{Enter}");
    await user.keyboard(" ");

    expect(spies.openTaskArtifact).toHaveBeenCalledTimes(3);
    expect(spies.dragged).not.toHaveBeenCalled();
  });
});
