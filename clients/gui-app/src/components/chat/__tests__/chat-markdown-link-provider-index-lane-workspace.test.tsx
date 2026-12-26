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
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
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
const FILE_PATH = "tickets/known/index.md";
// The exact proven file is what the index is asked about.
const LOGICAL_PATH = FILE_PATH;
const OTHER_FILE_PATH = "tickets/other/index.md";
const ARTIFACT_PROBE = `${ARTIFACT_ROOT}|${FILE_PATH}`;
const PLAIN_PROBE = `${PLAIN_ROOT}|${FILE_PATH}`;
const OTHER_PROBE = `${ARTIFACT_ROOT}|${OTHER_FILE_PATH}`;

const workspace = vi.hoisted(() => {
  const state: { row: HostDirectoryEntry | null } = { row: null };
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
    pending: new Map<string, (exists: boolean) => void>(),
  },
  legacyResolve: vi.fn<() => Promise<ResolveArtifactByPathResult | null>>(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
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
  useTabHostClient: () => workspace.client,
}));
vi.mock("@/lib/host/probe-workspace-file-exists", () => ({
  fetchWorkspaceFileExists: (args: {
    readonly workspacePath: string;
    readonly filePath: string;
  }) => {
    const key = `${args.workspacePath}|${args.filePath}`;
    spies.probes.calls.push(key);
    return new Promise<boolean>((resolve) => {
      spies.probes.pending.set(key, resolve);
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
              <LinkButton link={ESCAPING_LINK} label="Open escaping" />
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
  spies.reveal.mockClear();
  spies.legacyResolve.mockReset();
  spies.probes.calls = [];
  spies.probes.pending.clear();
  workspace.client.request.mockReset();
  scope.current = CHAT_SCOPE;
  setWorkspaceEndpoint(true);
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

  it("opens nothing, and reports nothing, when the workspace computer loses its endpoint while the held index answer settles notFound, though the task's index stays confirmed", async () => {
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

    expect(spies.toast).not.toHaveBeenCalled();
    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.reveal).not.toHaveBeenCalled();
  });

  it("opens nothing from a held index answer once the bound workspace roots are replaced and restored under the same tab and task, and opens a fresh click", async () => {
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
    expect(spies.toast).not.toHaveBeenCalled();

    spies.probes.pending.delete(ARTIFACT_PROBE);
    clickLink();
    await settleProbe(ARTIFACT_PROBE, true);

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(openedNode()).toMatchObject({ id: "known-spec" });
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

  describe("a hold of the index while the click is in flight", () => {
    const KNOWN = entryOf("known-spec", { kind: "spec", title: "Known spec" });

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
      act(() => {
        rig.lane.setIndexConfirmed(true);
      });
      await confirmedSession();
    }

    /** Clicks in a hold, up to the ask of where the path leads. */
    async function clickInHold(): Promise<{
      readonly view: RenderResult;
      readonly answerPath: () => Promise<void>;
    }> {
      rig.lane.upsert([KNOWN]);
      const view = await mountChat(chatProps([ARTIFACT_ROOT]));
      holdIndex();
      const asked = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<ResolveArtifactByPathResult>();
      spies.legacyResolve.mockImplementationOnce(() => {
        asked.resolve();
        return answer.promise;
      });
      clickLink();
      await settleProbe(ARTIFACT_PROBE, true);
      await asked.promise;
      return {
        view,
        answerPath: () =>
          act(async () => {
            answer.resolve({ artifactId: "known-spec", kind: "spec" });
            await answer.promise;
          }),
      };
    }

    it("opens a click made in the hold, though its path is answered only after the hold has ended", async () => {
      const { answerPath } = await clickInHold();

      await endHold();
      await answerPath();

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "known-spec", type: "spec" });
      expect(spies.toast).not.toHaveBeenCalled();
    });

    it("reports a click made in the hold once another authority serves the task", async () => {
      const { answerPath } = await clickInHold();

      await replaceAuthority();
      await answerPath();

      await waitFor(() => {
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Couldn't open link",
        );
      });
      expect(spies.openTile).not.toHaveBeenCalled();
    });

    it("drops a click made in the hold once its pane is hidden", async () => {
      const { view, answerPath } = await clickInHold();

      view.rerender(ui({ ...chatProps([ARTIFACT_ROOT]), visible: false }));
      await endHold();
      await answerPath();
      await settled();

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();
    });

    it("reports a click made in the hold as its path is answered in the hold, and opens nothing once it ends", async () => {
      const { answerPath } = await clickInHold();

      await answerPath();

      await waitFor(() => {
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Couldn't open link",
        );
      });
      await endHold();
      await settled();
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).toHaveBeenCalledTimes(1);
    });

    it("asks once, under the new confirmation, when the hold comes and goes while the workspace probe is out", async () => {
      answerWith(artifactAt("known-spec"));
      await mountChat(chatProps([ARTIFACT_ROOT]));

      clickLink();
      await waitFor(() => {
        expect(spies.probes.calls).toEqual([ARTIFACT_PROBE]);
      });
      holdIndex();
      await endHold();
      expect(rig.questions.allRequests()).toEqual([]);
      await settleProbe(ARTIFACT_PROBE, true);

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "known-spec" });
      expect(rig.questions.allRequests()).toEqual([indexAsk()]);
      expect(spies.toast).not.toHaveBeenCalled();
    });

    it("reports a click as the hold takes its index answer, and opens nothing, raw or artifact, once it ends", async () => {
      answerWith(artifactAt("known-spec"));
      const held = rig.questions.holdNext("resolvePaths");
      await mountChat(chatProps([ARTIFACT_ROOT]));
      clickLink();
      await settleProbe(ARTIFACT_PROBE, true);
      await waitFor(() => {
        expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
      });

      holdIndex();

      await waitFor(() => {
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Couldn't open link",
        );
      });
      held.release({
        kind: "answer",
        paths: [{ path: LOGICAL_PATH, resolved: { result: "notFound" } }],
      });
      await endHold();
      await settled();
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.reveal).not.toHaveBeenCalled();
      expect(spies.toast).toHaveBeenCalledTimes(1);
      expect(rig.questions.allRequests()).toEqual([indexAsk()]);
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
