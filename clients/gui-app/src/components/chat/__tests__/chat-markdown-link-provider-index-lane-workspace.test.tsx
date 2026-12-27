/**
 * A relative chat link whose workspace probe names an artifact-shaped file,
 * under the real `ChatMarkdownLinkProvider` and `buildChatLinkPolicy`, on a
 * task read through the index lane. The chat's computer is probed first, in
 * the candidates' order; only a proven winner that sits in this task's
 * artifacts tree is reclassified, by `epic.index.resolvePaths` on the computer
 * serving the task. Only the workspace probes are scripted (as deferred
 * promises); the index question, the session and the tile open are real.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { use, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { EpicIndexResolvedPath } from "@traycer/protocol/host/epic/index-questions";
import { ChatMarkdownLinkProvider } from "@/components/chat/chat-markdown-link-provider";
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import type { EpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  holdFirstStanding,
  type FirstIndexStanding,
  type StartingTask,
} from "@/lib/host/test-support/first-index-standing";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import {
  MarkdownLinkContext,
  type MarkdownFileLink,
} from "@/markdown/links/markdown-link-context";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { TILE_NOT_PLACED } from "@/stores/epics/canvas/actions";

const EPIC_ID = "epic-chat-workspace";
const TAB_ID = "tab-chat-workspace";
const OTHER_TAB_ID = "tab-chat-workspace-other";
const CHAT_HOST_ID = "host-chat-workspace";
const WORKSPACE_HOST_ID = CHAT_HOST_ID;
const ARTIFACT_ROOT = `/home/u/.traycer/epics/${EPIC_ID}/artifacts`;
const PLAIN_ROOT = "/work/plain";
const OTHER_TASK_ROOT = "/home/u/.traycer/epics/epic-other-task/artifacts";
// Every task's artifacts lie under it, by the path their links spell.
const TASKS_HOME = "/home/u/.traycer";
const FILE_PATH = "tickets/known/index.md";
// The exact proven file is what the index is asked about.
const LOGICAL_PATH = FILE_PATH;
const OTHER_FILE_PATH = "tickets/other/index.md";
const ARTIFACT_PROBE = `${ARTIFACT_ROOT}|${FILE_PATH}`;
const PLAIN_PROBE = `${PLAIN_ROOT}|${FILE_PATH}`;
const OTHER_PROBE = `${ARTIFACT_ROOT}|${OTHER_FILE_PATH}`;

/** Whether the file is there, or that the computer could not read it. */
type ProbeAnswer = boolean | "error";

const workspace = vi.hoisted(() => {
  const state: { row: HostDirectoryEntry | null; hasClient: boolean } = {
    row: null,
    hasClient: true,
  };
  return {
    state,
    // The workspace computer's requester, as the app's host client exposes it.
    client: {
      request: vi.fn<() => undefined>(),
      getActiveHost: () => state.row,
      getActiveHostId: () => state.row?.hostId ?? null,
      getRequestContextUserId: () => "user-workspace",
    },
  };
});

const spies = vi.hoisted(() => ({
  openTile: vi.fn<EpicTileNavigation["openTile"]>(() => null),
  openTileReportingPlacement:
    vi.fn<EpicTileNavigation["openTileReportingPlacement"]>(),
  toast: vi.fn<(message: string) => void>(),
  navigate: vi.fn<(intent: unknown) => void>(),
  reveal:
    vi.fn<
      (
        tabId: string,
        contentId: string,
        line: number,
        col: number | null,
      ) => void
    >(),
  hostClient: null as HostClient<import("@/lib/host").HostRpcRegistry> | null,
  probes: {
    calls: [] as string[],
    pending: new Map<string, (answer: ProbeAnswer) => void>(),
  },
  legacyResolve:
    vi.fn<
      (args: {
        readonly epicId: string;
        readonly filePath: string;
      }) => Promise<ResolveArtifactByPathResult | null>
    >(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
// A task's open waits in the controller until the window's tabs hydrate.
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  navigateToTabIntent: (_navigate: unknown, intent: unknown) => {
    spies.navigate(intent);
  },
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: spies.openTile,
    openTileReportingPlacement: spies.openTileReportingPlacement,
  }),
}));
vi.mock("sonner", () => ({ toast: (message: string) => spies.toast(message) }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === CHAT_HOST_ID ? null : spies.hostClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});
// The chat's computer is reachable for its workspace reads.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => (workspace.state.hasClient ? workspace.client : null),
}));
vi.mock("@/lib/host/probe-workspace-file-exists", () => ({
  fetchWorkspaceFileExists: (args: {
    readonly workspacePath: string;
    readonly filePath: string;
    readonly onReadError?: () => void;
  }) => {
    const key = `${args.workspacePath}|${args.filePath}`;
    spies.probes.calls.push(key);
    return new Promise<boolean>((resolve) => {
      spies.probes.pending.set(key, (answer) => {
        if (answer === "error") args.onReadError?.();
        resolve(answer === true);
      });
    });
  },
}));
vi.mock("@/lib/host/resolve-artifact-by-path", () => ({
  fetchResolveArtifactByPath: spies.legacyResolve,
}));
vi.mock("@/stores/epics/canvas/workspace-file-reveal-store", () => ({
  setWorkspaceFileRevealTarget: (
    tabId: string,
    contentId: string,
    line: number,
    col: number | null,
  ) => {
    spies.reveal(tabId, contentId, line, col);
  },
}));

const CHAT_SCOPE: ChatAttachmentScopeValue = {
  epicId: EPIC_ID,
  chatId: "chat-1",
  hostId: CHAT_HOST_ID,
  servingHostId: CHAT_HOST_ID,
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};

const LINK: MarkdownFileLink = {
  path: "tickets/known/",
  line: 12,
  col: 3,
  isDirectory: false,
  mustExist: false,
};

const OTHER_LINK: MarkdownFileLink = {
  path: "tickets/other/",
  line: null,
  col: null,
  isDirectory: false,
  mustExist: false,
};

// A link out of the task's project folder into its artifacts: the probed file
// is addressed through a synthetic root, not through a bound one.
const ESCAPING_LINK: MarkdownFileLink = {
  path: "../artifacts/tickets/known/",
  line: null,
  col: null,
  isDirectory: false,
  mustExist: false,
};
const PROJECT_ROOT = `/home/u/.traycer/epics/${EPIC_ID}/project`;
const SYNTHETIC_PROBE = `${ARTIFACT_ROOT}/tickets/known|index.md`;

const scope: { current: ChatAttachmentScopeValue } = { current: CHAT_SCOPE };

// Links that name another task's artifact by their own path.
const THEIR_LINK: MarkdownFileLink = {
  path: "epics/epic-other-task/artifacts/their-spec/index.md",
  line: null,
  col: null,
  isDirectory: false,
  mustExist: false,
};
const THEIR_FOLDER_LINK: MarkdownFileLink = {
  ...THEIR_LINK,
  path: "epics/epic-other-task/artifacts/their-folder/",
};

// Links that name this task's artifact outright, its artifacts folder, and a
// file outside every task.
const NAMED_LINK: MarkdownFileLink = {
  ...THEIR_LINK,
  path: `epics/${EPIC_ID}/artifacts/${FILE_PATH}`,
};
const ARTIFACTS_FOLDER_LINK: MarkdownFileLink = {
  ...THEIR_LINK,
  path: ARTIFACT_ROOT,
};
const MANUAL_LINK: MarkdownFileLink = {
  ...THEIR_LINK,
  path: "/work/a/manual.txt",
};

// Links on a chat whose computer is offline are opened unprobed.
const UNPROBED_ARTIFACT_LINK: MarkdownFileLink = {
  path: "artifacts/tickets/known/index.md",
  line: null,
  col: null,
  isDirectory: false,
  mustExist: false,
};
const UNPROBED_PLAIN_LINK: MarkdownFileLink = {
  path: "notes/readme.md",
  line: null,
  col: null,
  isDirectory: false,
  mustExist: false,
};
const EPIC_HOME_ROOT = `/home/u/.traycer/epics/${EPIC_ID}`;

let rig: IndexLaneRig;

function LinkButton(props: {
  readonly link: MarkdownFileLink;
  readonly label: string;
}): ReactNode {
  const policy = use(MarkdownLinkContext);
  return (
    <button
      type="button"
      onClick={() => {
        policy?.openFileLink(props.link);
      }}
    >
      {props.label}
    </button>
  );
}

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

interface ChatProps {
  readonly tabId: string;
  readonly roots: ReadonlyArray<string>;
  readonly visible: boolean;
}

function ui(props: ChatProps): ReactNode {
  return (
    <WhenSessionOpen>
      <PaneVisibilityContext value={props.visible}>
        <TabHostContext value={CHAT_HOST_ID}>
          <ChatAttachmentScopeContext value={scope.current}>
            <ChatMarkdownLinkProvider
              tabId={props.tabId}
              workspaceRoots={props.roots}
            >
              <LinkButton link={LINK} label="Open artifact" />
              <LinkButton link={OTHER_LINK} label="Open other" />
              <LinkButton link={THEIR_LINK} label="Open theirs" />
              <LinkButton link={THEIR_FOLDER_LINK} label="Open their folder" />
              <LinkButton link={ESCAPING_LINK} label="Open escaping" />
              <LinkButton link={NAMED_LINK} label="Open named" />
              <LinkButton
                link={ARTIFACTS_FOLDER_LINK}
                label="Open artifacts folder"
              />
              <LinkButton link={MANUAL_LINK} label="Open manual" />
              <LinkButton
                link={UNPROBED_ARTIFACT_LINK}
                label="Open unprobed artifact"
              />
              <LinkButton
                link={UNPROBED_PLAIN_LINK}
                label="Open unprobed plain"
              />
            </ChatMarkdownLinkProvider>
          </ChatAttachmentScopeContext>
        </TabHostContext>
      </PaneVisibilityContext>
    </WhenSessionOpen>
  );
}

function chatProps(roots: ReadonlyArray<string>): ChatProps {
  return { tabId: TAB_ID, roots, visible: true };
}

function servingHostId(): string | null {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  return handle === null ? null : getEpicSessionHandleHostId(handle);
}

async function confirmedSession(): Promise<string> {
  return waitFor(() => {
    const readiness = readHostReadiness(rig.questions.hostClient);
    if (!readiness.canExecute)
      throw new Error("the serving computer is not ready");
    if (
      servingHostId() === null ||
      servingHostId() !== readiness.hostId ||
      servingHostId() !== mockLocalHostEntry.hostId
    ) {
      throw new Error("the session is not served by the requester's computer");
    }
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    const confirmation =
      session === null ? null : epicIndexConfirmationOf(session);
    if (confirmation === null) throw new Error("no confirmed index session");
    return confirmation;
  });
}

async function mountChat(props: ChatProps) {
  const view = render(ui(props), { wrapper: rig.Wrapper });
  await confirmedSession();
  return view;
}

function clickLink(): void {
  fireEvent.click(screen.getByRole("button", { name: "Open artifact" }));
}

/** The workspace computer's row, with or without its RPC address. */
function setWorkspaceEndpoint(present: boolean): void {
  workspace.state.row = {
    ...mockLocalHostEntry,
    hostId: WORKSPACE_HOST_ID,
    websocketUrl: present ? mockLocalHostEntry.websocketUrl : null,
  };
}

function clickOther(): void {
  fireEvent.click(screen.getByRole("button", { name: "Open other" }));
}

function artifactAt(id: string): EpicIndexResolvedPath {
  return {
    result: "artifact",
    artifactId: id,
    artifactKind: "spec",
    title: `Spec ${id}`,
    naming: "confirmed",
    object: { coverage: "confirmed", object: null },
  };
}

function answerWith(resolved: EpicIndexResolvedPath): void {
  rig.questions.answer("resolvePaths", (request) => ({
    kind: "answer",
    paths: request.paths.map((path) => ({ path, resolved })),
  }));
}

/** Each asked path answers as mapped; a path not mapped is absent. */
function answerPaths(
  resolvedByPath: Readonly<Record<string, EpicIndexResolvedPath>>,
): void {
  rig.questions.answer("resolvePaths", (request) => ({
    kind: "answer",
    paths: request.paths.map((path) => ({
      path,
      resolved: resolvedByPath[path] ?? { result: "notFound" },
    })),
  }));
}

function indexAsk(): unknown {
  return { epicId: EPIC_ID, paths: [LOGICAL_PATH] };
}

function clickNamed(label: string): void {
  fireEvent.click(screen.getByRole("button", { name: label }));
}

/** Answers every workspace probe that is out, once the click has sent some. */
async function answerProbes(answer: ProbeAnswer): Promise<void> {
  await waitFor(() => {
    expect(spies.probes.pending.size).toBeGreaterThan(0);
  });
  for (const settle of spies.probes.pending.values()) settle(answer);
  await settled();
}

async function settleProbe(key: string, exists: boolean): Promise<void> {
  await waitFor(() => {
    expect(spies.probes.pending.has(key)).toBe(true);
  });
  spies.probes.pending.get(key)?.(exists);
}

async function settled(): Promise<void> {
  await act(async () => {
    await waitFor(() => {
      expect(rig.queryClient.isFetching()).toBe(0);
    });
  });
}

function openedNode(): unknown {
  return spies.openTile.mock.calls[0][0].node;
}

beforeEach(() => {
  window.localStorage.clear();
  spies.openTile.mockClear();
  spies.openTileReportingPlacement.mockReset();
  spies.openTileReportingPlacement.mockReturnValue({
    target: null,
    placement: TILE_NOT_PLACED,
  });
  spies.toast.mockClear();
  spies.navigate.mockClear();
  spies.reveal.mockClear();
  spies.legacyResolve.mockReset();
  spies.probes.calls = [];
  spies.probes.pending.clear();
  workspace.client.request.mockReset();
  scope.current = CHAT_SCOPE;
  setWorkspaceEndpoint(true);
  workspace.state.hasClient = true;
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  spies.hostClient = rig.questions.hostClient;
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  spies.hostClient = null;
});

describe("a relative chat link resolved by a workspace probe, on a task read through the index lane", () => {
  it("probes the workspace first, then opens a proven same-task artifact winner by the ID the serving computer returns", async () => {
    answerWith(artifactAt("known-spec"));
    await mountChat(chatProps([ARTIFACT_ROOT]));

    clickLink();
    await waitFor(() => {
      expect(spies.probes.calls).toEqual([ARTIFACT_PROBE]);
    });
    // Nothing is asked of the index while the probe is out.
    expect(rig.questions.allRequests()).toEqual([]);
    await settleProbe(ARTIFACT_PROBE, true);

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(openedNode()).toMatchObject({
      id: "known-spec",
      type: "spec",
      hostId: servingHostId(),
    });
    expect(servingHostId()).not.toBe(CHAT_HOST_ID);
    expect(rig.questions.allRequests()).toEqual([indexAsk()]);
    expect(spies.legacyResolve).not.toHaveBeenCalled();
    expect(spies.toast).not.toHaveBeenCalled();
  });

  it("honors the candidates' order: a later artifact hit waits for an earlier root, which then wins as a plain file with no index ask", async () => {
    answerWith(artifactAt("known-spec"));
    await mountChat(chatProps([PLAIN_ROOT, ARTIFACT_ROOT]));

    clickLink();
    await settleProbe(ARTIFACT_PROBE, true);
    await settled();
    expect(spies.openTile).not.toHaveBeenCalled();
    expect(rig.questions.allRequests()).toEqual([]);
    await settleProbe(PLAIN_PROBE, true);

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(openedNode()).toMatchObject({
      hostId: CHAT_HOST_ID,
      workspacePath: PLAIN_ROOT,
      filePath: FILE_PATH,
    });
    expect(rig.questions.allRequests()).toEqual([]);
    expect(spies.legacyResolve).not.toHaveBeenCalled();
  });

  it("opens the raw file, stamped with the workspace's host and keeping its line and column, only on an authoritative notFound", async () => {
    answerWith({ result: "notFound" });
    await mountChat(chatProps([ARTIFACT_ROOT]));

    clickLink();
    await settleProbe(ARTIFACT_PROBE, true);

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    const node = openedNode();
    expect(node).toMatchObject({
      hostId: CHAT_HOST_ID,
      workspacePath: ARTIFACT_ROOT,
      filePath: FILE_PATH,
    });
    expect(spies.reveal).toHaveBeenCalledExactlyOnceWith(
      TAB_ID,
      (node as { readonly id: string }).id,
      12,
      3,
    );
    expect(rig.questions.allRequests()).toEqual([indexAsk()]);
    expect(spies.toast).not.toHaveBeenCalled();
    expect(spies.legacyResolve).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "an unavailable index",
      answer: () =>
        rig.questions.answer("resolvePaths", {
          kind: "unavailable",
          reason: "notOpen",
        }),
    },
    {
      name: "an unconfirmed path",
      answer: () => answerWith({ result: "unconfirmed" }),
    },
    {
      name: "an ambiguous path",
      answer: () => answerWith({ result: "ambiguous" }),
    },
  ])("reports the link and opens no raw file for $name", async ({ answer }) => {
    answer();
    await mountChat(chatProps([ARTIFACT_ROOT]));

    clickLink();
    await settleProbe(ARTIFACT_PROBE, true);

    await waitFor(() => {
      expect(spies.toast).toHaveBeenCalledTimes(1);
    });
    expect(spies.toast).toHaveBeenCalledWith("Couldn't open link");
    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.reveal).not.toHaveBeenCalled();
    expect(spies.legacyResolve).not.toHaveBeenCalled();
  });

  it("reports a link whose probed file is under a synthetic root and opens no raw file when the index finds it absent", async () => {
    answerWith({ result: "notFound" });
    await mountChat(chatProps([PROJECT_ROOT]));

    fireEvent.click(screen.getByRole("button", { name: "Open escaping" }));
    await settleProbe(SYNTHETIC_PROBE, true);

    await waitFor(() => {
      expect(spies.toast).toHaveBeenCalledTimes(1);
    });
    expect(spies.toast).toHaveBeenCalledWith("Couldn't open link");
    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.reveal).not.toHaveBeenCalled();
    expect(rig.questions.allRequests()).toEqual([indexAsk()]);
    expect(spies.legacyResolve).not.toHaveBeenCalled();
  });

  it("places a plain offline relative workspace link under the chat's first root", async () => {
    scope.current = { ...CHAT_SCOPE, computerOutOfReach: true };
    await mountChat(chatProps([PROJECT_ROOT, EPIC_HOME_ROOT]));

    fireEvent.click(
      screen.getByRole("button", { name: "Open unprobed plain" }),
    );

    expect(spies.openTile).toHaveBeenCalledTimes(1);
    expect(openedNode()).toMatchObject({
      hostId: CHAT_HOST_ID,
      workspacePath: PROJECT_ROOT,
      filePath: "notes/readme.md",
    });
    expect(spies.probes.calls).toEqual([]);
    expect(rig.questions.allRequests()).toEqual([]);
    expect(spies.legacyResolve).not.toHaveBeenCalled();
    expect(spies.toast).not.toHaveBeenCalled();
  });

  it("refuses an artifact-shaped relative link on an offline computer, probing and asking nothing, while a plain relative file under the same root still opens on the chat's host", async () => {
    answerWith(artifactAt("known-spec"));
    scope.current = { ...CHAT_SCOPE, computerOutOfReach: true };
    await mountChat(chatProps([EPIC_HOME_ROOT]));

    fireEvent.click(
      screen.getByRole("button", { name: "Open unprobed artifact" }),
    );

    expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.probes.calls).toEqual([]);
    expect(rig.questions.allRequests()).toEqual([]);

    fireEvent.click(
      screen.getByRole("button", { name: "Open unprobed plain" }),
    );

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(openedNode()).toMatchObject({
      hostId: CHAT_HOST_ID,
      workspacePath: EPIC_HOME_ROOT,
      filePath: "notes/readme.md",
    });
    expect(spies.probes.calls).toEqual([]);
    expect(rig.questions.allRequests()).toEqual([]);
    expect(spies.toast).toHaveBeenCalledTimes(1);
  });

  it("reports a click once, and opens nothing, when the workspace computer loses its endpoint while the held index answer settles notFound, though the task's index stays confirmed", async () => {
    answerWith({ result: "notFound" });
    const held = rig.questions.holdNext("resolvePaths");
    await mountChat(chatProps([ARTIFACT_ROOT]));

    clickLink();
    await settleProbe(ARTIFACT_PROBE, true);
    await waitFor(() => {
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    });
    act(() => {
      setWorkspaceEndpoint(false);
    });
    await act(async () => {
      held.release({
        kind: "answer",
        paths: [{ path: LOGICAL_PATH, resolved: { result: "notFound" } }],
      });
      await waitFor(() => {
        expect(rig.queryClient.isFetching()).toBe(0);
      });
    });

    expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.reveal).not.toHaveBeenCalled();
  });

  it("reports a click once, and opens no raw file, when another task's artifact is missed after the workspace computer lost its endpoint", async () => {
    const asked = Promise.withResolvers<void>();
    const missed = Promise.withResolvers<null>();
    spies.legacyResolve.mockImplementation(() => {
      asked.resolve();
      return missed.promise;
    });
    await mountChat(chatProps([OTHER_TASK_ROOT]));
    clickLink();
    await settleProbe(`${OTHER_TASK_ROOT}|${FILE_PATH}`, true);
    await asked.promise;

    setWorkspaceEndpoint(false);
    missed.resolve(null);
    await settled();

    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.reveal).not.toHaveBeenCalled();
    expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
  });

  it("reports a click, and opens nothing from its held index answer, once the bound workspace roots are replaced and restored under the same tab and task, and opens a fresh click", async () => {
    answerWith(artifactAt("known-spec"));
    const held = rig.questions.holdNext("resolvePaths");
    const view = await mountChat(chatProps([ARTIFACT_ROOT]));

    clickLink();
    await settleProbe(ARTIFACT_PROBE, true);
    await waitFor(() => {
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    });
    view.rerender(ui(chatProps([PLAIN_ROOT])));
    // Back to equal roots while the old answer is still held: the click that
    // began under the replaced roots stays retired.
    view.rerender(ui(chatProps([ARTIFACT_ROOT])));
    await act(async () => {
      held.release({
        kind: "answer",
        paths: [{ path: LOGICAL_PATH, resolved: artifactAt("known-spec") }],
      });
      await waitFor(() => {
        expect(rig.queryClient.isFetching()).toBe(0);
      });
    });

    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.reveal).not.toHaveBeenCalled();
    expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");

    spies.probes.pending.delete(ARTIFACT_PROBE);
    clickLink();
    await settleProbe(ARTIFACT_PROBE, true);

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(openedNode()).toMatchObject({ id: "known-spec" });
  });

  describe("a workspace that is not the click's own any more", () => {
    const LOSSES = [
      {
        loss: "the chat's folders are replaced",
        lose: (view: RenderResult): void =>
          view.rerender(ui(chatProps(["/work/b"]))),
      },
      {
        loss: "the chat's computer loses its endpoint",
        lose: (): void => setWorkspaceEndpoint(false),
      },
    ];
    const ANSWERS = [
      { reply: "find no file", answer: false },
      { reply: "cannot read it", answer: "error" },
    ] as const;

    it.each(LOSSES.flatMap((loss) => ANSWERS.map((a) => ({ ...loss, ...a }))))(
      "reports an absolute link once, and opens no raw file, where $loss before its probes $reply",
      async ({ lose, answer }) => {
        const view = await mountChat(chatProps(["/work/a"]));
        clickNamed("Open manual");
        await waitFor(() => {
          expect(spies.probes.calls).toHaveLength(2);
        });

        lose(view);
        await answerProbes(answer);

        expect(spies.openTile).not.toHaveBeenCalled();
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Couldn't open link",
        );
      },
    );

    it.each([
      { folders: "stay", roots: ["/work/a"], opens: 1 },
      { folders: "are replaced", roots: ["/work/b"], opens: 0 },
    ])(
      "opens an absolute link's raw file only while the chat's folders are the same, for a computer with no endpoint at the press: they $folders",
      async ({ roots, opens }) => {
        setWorkspaceEndpoint(false);
        const view = await mountChat(chatProps(["/work/a"]));
        clickNamed("Open manual");

        view.rerender(ui(chatProps(roots)));
        await answerProbes(false);

        expect(spies.openTile).toHaveBeenCalledTimes(opens);
        expect(spies.toast).toHaveBeenCalledTimes(1 - opens);
      },
    );
  });

  describe("a click made before the task's index first stands", () => {
    let start: FirstIndexStanding | null = null;

    afterEach(() => {
      start?.restore();
      start = null;
    });

    async function mountStarting(
      task: StartingTask,
      roots: ReadonlyArray<string>,
    ): Promise<FirstIndexStanding> {
      const starting = holdFirstStanding(rig.lane, EPIC_ID, task);
      start = starting;
      render(ui(chatProps(roots)), { wrapper: rig.Wrapper });
      await starting.opened();
      await screen.findByRole("button", { name: "Open named" });
      return starting;
    }

    async function firstStanding(starting: FirstIndexStanding): Promise<void> {
      act(starting.stand);
      await confirmedSession();
    }

    function expectLoadingOnly(): void {
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Loading artifacts…");
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.navigate).not.toHaveBeenCalled();
      expect(spies.legacyResolve).not.toHaveBeenCalled();
      expect(rig.questions.allRequests()).toEqual([]);
    }

    it.each([
      { task: "unnamed", link: "names", label: "Open named" },
      { task: "unconfirmed", link: "names", label: "Open named" },
      { task: "unnamed", link: "is found to name", label: "Open artifact" },
      { task: "unconfirmed", link: "is found to name", label: "Open artifact" },
    ] as const)(
      "says the artifacts are loading for a link that $link an artifact, in a task whose mode is $task, and opens nothing once the index stands",
      async ({ task, label }) => {
        answerWith(artifactAt("known-spec"));
        spies.legacyResolve.mockResolvedValue(null);
        const starting = await mountStarting(task, [ARTIFACT_ROOT]);

        clickNamed(label);
        await firstStanding(starting);
        spies.probes.pending.get(ARTIFACT_PROBE)?.(true);
        await settled();

        expectLoadingOnly();
      },
    );

    it("says the artifacts are loading, and opens no raw file, for the artifacts folder itself that no probe finds", async () => {
      spies.legacyResolve.mockResolvedValue(null);
      const starting = await mountStarting("unnamed", [PLAIN_ROOT]);

      clickNamed("Open artifacts folder");
      await answerProbes(false);
      await firstStanding(starting);

      expectLoadingOnly();
    });

    it("says the artifacts are loading, and opens no raw file, for another task's artifact missed under this task's artifacts", async () => {
      spies.legacyResolve.mockResolvedValue(null);
      const starting = await mountStarting("unnamed", [ARTIFACT_ROOT]);

      clickNamed("Open theirs");
      await settled();
      await firstStanding(starting);

      expect(spies.legacyResolve).toHaveBeenCalledOnce();
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Loading artifacts…");
      expect(spies.openTile).not.toHaveBeenCalled();
    });

    it.each([
      { link: "names", label: "Open named" },
      { link: "would be found to name", label: "Open artifact" },
    ])(
      "says the artifacts are loading for a link that $link an artifact, clicked as the index moves to another authority before the task does, and opens nothing once that one stands",
      async ({ label }) => {
        answerWith(artifactAt("known-spec"));
        await mountChat(chatProps([ARTIFACT_ROOT]));
        act(() => {
          rig.lane.changeAuthorityEpoch("epoch-2");
        });
        expect(
          getEpicSessionController().readArtifactIndexDisplaySession(EPIC_ID),
        ).toBeNull();

        clickNamed(label);
        expectLoadingOnly();
        act(() => {
          rig.serveCurrentEpoch();
        });
        await confirmedSession();
        await settled();

        expectLoadingOnly();
        expect(spies.probes.calls).toEqual([]);
      },
    );

    it("says the artifacts are loading for an artifact's path on a computer that cannot be asked", async () => {
      scope.current = { ...CHAT_SCOPE, computerOutOfReach: true };
      const starting = await mountStarting("unnamed", [EPIC_HOME_ROOT]);

      clickNamed("Open unprobed artifact");
      await firstStanding(starting);

      expectLoadingOnly();
    });

    it("still opens a workspace file, in a task that has yet to say how its artifacts are read", async () => {
      const starting = await mountStarting("unnamed", [PROJECT_ROOT]);

      clickNamed("Open unprobed plain");
      await firstStanding(starting);
      await settleProbe(`${PROJECT_ROOT}|notes/readme.md`, true);
      await settled();

      expect(spies.openTile).toHaveBeenCalledOnce();
      expect(openedNode()).toMatchObject({
        workspacePath: PROJECT_ROOT,
        filePath: "notes/readme.md",
      });
      expect(spies.toast).not.toHaveBeenCalled();
    });
  });

  describe("latest click wins", () => {
    it("opens only the second click's artifact when the first's index answer is still held", async () => {
      answerPaths({
        [FILE_PATH]: artifactAt("known-spec"),
        [OTHER_FILE_PATH]: artifactAt("other-spec"),
      });
      const held = rig.questions.holdNext("resolvePaths");
      await mountChat(chatProps([ARTIFACT_ROOT]));

      clickLink();
      await settleProbe(ARTIFACT_PROBE, true);
      await waitFor(() => {
        expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
      });
      clickOther();
      await settleProbe(OTHER_PROBE, true);
      held.release({
        kind: "answer",
        paths: [{ path: FILE_PATH, resolved: artifactAt("known-spec") }],
      });

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      await settled();
      expect(spies.openTile).toHaveBeenCalledTimes(1);
      expect(openedNode()).toMatchObject({
        id: "other-spec",
        hostId: servingHostId(),
      });
      expect(spies.toast).not.toHaveBeenCalled();
    });

    it("opens only the second click's workspace file when the first's probe settles after it", async () => {
      answerPaths({});
      await mountChat(chatProps([ARTIFACT_ROOT]));

      clickLink();
      await waitFor(() => {
        expect(spies.probes.calls).toEqual([ARTIFACT_PROBE]);
      });
      clickOther();
      await settleProbe(OTHER_PROBE, true);
      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      await settleProbe(ARTIFACT_PROBE, true);
      await settled();

      expect(spies.openTile).toHaveBeenCalledTimes(1);
      expect(openedNode()).toMatchObject({
        hostId: CHAT_HOST_ID,
        workspacePath: ARTIFACT_ROOT,
        filePath: OTHER_FILE_PATH,
      });
      // The first click's winner is never asked of the index.
      expect(rig.questions.allRequests()).toEqual([
        { epicId: EPIC_ID, paths: [OTHER_FILE_PATH] },
      ]);
      expect(spies.reveal).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();
    });
  });

  describe("a hold of the index", () => {
    function holdIndex(): void {
      act(() => {
        rig.lane.setIndexConfirmed(false);
      });
      expect(
        getEpicSessionController().readArtifactIndexSession(EPIC_ID),
      ).toBeNull();
    }

    async function endHold(): Promise<void> {
      act(() => {
        rig.lane.setIndexConfirmed(true);
      });
      await confirmedSession();
    }

    /** Another authority takes the task over in the click's own session. */
    async function replaceAuthority(): Promise<void> {
      act(() => {
        rig.lane.changeAuthorityEpoch("epoch-2");
        rig.serveCurrentEpoch();
      });
      await endHold();
    }

    /** The click ended as it lost its standing, and nothing came of it later. */
    function expectReportedOnce(reportsAtLoss: number): void {
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.reveal).not.toHaveBeenCalled();
      expect(spies.navigate).not.toHaveBeenCalled();
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
      expect(reportsAtLoss).toBe(1);
    }

    it.each([
      { when: "while the hold lasts", after: () => Promise.resolve() },
      { when: "once the hold ends", after: endHold },
      {
        when: "once another authority serves the task",
        after: replaceAuthority,
      },
    ])(
      "reports a click made in it at once, and opens no raw file for an artifact path missed $when",
      async ({ after }) => {
        const missed = Promise.withResolvers<null>();
        spies.legacyResolve.mockReturnValue(missed.promise);
        await mountChat(chatProps([ARTIFACT_ROOT]));
        holdIndex();

        clickLink();
        const atPress = spies.toast.mock.calls.length;
        spies.probes.pending.get(ARTIFACT_PROBE)?.(true);
        await after();
        missed.resolve(null);
        await settled();

        expectReportedOnce(atPress);
        expect(spies.probes.calls).toEqual([]);
        expect(rig.questions.allRequests()).toEqual([]);
      },
    );

    it.each([
      {
        reply: "a hit",
        answer: () =>
          Promise.resolve({ artifactId: "their-spec", kind: "spec" as const }),
      },
      { reply: "a miss", answer: () => Promise.resolve(null) },
      { reply: "an error", answer: () => Promise.reject(new Error("offline")) },
    ])(
      "reports a click on another task's artifact as it takes the click, and nothing from $reply that comes after",
      async ({ answer }) => {
        const asked = Promise.withResolvers<void>();
        const reply = Promise.withResolvers<void>();
        spies.legacyResolve.mockImplementation(async () => {
          asked.resolve();
          await reply.promise;
          return answer();
        });
        await mountChat(chatProps([OTHER_TASK_ROOT]));
        clickLink();
        await settleProbe(`${OTHER_TASK_ROOT}|${FILE_PATH}`, true);
        await asked.promise;

        holdIndex();
        const atHold = spies.toast.mock.calls.length;
        await endHold();
        reply.resolve();
        await settled();

        expectReportedOnce(atHold);
      },
    );

    it.each([
      {
        file: "an artifact's file",
        root: ARTIFACT_ROOT,
        probe: ARTIFACT_PROBE,
      },
      { file: "a plain file", root: PLAIN_ROOT, probe: PLAIN_PROBE },
    ])(
      "reports a click as it takes the click's workspace probe, and opens nothing once the probe finds $file after it",
      async ({ root, probe }) => {
        answerWith(artifactAt("known-spec"));
        await mountChat(chatProps([root]));
        clickLink();
        await waitFor(() => {
          expect(spies.probes.calls).toEqual([probe]);
        });

        holdIndex();
        const atHold = spies.toast.mock.calls.length;
        await endHold();
        await settleProbe(probe, true);
        await settled();

        expectReportedOnce(atHold);
        expect(rig.questions.allRequests()).toEqual([]);
      },
    );

    describe("a link that names another task's artifact by its own path", () => {
      it.each([
        { reply: "a hit", hit: true },
        { reply: "a miss", hit: false },
        { reply: "an error", hit: null },
      ])(
        "goes on in it, replaces the click before, and ends with its own answer from $reply",
        async ({ hit }) => {
          const first =
            Promise.withResolvers<ResolveArtifactByPathResult | null>();
          const second =
            Promise.withResolvers<ResolveArtifactByPathResult | null>();
          spies.legacyResolve
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise);
          await mountChat(chatProps([PLAIN_ROOT]));
          holdIndex();

          clickNamed("Open theirs");
          clickNamed("Open their folder");
          expect(spies.toast).not.toHaveBeenCalled();
          expect(
            spies.legacyResolve.mock.calls.map(([args]) => args.filePath),
          ).toEqual([THEIR_LINK.path, THEIR_FOLDER_LINK.path]);

          first.resolve({ artifactId: "their-spec", kind: "spec" });
          await settled();
          expect(spies.navigate).not.toHaveBeenCalled();

          if (hit === null) second.reject(new Error("offline"));
          else
            second.resolve(
              hit ? { artifactId: "their-folder", kind: "spec" } : null,
            );
          await settled();

          if (hit === true) {
            expect(spies.navigate).toHaveBeenCalledOnce();
            expect(spies.navigate.mock.calls[0][0]).toMatchObject({
              kind: "open-epic",
              epicId: "epic-other-task",
              focus: { focusArtifactId: "their-folder" },
            });
            expect(spies.toast).not.toHaveBeenCalled();
          } else {
            expect(spies.navigate).not.toHaveBeenCalled();
            expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
              "Couldn't open link",
            );
          }
          expect(spies.openTile).not.toHaveBeenCalled();
          expect(spies.probes.calls).toEqual([]);
        },
      );

      it("replaces the click before though the chat's computer has no client left to ask", async () => {
        const first =
          Promise.withResolvers<ResolveArtifactByPathResult | null>();
        spies.legacyResolve.mockReturnValueOnce(first.promise);
        const view = await mountChat(chatProps([PLAIN_ROOT]));
        holdIndex();
        clickNamed("Open theirs");

        workspace.state.hasClient = false;
        view.rerender(ui(chatProps([PLAIN_ROOT])));
        clickNamed("Open their folder");
        first.resolve({ artifactId: "their-spec", kind: "spec" });
        await settled();

        expect(spies.navigate).not.toHaveBeenCalled();
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Couldn't open link",
        );
      });

      it.each(
        [
          { path: "an artifact's file", label: "Open theirs" },
          { path: "an artifact's folder", label: "Open their folder" },
        ].flatMap((link) => [
          { ...link, index: "confirmed throughout", held: false },
          { ...link, index: "held after the press", held: true },
        ]),
      )(
        "reports a miss of $path once, reading nothing in the chat's folder that holds it, with this task's index $index",
        async ({ label, held }) => {
          const missed = Promise.withResolvers<null>();
          spies.legacyResolve.mockReturnValueOnce(missed.promise);
          await mountChat(chatProps([TASKS_HOME]));
          clickNamed(label);

          if (held) holdIndex();
          expect(spies.toast).not.toHaveBeenCalled();
          missed.resolve(null);
          await settled();

          expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
            "Couldn't open link",
          );
          expect(spies.openTile).not.toHaveBeenCalled();
          expect(spies.probes.calls).toEqual([]);
          expect(rig.questions.allRequests()).toEqual([]);
          expect(spies.legacyResolve).toHaveBeenCalledOnce();
        },
      );
    });

    it("reports a click as it takes the click's index answer, and opens nothing, raw or artifact, once it ends", async () => {
      answerWith(artifactAt("known-spec"));
      const held = rig.questions.holdNext("resolvePaths");
      await mountChat(chatProps([ARTIFACT_ROOT]));
      clickLink();
      await settleProbe(ARTIFACT_PROBE, true);
      await waitFor(() => {
        expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
      });

      holdIndex();
      const atHold = spies.toast.mock.calls.length;
      held.release({
        kind: "answer",
        paths: [{ path: LOGICAL_PATH, resolved: { result: "notFound" } }],
      });
      await endHold();
      await settled();

      expectReportedOnce(atHold);
      expect(rig.questions.allRequests()).toEqual([indexAsk()]);
    });

    it("says nothing to a click whose pane was hidden before it", async () => {
      answerWith(artifactAt("known-spec"));
      const view = await mountChat(chatProps([ARTIFACT_ROOT]));
      clickLink();
      await waitFor(() => {
        expect(spies.probes.calls).toEqual([ARTIFACT_PROBE]);
      });

      view.rerender(ui({ ...chatProps([ARTIFACT_ROOT]), visible: false }));
      holdIndex();
      await endHold();
      await settleProbe(ARTIFACT_PROBE, true);
      await settled();

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();
    });
  });

  describe("the view changes while the click is in flight", () => {
    it.each([
      {
        name: "the chat's tab changes",
        changed: { ...chatProps([ARTIFACT_ROOT]), tabId: OTHER_TAB_ID },
      },
      {
        name: "the pane is hidden while the chat stays mounted",
        changed: { ...chatProps([ARTIFACT_ROOT]), visible: false },
      },
    ])(
      "opens nothing from a held index answer once $name, and opens a fresh click once the view is back",
      async ({ changed }) => {
        answerWith(artifactAt("known-spec"));
        const held = rig.questions.holdNext("resolvePaths");
        const view = await mountChat(chatProps([ARTIFACT_ROOT]));

        clickLink();
        await settleProbe(ARTIFACT_PROBE, true);
        await waitFor(() => {
          expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
        });
        view.rerender(ui(changed));
        await act(async () => {
          held.release({
            kind: "answer",
            paths: [{ path: LOGICAL_PATH, resolved: artifactAt("known-spec") }],
          });
          await waitFor(() => {
            expect(rig.queryClient.isFetching()).toBe(0);
          });
        });

        expect(spies.openTile).not.toHaveBeenCalled();
        expect(spies.toast).not.toHaveBeenCalled();

        view.rerender(ui(chatProps([ARTIFACT_ROOT])));
        spies.probes.pending.delete(ARTIFACT_PROBE);
        clickLink();
        await settleProbe(ARTIFACT_PROBE, true);

        await waitFor(() => {
          expect(spies.openTile).toHaveBeenCalledTimes(1);
        });
        expect(openedNode()).toMatchObject({ id: "known-spec" });
      },
    );
  });
});
