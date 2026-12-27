/**
 * A relative link in a markdown artifact under the real `useArtifactLinkOpener`,
 * on a task read through the index lane. The artifact's own folder is asked of
 * `epic.index.resolvePaths` on the computer serving the task, raced in order
 * against the workspace candidates; the legacy `epic.resolveArtifactByPath`
 * is never asked. The artifact's own place is read from its pin on the lane.
 * Only the workspace reads and the tab's source chain (its host, client and
 * worktrees) are mocked.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { EpicIndexResolvedPath } from "@traycer/protocol/host/epic/index-questions";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { OpenableArtifactLink } from "@/editor-core";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import type { EpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { LinkClickEvent } from "@/lib/links/open-link";
import {
  holdFirstStanding,
  type FirstIndexStanding,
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
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  ArtifactIndexSessionContext,
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  readArtifactPin,
  useArtifactPinOn,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import { indexSessionOnLane } from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import { laneStatusSnapshot } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useArtifactLinkOpener } from "../use-artifact-link-opener";

const EPIC_ID = "epic-opener-link";
const OTHER_EPIC_ID = "epic-opener-link-other";
const TAB_ID = "tab-opener-link";
const OTHER_TAB_ID = "tab-opener-link-other";
const TAB_HOST_ID = "host-tab-workspace";
const WORKSPACE_HOST_ID = TAB_HOST_ID;
const SELF_FOLDER = "root-artifact";
const FOLDER_PATH = `${SELF_FOLDER}/child`;
const LINK_PATH = "child/";
const PROBE_A = "/work/a|child/index.md";
const PROBE_B = "/work/b|child/index.md";

const CLICK: LinkClickEvent = {
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  button: 0,
};

const LINK: OpenableArtifactLink = {
  kind: "file",
  path: LINK_PATH,
  line: null,
  col: null,
};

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
  navigate: vi.fn<(intent: unknown) => void>(),
  openTile: vi.fn<EpicTileNavigation["openTile"]>(() => null),
  openUrl: vi.fn<(url: string) => Promise<void>>(() => Promise.resolve()),
  // Whether an earlier external link is still on its way out.
  urlOpenPending: { current: false },
  // Each walk of the projection for an artifact's folder chain.
  projectionWalks: vi.fn<() => void>(),
  toast: vi.fn<(message: string) => void>(),
  hostClient: null as HostClient<import("@/lib/host").HostRpcRegistry> | null,
  // The tab's own source chain: its host and client (`null` is a tab with no
  // workspace client), and the worktrees it would probe.
  tabHostId: { current: null as string | null },
  tabClientAvailable: { current: false },
  worktrees: vi.fn<
    () => {
      // `undefined` until the task's worktrees have loaded.
      data:
        | { rows: { runningDir: string; disabledReason: null }[] }
        | undefined;
      isError: boolean;
    }
  >(),
  // Workspace probes answer when the test settles them.
  probes: {
    calls: [] as string[],
    pending: new Map<string, (exists: boolean) => void>(),
  },
  legacy: {
    resolveArtifactByPath:
      vi.fn<
        (args: {
          readonly filePath: string;
        }) => Promise<ResolveArtifactByPathResult | null>
      >(),
    openProjectedSidebarNode: vi.fn<() => () => void>(),
  },
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: spies.openTile }),
}));
vi.mock("sonner", () => ({ toast: (message: string) => spies.toast(message) }));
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
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(() => Promise.resolve()),
  useOpenLinkWithPending: () => ({
    isPending: spies.urlOpenPending.current,
    openLink: spies.openUrl,
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => spies.hostClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
// The fake requester is addressed to the shared local entry; the session's
// serving host must be that same id, as the app checks.
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", async () => ({
  ...(await vi.importActual<
    typeof import("@/components/epic-canvas/hooks/use-tab-host-id")
  >("@/components/epic-canvas/hooks/use-tab-host-id")),
  useTabHostId: () => spies.tabHostId.current,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () =>
    spies.tabClientAvailable.current ? workspace.client : null,
}));
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpicForClient: spies.worktrees,
}));
vi.mock("@/lib/artifacts/artifact-folder-chain", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/artifacts/artifact-folder-chain")
    >();
  return {
    ...actual,
    artifactFolderChain: (
      ...args: Parameters<typeof actual.artifactFolderChain>
    ) => {
      spies.projectionWalks();
      return actual.artifactFolderChain(...args);
    },
  };
});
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
  fetchResolveArtifactByPath: spies.legacy.resolveArtifactByPath,
}));
vi.mock("@/components/epic-canvas/sidebar/open-projected-sidebar-node", () => ({
  openProjectedSidebarNodeInTabWhenAvailable:
    spies.legacy.openProjectedSidebarNode,
}));

let rig: IndexLaneRig;

/** The mounted opener, kept current by an effect. */
const opener: {
  open: ((link: OpenableArtifactLink, event: LinkClickEvent) => void) | null;
} = { open: null };

/** Whether the tile may navigate now, as the body's own check says. */
const navigable = { current: true };

interface ViewProps {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly visible: boolean;
}

const FIRST_VIEW: ViewProps = {
  epicId: EPIC_ID,
  viewTabId: TAB_ID,
  visible: true,
};

function Harness(props: ViewProps): ReactNode {
  const { openLink } = useArtifactLinkOpener({
    epicId: props.epicId,
    artifactId: "artifact-self",
    viewTabId: props.viewTabId,
    canNavigate: () => navigable.current,
  });
  useEffect(() => {
    opener.open = openLink;
  });
  return null;
}

/** The artifact mounts only under an open task session, as in the app. */
function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

/** The index session a case swaps in under the artifact, in place of the task's own. */
const replacement: { session: ArtifactIndexSession | null } = { session: null };

function SessionOverride(props: { readonly children: ReactNode }): ReactNode {
  const own = useArtifactIndexSession();
  return (
    <ArtifactIndexSessionContext value={replacement.session ?? own}>
      {props.children}
    </ArtifactIndexSessionContext>
  );
}

function ui(props: ViewProps): ReactNode {
  return (
    <WhenSessionOpen>
      <SessionOverride>
        <PaneVisibilityContext value={props.visible}>
          <Harness {...props} />
        </PaneVisibilityContext>
      </SessionOverride>
    </WhenSessionOpen>
  );
}

/** The artifact's tab, which holds its pin through a hold as well. */
function ArtifactTab(): ReactNode {
  useArtifactPinOn(useArtifactIndexDisplaySession(), SOURCE_ID, "row");
  return null;
}

/** The same view with the artifact not mounted yet, so its pin is asked later. */
function uiBeforeArtifact(): ReactNode {
  return <WhenSessionOpen>{null}</WhenSessionOpen>;
}

function servingHostId(): string | null {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  return handle === null ? null : getEpicSessionHandleHostId(handle);
}

const SOURCE_ID = "artifact-self";

/** The task's own index session, once the app has opened it. */
function taskSession(): ArtifactIndexSession {
  const session = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
  if (session === null) throw new Error("the task has no index session");
  return session;
}

/** The source artifact's pin on `session` has an answer. */
async function sourceAnswered(session: ArtifactIndexSession): Promise<void> {
  await waitFor(() => {
    expect(readArtifactPin(session, SOURCE_ID, "row").state).not.toBe(
      "pending",
    );
  });
}

/** The source's row on `session` sits under `parentId` (its first ancestor's id), titled `title`. */
async function sourceMovedTo(
  session: ArtifactIndexSession,
  parentId: string,
  title: string,
): Promise<void> {
  await waitFor(() => {
    const pin = readArtifactPin(session, SOURCE_ID, "row");
    if (pin.state !== "live") throw new Error("the source is not answered");
    const first = pin.row.ancestors.at(0);
    expect(first?.step === "artifact" ? first.id : null).toBe(parentId);
    expect(pin.row.artifact.title).toBe(title);
  });
}

/** The source artifact as the fake lane holds it: a folder-layout spec. */
function sourceEntry(
  fields: Partial<{
    readonly parentId: string | null;
    readonly relativePath: string | null;
    readonly folderName: string;
    readonly layout: "folder" | "file";
    readonly title: string;
  }>,
): FakeIndexEntry {
  const base = entryOf(SOURCE_ID, {
    parentId: fields.parentId ?? null,
    relativePath: fields.relativePath ?? null,
    title: fields.title ?? SOURCE_ID,
  });
  return {
    ...base,
    artifact: {
      ...base.artifact,
      folderName: fields.folderName ?? SELF_FOLDER,
      layout: fields.layout ?? "folder",
    },
  };
}

function sourceEntryTitled(
  entry: FakeIndexEntry,
  title: string,
): FakeIndexEntry {
  return { ...entry, artifact: { ...entry.artifact, title } };
}

function folderEntry(id: string): FakeIndexEntry {
  const base = entryOf(id, {});
  return { ...base, artifact: { ...base.artifact, layout: "folder" } };
}

async function confirmedIndex(): Promise<string> {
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

/** The task's index is confirmed, and the source's pin is answered. */
async function confirmedSession(): Promise<string> {
  const confirmation = await confirmedIndex();
  await sourceAnswered(taskSession());
  return confirmation;
}

async function mountView(view: ViewProps) {
  const rendered = render(ui(view), { wrapper: rig.Wrapper });
  await confirmedSession();
  await waitFor(() => {
    expect(opener.open).not.toBeNull();
  });
  return rendered;
}

function click(): void {
  if (opener.open === null) throw new Error("the opener never rendered");
  opener.open(LINK, CLICK);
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

const ROOTED = `epics/${EPIC_ID}/artifacts/some-spec/index.md`;

// Links that name another task's artifact by their own path.
const THEIRS = "epics/epic-other-task/artifacts/their-spec/index.md";
const THEIR_FOLDER = "epics/epic-other-task/artifacts/their-folder/";

const OTHER_LINK_ITEM: OpenableArtifactLink = {
  kind: "file",
  path: "other/",
  line: null,
  col: null,
};
const OTHER_FOLDER_PATH = `${SELF_FOLDER}/other`;
const OTHER_PROBE_A = "/work/a|other/index.md";

/** The workspace computer's row, with or without its RPC address. */
function setWorkspaceEndpoint(present: boolean): void {
  workspace.state.row = {
    ...mockLocalHostEntry,
    hostId: WORKSPACE_HOST_ID,
    websocketUrl: present ? mockLocalHostEntry.websocketUrl : null,
  };
}

function clickOther(): void {
  if (opener.open === null) throw new Error("the opener never rendered");
  opener.open(OTHER_LINK_ITEM, CLICK);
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

function folderAsk(): unknown {
  return { epicId: EPIC_ID, paths: [FOLDER_PATH] };
}

/** Settles one workspace candidate once the opener has probed it. */
async function settleProbe(key: string, exists: boolean): Promise<void> {
  await waitFor(() => {
    expect(spies.probes.pending.has(key)).toBe(true);
  });
  spies.probes.pending.get(key)?.(exists);
}

async function requestsSeen(count: number): Promise<void> {
  await waitFor(() => {
    expect(rig.questions.requests("resolvePaths")).toHaveLength(count);
  });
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

function expectNoLegacyAsk(): void {
  expect(spies.legacy.resolveArtifactByPath).not.toHaveBeenCalled();
  expect(spies.legacy.openProjectedSidebarNode).not.toHaveBeenCalled();
  expect(workspace.client.request).not.toHaveBeenCalled();
}

beforeEach(() => {
  window.localStorage.clear();
  opener.open = null;
  navigable.current = true;
  spies.openTile.mockClear();
  spies.toast.mockClear();
  spies.navigate.mockClear();
  spies.tabHostId.current = TAB_HOST_ID;
  spies.tabClientAvailable.current = true;
  workspace.client.request.mockReset();
  setWorkspaceEndpoint(true);
  spies.probes.calls = [];
  spies.probes.pending.clear();
  for (const spy of Object.values(spies.legacy)) spy.mockReset();
  spies.worktrees.mockReset();
  spies.worktrees.mockReturnValue({
    data: {
      rows: [
        { runningDir: "/work/a", disabledReason: null },
        { runningDir: "/work/b", disabledReason: null },
      ],
    },
    isError: false,
  });
  spies.openUrl.mockClear();
  spies.urlOpenPending.current = false;
  spies.projectionWalks.mockClear();
  replacement.session = null;
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  rig.lane.upsert([sourceEntry({})]);
  spies.hostClient = rig.questions.hostClient;
});

afterEach(() => {
  cleanup();
  replacement.session?.dispose();
  replacement.session = null;
  disposeIndexLaneRig();
  spies.hostClient = null;
});

describe("a relative link in a markdown artifact, on a task read through the index lane", () => {
  it("opens the own folder's stable ID on the serving computer with an empty projection and no workspace client, with no legacy ask", async () => {
    spies.tabHostId.current = null;
    spies.tabClientAvailable.current = false;
    answerWith(artifactAt("child-spec"));
    await mountView(FIRST_VIEW);

    click();

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(openedNode()).toMatchObject({
      id: "child-spec",
      type: "spec",
      hostId: servingHostId(),
    });
    expect(rig.questions.allRequests()).toEqual([folderAsk()]);
    expect(spies.probes.calls).toEqual([]);
    expect(spies.toast).not.toHaveBeenCalled();
    expectNoLegacyAsk();
  });

  it("prefers the own folder to a workspace file that exists, and waits on the folder though a workspace probe settled first", async () => {
    answerWith(artifactAt("child-spec"));
    const held = rig.questions.holdNext("resolvePaths");
    await mountView(FIRST_VIEW);

    click();
    await requestsSeen(1);
    await settleProbe(PROBE_A, true);
    expect(spies.openTile).not.toHaveBeenCalled();

    held.release({
      kind: "answer",
      paths: [{ path: FOLDER_PATH, resolved: artifactAt("child-spec") }],
    });

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(openedNode()).toMatchObject({
      id: "child-spec",
      hostId: servingHostId(),
    });
    expectNoLegacyAsk();
  });

  it.each([
    {
      name: "a folder the index confirms absent",
      answer: () => answerWith({ result: "notFound" }),
    },
    {
      name: "a folder the index has not opened",
      answer: () =>
        rig.questions.answer("resolvePaths", {
          kind: "unavailable",
          reason: "notOpen",
        }),
    },
  ])(
    "opens the first workspace candidate that exists after $name, keeping the candidates' order",
    async ({ answer }) => {
      answer();
      await mountView(FIRST_VIEW);

      click();
      // The later candidate settles first; the earlier one outranks it.
      await settleProbe(PROBE_B, true);
      await settled();
      expect(spies.openTile).not.toHaveBeenCalled();
      await settleProbe(PROBE_A, false);

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({
        hostId: TAB_HOST_ID,
        workspacePath: "/work/b",
        filePath: "child/index.md",
      });
      expect(spies.probes.calls).toEqual([PROBE_A, PROBE_B]);
      expect(rig.questions.allRequests()).toEqual([folderAsk()]);
      expect(spies.toast).not.toHaveBeenCalled();
      expectNoLegacyAsk();
    },
  );

  it("reports the link when neither the folder nor a workspace candidate exists", async () => {
    answerWith({ result: "notFound" });
    await mountView(FIRST_VIEW);

    click();
    await settleProbe(PROBE_A, false);
    await settleProbe(PROBE_B, false);

    await waitFor(() => {
      expect(spies.toast).toHaveBeenCalledTimes(1);
    });
    expect(spies.toast).toHaveBeenCalledWith("Couldn't open link");
    expect(spies.openTile).not.toHaveBeenCalled();
    expectNoLegacyAsk();
  });

  describe("the workspace computer loses its endpoint while the click is in flight", () => {
    it("reports a click once, and opens nothing, for a workspace file proven after the endpoint is gone, following a folder miss", async () => {
      answerWith({ result: "notFound" });
      await mountView(FIRST_VIEW);

      click();
      await requestsSeen(1);
      await settled();
      act(() => {
        setWorkspaceEndpoint(false);
      });
      await settleProbe(PROBE_A, true);
      await settled();

      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
      expect(spies.openTile).not.toHaveBeenCalled();
      expectNoLegacyAsk();
    });

    it("still opens the own folder the index proves, though the workspace computer is gone", async () => {
      answerWith(artifactAt("child-spec"));
      const held = rig.questions.holdNext("resolvePaths");
      await mountView(FIRST_VIEW);

      click();
      await requestsSeen(1);
      await settleProbe(PROBE_A, true);
      act(() => {
        setWorkspaceEndpoint(false);
      });
      held.release({
        kind: "answer",
        paths: [{ path: FOLDER_PATH, resolved: artifactAt("child-spec") }],
      });

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({
        id: "child-spec",
        hostId: servingHostId(),
      });
      expectNoLegacyAsk();
    });
  });

  describe("latest click wins", () => {
    it("opens only the second click's folder when the first's destination is still held", async () => {
      answerPaths({
        [FOLDER_PATH]: artifactAt("child-spec"),
        [OTHER_FOLDER_PATH]: artifactAt("other-spec"),
      });
      const held = rig.questions.holdNext("resolvePaths");
      await mountView(FIRST_VIEW);

      click();
      await requestsSeen(1);
      clickOther();
      held.release({
        kind: "answer",
        paths: [{ path: FOLDER_PATH, resolved: artifactAt("child-spec") }],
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
      expectNoLegacyAsk();
    });

    it("opens only the second click's workspace file when the first's probe settles after it", async () => {
      answerPaths({});
      await mountView(FIRST_VIEW);

      click();
      await requestsSeen(1);
      await settled();
      clickOther();
      await settleProbe(OTHER_PROBE_A, true);
      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      await settleProbe(PROBE_A, true);
      await settled();

      expect(spies.openTile).toHaveBeenCalledTimes(1);
      expect(openedNode()).toMatchObject({
        hostId: TAB_HOST_ID,
        workspacePath: "/work/a",
        filePath: "other/index.md",
      });
      expect(spies.toast).not.toHaveBeenCalled();
      expectNoLegacyAsk();
    });
  });

  describe("authority retired while the click is in flight", () => {
    it("reports a click as a hold takes its destination, though a workspace probe is still out, and opens only a fresh click once the hold ends", async () => {
      answerWith(artifactAt("child-spec"));
      const held = rig.questions.holdNext("resolvePaths");
      await mountView(FIRST_VIEW);

      click();
      await requestsSeen(1);
      act(() => {
        rig.lane.setIndexConfirmed(false);
      });

      await waitFor(() => {
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Couldn't open link",
        );
      });
      held.release({
        kind: "answer",
        paths: [{ path: FOLDER_PATH, resolved: artifactAt("child-spec") }],
      });
      act(() => {
        rig.lane.setIndexConfirmed(true);
      });
      await confirmedSession();
      await settleProbe(PROBE_A, true);
      await settled();
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).toHaveBeenCalledTimes(1);

      click();

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "child-spec" });
    });

    it("reports a click whose folder missed as a hold takes its workspace probe, and opens a fresh click once the hold ends", async () => {
      answerWith({ result: "notFound" });
      await mountView(FIRST_VIEW);

      click();
      await requestsSeen(1);
      await settled();
      act(() => {
        rig.lane.setIndexConfirmed(false);
      });
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
      act(() => {
        rig.lane.setIndexConfirmed(true);
      });
      await confirmedSession();
      await settleProbe(PROBE_A, true);

      await settled();
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).toHaveBeenCalledTimes(1);

      answerWith(artifactAt("child-spec"));
      click();

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "child-spec" });
    });

    it.each([
      {
        name: "the committed tab changes",
        changed: { ...FIRST_VIEW, viewTabId: OTHER_TAB_ID },
      },
      {
        name: "the committed task changes",
        changed: { ...FIRST_VIEW, epicId: OTHER_EPIC_ID },
      },
      {
        name: "the pane is hidden while the artifact stays mounted",
        changed: { ...FIRST_VIEW, visible: false },
      },
    ])(
      "opens nothing from a held destination once $name, and opens a fresh click once the view is back",
      async ({ changed }) => {
        answerWith(artifactAt("child-spec"));
        const held = rig.questions.holdNext("resolvePaths");
        const view = await mountView(FIRST_VIEW);

        click();
        await requestsSeen(1);
        view.rerender(ui(changed));
        await act(async () => {
          held.release({
            kind: "answer",
            paths: [{ path: FOLDER_PATH, resolved: artifactAt("child-spec") }],
          });
          await waitFor(() => {
            expect(rig.queryClient.isFetching()).toBe(0);
          });
        });

        expect(spies.openTile).not.toHaveBeenCalled();
        expect(spies.toast).not.toHaveBeenCalled();

        view.rerender(ui(FIRST_VIEW));
        click();

        await waitFor(() => {
          expect(spies.openTile).toHaveBeenCalledTimes(1);
        });
        expect(openedNode()).toMatchObject({ id: "child-spec" });
        expectNoLegacyAsk();
      },
    );

    it.each([
      { link: "relative", path: "./child/", navigates: true },
      { link: "relative", path: "./child/", navigates: false },
      { link: "artifact", path: ROOTED, navigates: true },
      { link: "artifact", path: ROOTED, navigates: false },
      { link: "absolute file", path: "/work/a/notes.md", navigates: true },
      { link: "absolute file", path: "/work/a/notes.md", navigates: false },
    ])(
      "reports a click on a $link link made in a hold at once, and asks and probes nothing, with the tile's navigation $navigates",
      async ({ path, navigates }) => {
        answerWith(artifactAt("child-spec"));
        await mountView(FIRST_VIEW);
        act(() => {
          rig.lane.setIndexConfirmed(false);
        });
        navigable.current = navigates;

        clickPath(path);
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Couldn't open link",
        );
        act(() => {
          rig.lane.setIndexConfirmed(true);
        });
        await confirmedSession();
        await settled();

        expect(spies.openTile).not.toHaveBeenCalled();
        expect(spies.toast).toHaveBeenCalledTimes(1);
        expect(rig.questions.allRequests()).toEqual([]);
        expect(spies.probes.calls).toEqual([]);
        expectNoLegacyAsk();
      },
    );

    it.each([
      { reply: "a hit", hit: true },
      { reply: "a miss", hit: false },
      { reply: "an error", hit: null },
    ])(
      "goes on in a hold, in which the tile refuses its own links, with a link that names another task's artifact, replaces the click before, and ends with its own answer from $reply",
      async ({ hit }) => {
        const first =
          Promise.withResolvers<ResolveArtifactByPathResult | null>();
        const second =
          Promise.withResolvers<ResolveArtifactByPathResult | null>();
        spies.legacy.resolveArtifactByPath
          .mockReturnValueOnce(first.promise)
          .mockReturnValueOnce(second.promise);
        await mountView(FIRST_VIEW);
        act(() => {
          rig.lane.setIndexConfirmed(false);
        });
        navigable.current = false;

        clickPath(THEIRS);
        clickPath(THEIR_FOLDER);
        expect(spies.toast).not.toHaveBeenCalled();
        expect(
          spies.legacy.resolveArtifactByPath.mock.calls.map(
            ([args]) => args.filePath,
          ),
        ).toEqual([THEIRS, THEIR_FOLDER]);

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

    it.each([
      { path: THEIRS, link: "an artifact's file" },
      { path: THEIR_FOLDER, link: "an artifact's folder" },
    ])(
      "reports a miss of $link of another task once, with the index confirmed, reading nothing in the worktrees that hold it",
      async ({ path }) => {
        spies.legacy.resolveArtifactByPath.mockResolvedValue(null);
        await mountView(FIRST_VIEW);

        clickPath(path);
        await settled();

        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Couldn't open link",
        );
        expect(spies.openTile).not.toHaveBeenCalled();
        expect(spies.probes.calls).toEqual([]);
        expect(rig.questions.allRequests()).toEqual([]);
        expect(spies.legacy.resolveArtifactByPath).toHaveBeenCalledOnce();
      },
    );

    it("opens another task's artifact in a hold without waiting for the task's worktrees", async () => {
      spies.worktrees.mockReturnValue({ data: undefined, isError: false });
      spies.legacy.resolveArtifactByPath.mockResolvedValue({
        artifactId: "their-spec",
        kind: "spec",
      });
      await mountView(FIRST_VIEW);
      act(() => {
        rig.lane.setIndexConfirmed(false);
      });
      navigable.current = false;

      clickPath(THEIRS);
      await settled();

      expect(spies.navigate).toHaveBeenCalledOnce();
      expect(spies.navigate.mock.calls[0][0]).toMatchObject({
        epicId: "epic-other-task",
        focus: { focusArtifactId: "their-spec" },
      });
      expect(spies.toast).not.toHaveBeenCalled();
    });

    describe("a link that names another task's artifact, in a tile whose own task or artifact is over", () => {
      const loseAccess = (): void =>
        rig.task().statusCallbacks().onTransition(
          {
            kind: "permissionChanged",
            hasBinaryPayload: false,
            authorityEpoch: "epoch-1",
            securityEpoch: 1,
            permissionRole: null,
          },
          true,
        );
      const deleteTask = (): void =>
        rig
          .task()
          .statusCallbacks()
          .onSnapshot(
            laneStatusSnapshot({
              authorityEpoch: "epoch-1",
              permissionRole: null,
              deletion: {
                state: "deleted",
                attribution: {
                  deletedByDisplayName: "Dana",
                  deletedByTraycerUserId: "user-dana",
                },
              },
              chatMigrationGeneration: null,
            }),
            true,
          );
      const deleteArtifact = async (): Promise<void> => {
        rig.lane.remove([markerOf(SOURCE_ID)]);
        await waitFor(() => {
          const pin = readArtifactPin(taskSession(), SOURCE_ID, "row");
          expect(pin.state).toBe("deleted");
        });
      };

      const mountInTab = async (): Promise<void> => {
        render(
          <>
            {ui(FIRST_VIEW)}
            <WhenSessionOpen>
              <ArtifactTab />
            </WhenSessionOpen>
          </>,
          { wrapper: rig.Wrapper },
        );
        await confirmedSession();
      };

      const endSession = (): void => {
        const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
        handle?.store.setState({ writeSessionEnded: true });
      };
      const REPORTED = [["Couldn't open link"]];

      it.each<{
        readonly over: string;
        readonly end: () => void | Promise<void>;
        readonly says: readonly (readonly string[])[];
      }>([
        {
          over: "the task's session has ended",
          end: endSession,
          says: REPORTED,
        },
        {
          over: "the artifact is deleted",
          end: deleteArtifact,
          says: REPORTED,
        },
        // These also end the task's paged mode, and the tile alone refuses.
        { over: "the person has lost the task", end: loseAccess, says: [] },
        { over: "the task is deleted", end: deleteTask, says: [] },
        {
          over: "the task is closed",
          end: () => __getOpenEpicRegistryForTests().disposeAll(),
          says: [],
        },
      ])("opens and asks nothing, where $over", async ({ end, says }) => {
        spies.legacy.resolveArtifactByPath.mockResolvedValue({
          artifactId: "their-spec",
          kind: "spec",
        });
        await mountInTab();
        await act(async () => {
          await end();
        });
        navigable.current = false;

        clickPath(THEIRS);
        await settled();

        expect(spies.toast.mock.calls).toEqual(says);
        expect(spies.legacy.resolveArtifactByPath).not.toHaveBeenCalled();
        expect(spies.navigate).not.toHaveBeenCalled();
      });

      it.each<{
        readonly when: string;
        readonly after: () => void | Promise<void>;
      }>([
        {
          when: "in a hold",
          after: () => rig.lane.setIndexConfirmed(false),
        },
        {
          when: "with the index's connection lost",
          after: () => rig.lane.session.drop(),
        },
        {
          when: "once a hold has ended and the artifact is not answered again",
          after: async () => {
            rig.lane.setIndexConfirmed(false);
            rig.lane.mode = "queued";
            rig.lane.setIndexConfirmed(true);
            await confirmedIndex();
            expect(readArtifactPin(taskSession(), SOURCE_ID, "row").state).toBe(
              "deleted",
            );
            expect(taskSession().pinAnswerConfirmed(SOURCE_ID)).toBe(false);
          },
        },
      ])(
        "still opens $when, though the artifact was deleted before it",
        async ({ after }) => {
          spies.legacy.resolveArtifactByPath.mockResolvedValue({
            artifactId: "their-spec",
            kind: "spec",
          });
          await mountInTab();
          await act(async () => {
            await deleteArtifact();
          });
          await act(async () => {
            await after();
          });
          navigable.current = false;

          clickPath(THEIRS);
          await settled();

          expect(spies.navigate).toHaveBeenCalledOnce();
          expect(spies.toast).not.toHaveBeenCalled();
        },
      );

      it("still opens from an artifact the index does not know yet, as one just created", async () => {
        spies.legacy.resolveArtifactByPath.mockResolvedValue({
          artifactId: "their-spec",
          kind: "spec",
        });
        rig.lane.forget([SOURCE_ID]);
        await mountView(FIRST_VIEW);
        navigable.current = false;

        clickPath(THEIRS);
        await settled();

        expect(spies.navigate).toHaveBeenCalledOnce();
        expect(spies.toast).not.toHaveBeenCalled();
      });
    });

    it("ignores a click while the pane is hidden, asking nothing", async () => {
      answerWith(artifactAt("child-spec"));
      await mountView({ ...FIRST_VIEW, visible: false });

      click();
      await settled();

      expect(rig.questions.allRequests()).toEqual([]);
      expect(spies.probes.calls).toEqual([]);
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();
    });
  });
});

/** The artifact mounts under a held lane, so its pin stays unanswered. */
async function mountPending(): Promise<void> {
  const view = render(uiBeforeArtifact(), { wrapper: rig.Wrapper });
  await confirmedIndex();
  rig.lane.session.hold();
  view.rerender(ui(FIRST_VIEW));
  await waitFor(() => {
    expect(opener.open).not.toBeNull();
  });
}

/** A relative link at `path`, clicked as the Markdown body would. */
function clickPath(path: string): void {
  if (opener.open === null) throw new Error("the opener never rendered");
  opener.open({ kind: "file", path, line: null, col: null }, CLICK);
}

const askOf = (path: string): unknown => ({ epicId: EPIC_ID, paths: [path] });

/** The source under `parentId`, in the plain folder `docs`. */
function sourceUnder(parentId: string): FakeIndexEntry {
  return sourceEntry({
    parentId,
    relativePath: "docs/self-folder",
    folderName: "self-folder",
  });
}

describe("a relative link, on the lane, read from the source's own pin", () => {
  it.each([
    {
      name: "a plain folder",
      relativePath: "docs/self-folder",
      ask: "parent/docs/sibling",
    },
    {
      name: "two plain folders",
      relativePath: "docs/deep/self-folder",
      ask: "parent/docs/deep/sibling",
    },
  ])(
    "asks the tree path of the link's folder for a source under $name, with an empty projection",
    async ({ relativePath, ask }) => {
      rig.lane.upsert([
        folderEntry("parent"),
        sourceEntry({
          parentId: "parent",
          relativePath,
          folderName: "self-folder",
        }),
      ]);
      answerPaths({ [ask]: artifactAt("sibling-spec") });
      await mountView(FIRST_VIEW);

      clickPath("../sibling/");

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({
        id: "sibling-spec",
        hostId: servingHostId(),
      });
      expect(rig.questions.allRequests()).toEqual([askOf(ask)]);
    },
  );

  describe("a file-layout source reads its links from the folder its file sits in", () => {
    it.each([
      {
        name: "notes/plan.md under parent",
        entry: sourceEntry({
          parentId: "parent",
          relativePath: "notes/plan.md",
          folderName: "plan",
          layout: "file",
        }),
        link: "./sibling/",
        ask: "parent/notes/sibling",
      },
      {
        name: "notes/plan.md under parent, one folder up",
        entry: sourceEntry({
          parentId: "parent",
          relativePath: "notes/plan.md",
          folderName: "plan",
          layout: "file",
        }),
        link: "../x/",
        ask: "parent/x",
      },
      {
        name: "docs/guide.md under parent",
        entry: sourceEntry({
          parentId: "parent",
          relativePath: "docs/guide.md",
          folderName: "guide",
          layout: "file",
        }),
        link: "./sibling/",
        ask: "parent/docs/sibling",
      },
      {
        name: "guide.md at the root",
        entry: sourceEntry({
          parentId: null,
          relativePath: "guide.md",
          folderName: "guide",
          layout: "file",
        }),
        link: "./sibling/",
        ask: "sibling",
      },
    ])("asks $ask for $link of $name", async ({ entry, link, ask }) => {
      rig.lane.upsert([folderEntry("parent"), entry]);
      answerPaths({ [ask]: artifactAt("sibling-spec") });
      await mountView(FIRST_VIEW);

      clickPath(link);

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(rig.questions.allRequests()).toEqual([askOf(ask)]);
    });
  });

  describe.each([
    {
      name: "deleted",
      remove: () => rig.lane.remove([markerOf(SOURCE_ID)]),
    },
    {
      name: "unknown to the index",
      remove: () => rig.lane.forget([SOURCE_ID]),
    },
  ])("a source that is $name", ({ remove }) => {
    it("asks the index nothing, and still opens a workspace file that exists", async () => {
      remove();
      answerWith(artifactAt("child-spec"));
      render(ui(FIRST_VIEW), { wrapper: rig.Wrapper });
      await confirmedIndex();
      await sourceAnswered(taskSession());
      await waitFor(() => {
        expect(opener.open).not.toBeNull();
      });

      click();
      await settleProbe(PROBE_A, true);

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({
        hostId: TAB_HOST_ID,
        workspacePath: "/work/a",
        filePath: "child/index.md",
      });
      expect(rig.questions.allRequests()).toEqual([]);
    });
  });

  describe("while the source's pin is unanswered", () => {
    it("reports a click, asking and probing nothing, goes on with an external link, and asks from the base once the pin answers", async () => {
      await mountPending();

      click();
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
      expect(rig.questions.allRequests()).toEqual([]);
      expect(spies.probes.calls).toEqual([]);

      opener.open?.({ kind: "external", url: "https://example.com/a" }, CLICK);
      expect(spies.openUrl).toHaveBeenCalledTimes(1);

      act(() => rig.lane.session.resume());
      await sourceAnswered(taskSession());
      answerWith(artifactAt("child-spec"));
      click();

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(rig.questions.allRequests()).toEqual([folderAsk()]);
    });

    it("drops an absolute link's held ask when a newer relative click is reported", async () => {
      await mountPending();
      const held = rig.questions.holdNext("resolvePaths");

      clickPath(`epics/${EPIC_ID}/artifacts/some-spec/index.md`);
      await requestsSeen(1);
      click();
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
      const [asked] = rig.questions.requests("resolvePaths");
      held.release({
        kind: "answer",
        paths: asked.paths.map((path) => ({
          path,
          resolved: artifactAt("absolute-spec"),
        })),
      });
      await settled();

      expect(spies.openTile).not.toHaveBeenCalled();
    });
  });

  describe("a file link the tile may not navigate now", () => {
    /**
     * The pin is pending, answered, and pending again in a confirmed index,
     * so the opener the first wait gave is not the current one. Returns that
     * first opener.
     */
    async function keepOpenerFromEarlierWait(): Promise<
      (link: OpenableArtifactLink, event: LinkClickEvent) => void
    > {
      await mountPending();
      const kept = opener.open;
      if (kept === null) throw new Error("the opener never rendered");
      act(() => rig.lane.session.resume());
      await sourceAnswered(taskSession());
      expect(readArtifactPin(taskSession(), SOURCE_ID, "row").state).toBe(
        "live",
      );

      // The subscription ends, and the next one confirms the index at once
      // while its pin answers wait for a flush.
      rig.lane.mode = "queued";
      // Withheld from the task until the lane confirms again.
      const held = taskSession();
      act(() => rig.lane.session.drop());
      await waitFor(() => {
        expect(readArtifactPin(held, SOURCE_ID, "row").state).toBe("pending");
      });
      act(() => rig.lane.session.connect());
      await confirmedIndex();
      expect(readArtifactPin(taskSession(), SOURCE_ID, "row").state).toBe(
        "pending",
      );
      return kept;
    }

    /** Answers the first click's ask, which its artifact would open. */
    async function releaseFirst(held: {
      readonly release: (response: {
        readonly kind: "answer";
        readonly paths: { path: string; resolved: EpicIndexResolvedPath }[];
      }) => void;
    }): Promise<void> {
      const [asked] = rig.questions.requests("resolvePaths");
      held.release({
        kind: "answer",
        paths: asked.paths.map((path) => ({
          path,
          resolved: artifactAt("absolute-spec"),
        })),
      });
      await settled();
    }

    it.each([
      { link: "a relative", path: LINK_PATH, pin: "answered" },
      { link: "a relative", path: LINK_PATH, pin: "unanswered" },
      { link: "an artifact", path: ROOTED, pin: "answered" },
      { link: "an artifact", path: ROOTED, pin: "unanswered" },
      { link: "an absolute file", path: "/work/a/notes.md", pin: "answered" },
      { link: "an absolute file", path: "/work/a/notes.md", pin: "unanswered" },
    ])(
      "reports $link link, asking and probing nothing, and retires an earlier click still waiting on its answer, with the source's pin $pin",
      async ({ path, pin }) => {
        if (pin === "answered") await mountView(FIRST_VIEW);
        else await mountPending();
        const held = rig.questions.holdNext("resolvePaths");
        clickPath(ROOTED);
        await requestsSeen(1);
        navigable.current = false;

        clickPath(path);
        await releaseFirst(held);

        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(
          "Couldn't open link",
        );
        expect(spies.openTile).not.toHaveBeenCalled();
        expect(rig.questions.allRequests()).toHaveLength(1);
        expect(spies.probes.calls).toEqual([]);
      },
    );

    it("retires an earlier click for an external link that is not opened, as the one before it is still on its way", async () => {
      const view = await mountView(FIRST_VIEW);
      const held = rig.questions.holdNext("resolvePaths");
      clickPath(ROOTED);
      await requestsSeen(1);
      spies.urlOpenPending.current = true;
      view.rerender(ui({ ...FIRST_VIEW }));

      opener.open?.({ kind: "external", url: "https://example.com/" }, CLICK);
      await releaseFirst(held);

      expect(spies.openUrl).not.toHaveBeenCalled();
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();
    });

    it("does nothing from an opener kept from an earlier wait", async () => {
      const kept = await keepOpenerFromEarlierWait();
      navigable.current = false;

      kept(LINK, CLICK);

      expect(spies.toast).not.toHaveBeenCalled();
    });

    it("lets an opener kept from an earlier wait do nothing, so a newer click still opens", async () => {
      answerWith(artifactAt("absolute-spec"));
      const kept = await keepOpenerFromEarlierWait();
      const held = rig.questions.holdNext("resolvePaths");
      clickPath(ROOTED);
      await requestsSeen(1);

      kept(LINK, CLICK);

      expect(spies.toast).not.toHaveBeenCalled();
      const [asked] = rig.questions.requests("resolvePaths");
      held.release({
        kind: "answer",
        paths: asked.paths.map((path) => ({
          path,
          resolved: artifactAt("absolute-spec"),
        })),
      });
      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(rig.questions.allRequests()).toHaveLength(1);
    });
  });

  describe("a click that is still in flight when its source moves", () => {
    /** Clicks the link and holds the ask, with the source under `parent`. */
    async function clickAndHold() {
      rig.lane.upsert([
        folderEntry("parent"),
        folderEntry("parent2"),
        sourceUnder("parent"),
      ]);
      answerWith(artifactAt("child-spec"));
      const held = rig.questions.holdNext("resolvePaths");
      const view = await mountView(FIRST_VIEW);
      click();
      await requestsSeen(1);
      return { held, view };
    }

    const heldAnswer = (path: string) => ({
      kind: "answer" as const,
      paths: [{ path, resolved: artifactAt("stale-spec") }],
    });

    it("reports a click, and opens nothing from its held answer, once the source sits under another parent, and asks from the new base on a new click", async () => {
      const { held } = await clickAndHold();

      act(() => rig.lane.upsert([sourceUnder("parent2")]));
      await sourceMovedTo(taskSession(), "parent2", SOURCE_ID);
      held.release(heldAnswer("parent/docs/self-folder/child"));
      await settled();

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");

      click();
      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "child-spec" });
      expect(rig.questions.allRequests()).toEqual([
        askOf("parent/docs/self-folder/child"),
        askOf("parent2/docs/self-folder/child"),
      ]);
    });

    it("reports a click, and opens nothing from its held answer, once the source has moved away and back to the same place", async () => {
      const { held } = await clickAndHold();
      const session = taskSession();

      act(() => rig.lane.upsert([sourceUnder("parent2")]));
      await sourceMovedTo(session, "parent2", SOURCE_ID);
      act(() => rig.lane.upsert([sourceUnder("parent")]));
      await sourceMovedTo(session, "parent", SOURCE_ID);
      held.release(heldAnswer("parent/docs/self-folder/child"));
      await settled();

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
    });

    it("still opens the held answer when the pin answers again with the source in the same place", async () => {
      const { held } = await clickAndHold();

      act(() =>
        rig.lane.upsert([sourceEntryTitled(sourceUnder("parent"), "Renamed")]),
      );
      await sourceMovedTo(taskSession(), "parent", "Renamed");
      held.release({
        kind: "answer",
        paths: [
          {
            path: "parent/docs/self-folder/child",
            resolved: artifactAt("child-spec"),
          },
        ],
      });

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "child-spec" });
    });

    it("lets an opener kept from the folder the source has left do nothing, so a newer click still opens", async () => {
      rig.lane.upsert([
        folderEntry("parent"),
        folderEntry("parent2"),
        sourceUnder("parent"),
      ]);
      answerWith(artifactAt("child-spec"));
      await mountView(FIRST_VIEW);
      const kept = opener.open;
      if (kept === null) throw new Error("the opener never rendered");

      act(() => rig.lane.upsert([sourceUnder("parent2")]));
      await sourceMovedTo(taskSession(), "parent2", SOURCE_ID);
      const held = rig.questions.holdNext("resolvePaths");
      click();
      await requestsSeen(1);
      const probesBefore = [...spies.probes.calls];

      kept(LINK, CLICK);

      expect(spies.toast).not.toHaveBeenCalled();
      expect(spies.probes.calls).toEqual(probesBefore);

      held.release({
        kind: "answer",
        paths: [
          {
            path: "parent2/docs/self-folder/child",
            resolved: artifactAt("child-spec"),
          },
        ],
      });

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "child-spec" });
      expect(rig.questions.allRequests()).toHaveLength(1);
    });

    it("opens nothing from the held answer once another index session holds the source, and reports a click its session cannot stand for", async () => {
      const { held, view } = await clickAndHold();
      replacement.session = indexSessionOnLane(
        EPIC_ID,
        new FakeEpicIndexLane({ autoConnect: false, mode: "sync" }),
      );
      act(() => {
        view.rerender(ui(FIRST_VIEW));
      });

      held.release(heldAnswer("parent/docs/self-folder/child"));
      await settled();
      expect(spies.openTile).not.toHaveBeenCalled();

      const reports = spies.toast.mock.calls.length;

      click();
      expect(spies.toast).toHaveBeenCalledTimes(reports + 1);
      expect(spies.toast).toHaveBeenLastCalledWith("Couldn't open link");
      expect(rig.questions.allRequests()).toHaveLength(1);
    });
  });

  describe("a source whose pin has not answered since a hold ended", () => {
    /** Ends a hold with the source's pin answer still to come. */
    async function returnFromHoldUnanswered(): Promise<void> {
      rig.lane.upsert([
        folderEntry("parent"),
        folderEntry("parent2"),
        sourceUnder("parent"),
      ]);
      // A valid artifact sits beside each place the source has been.
      answerPaths({
        "parent/docs/self-folder/child": artifactAt("old-sibling"),
        "parent2/docs/self-folder/child": artifactAt("child-spec"),
      });
      await mountView(FIRST_VIEW);
      act(() => {
        rig.lane.setIndexConfirmed(false);
      });
      rig.lane.mode = "queued";
      act(() => {
        rig.lane.setIndexConfirmed(true);
      });
      await confirmedIndex();
      // The place it had before the hold is still the one the app draws.
      expect(readArtifactPin(taskSession(), SOURCE_ID, "row").state).toBe(
        "live",
      );
      expect(taskSession().pinAnswerConfirmed(SOURCE_ID)).toBe(false);
    }

    it("reports a relative link at once, never reading it from the folder before the hold, and opens it from the folder answered now", async () => {
      await returnFromHoldUnanswered();

      click();
      const atPress = spies.toast.mock.calls.length;
      await settled();
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(rig.questions.allRequests()).toEqual([]);
      expect(spies.probes.calls).toEqual([]);
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
      expect(atPress).toBe(1);

      act(() => {
        rig.lane.upsert([sourceUnder("parent2")]);
        rig.lane.flush();
      });
      await waitFor(() => {
        expect(taskSession().pinAnswerConfirmed(SOURCE_ID)).toBe(true);
      });
      await sourceMovedTo(taskSession(), "parent2", SOURCE_ID);
      // The earlier click waited for nothing.
      expect(rig.questions.allRequests()).toEqual([]);

      click();
      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "child-spec" });
      expect(rig.questions.allRequests()).toEqual([
        askOf("parent2/docs/self-folder/child"),
      ]);
    });

    it("still opens an artifact link, which names no folder of the source's", async () => {
      await returnFromHoldUnanswered();
      answerWith(artifactAt("some-spec"));

      clickPath(ROOTED);

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "some-spec" });
      expect(spies.toast).not.toHaveBeenCalled();
    });
  });

  describe("a click made before the task's index first stands", () => {
    const LOADING = "Loading artifacts…";
    let start: FirstIndexStanding | null = null;

    afterEach(() => {
      start?.restore();
      start = null;
    });

    it.each([
      { task: "unnamed", link: "an artifact", path: ROOTED, says: LOADING },
      { task: "unconfirmed", link: "an artifact", path: ROOTED, says: LOADING },
      {
        task: "unnamed",
        link: "a relative",
        path: LINK_PATH,
        says: "Folder links are still loading",
      },
      {
        task: "unconfirmed",
        link: "a relative",
        path: LINK_PATH,
        says: LOADING,
      },
    ] as const)(
      "says $says for $link link, in a task whose mode is $task, and opens nothing once the index stands",
      async ({ task, path, says }) => {
        answerWith(artifactAt("child-spec"));
        const starting = holdFirstStanding(rig.lane, EPIC_ID, task);
        start = starting;
        render(ui(FIRST_VIEW), { wrapper: rig.Wrapper });
        await starting.opened();
        await waitFor(() => {
          expect(opener.open).not.toBeNull();
        });
        // The body has no record to stand on yet, so its tile may not navigate.
        navigable.current = false;

        clickPath(path);
        expect(spies.toast).toHaveBeenCalledExactlyOnceWith(says);
        act(starting.stand);
        await confirmedSession();
        navigable.current = true;
        await settled();

        expect(spies.toast).toHaveBeenCalledTimes(1);
        expect(spies.openTile).not.toHaveBeenCalled();
        expect(rig.questions.allRequests()).toEqual([]);
        expect(spies.probes.calls).toEqual([]);
        expectNoLegacyAsk();
      },
    );
  });

  it.each([
    { link: "an artifact", path: ROOTED },
    { link: "a relative", path: LINK_PATH },
  ])(
    "says the artifacts are loading for $link link clicked as the index moves to another authority before the task does, and opens nothing once that one stands",
    async ({ path }) => {
      answerWith(artifactAt("child-spec"));
      await mountView(FIRST_VIEW);
      act(() => {
        rig.lane.changeAuthorityEpoch("epoch-2");
      });
      expect(
        getEpicSessionController().readArtifactIndexDisplaySession(EPIC_ID),
      ).toBeNull();

      clickPath(path);
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Loading artifacts…");
      act(() => {
        rig.serveCurrentEpoch();
      });
      await confirmedSession();
      await settled();

      expect(spies.toast).toHaveBeenCalledTimes(1);
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(rig.questions.allRequests()).toEqual([]);
      expect(spies.probes.calls).toEqual([]);
      expectNoLegacyAsk();
    },
  );

  it("never walks the projection for the source's folder chain", async () => {
    await mountView(FIRST_VIEW);
    answerWith(artifactAt("child-spec"));

    click();
    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });

    expect(spies.projectionWalks).not.toHaveBeenCalled();
  });

  it("asks a short sibling of a source whose own tree path is over 1,024 code units long", async () => {
    const folders = Array.from(
      { length: 6 },
      (_, index) => `${"f".repeat(195)}${String(index)}`,
    );
    rig.lane.upsert([
      sourceEntry({
        relativePath: `${folders.join("/")}/self-folder`,
        folderName: "self-folder",
      }),
    ]);
    answerPaths({ sibling: artifactAt("sibling-spec") });
    await mountView(FIRST_VIEW);

    clickPath(`${"../".repeat(7)}sibling/`);

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(rig.questions.allRequests()).toEqual([askOf("sibling")]);
    expect(openedNode()).toMatchObject({ id: "sibling-spec" });
  });

  describe("an ancestor whose folder name is not the leaf of its relative path", () => {
    /** An artifact the index spells as `relativePath`, whose `folderName` is disambiguated away from it. */
    function namedParent(relativePath: string | null): FakeIndexEntry {
      const base = folderEntry("plan");
      return {
        ...base,
        artifact: { ...base.artifact, folderName: "plan-2", relativePath },
      };
    }

    const underPlan = sourceEntry({
      parentId: "plan",
      folderName: "source",
    });

    it("asks the path the ancestor's relative path spells, with its plain folder once, and opens the artifact there, not the decoy at its folder name", async () => {
      rig.lane.upsert([namedParent("docs/plan"), underPlan]);
      answerPaths({
        "docs/plan/source/child": artifactAt("intended-spec"),
        "docs/plan-2/source/child": artifactAt("decoy-spec"),
      });
      await mountView(FIRST_VIEW);

      clickPath("./child/");

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "intended-spec" });
      expect(rig.questions.allRequests()).toEqual([
        askOf("docs/plan/source/child"),
      ]);
    });

    it("spells the ancestor by its folder name when it has no relative path", async () => {
      rig.lane.upsert([namedParent(null), underPlan]);
      answerPaths({ "plan-2/source/child": artifactAt("intended-spec") });
      await mountView(FIRST_VIEW);

      clickPath("./child/");

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(rig.questions.allRequests()).toEqual([
        askOf("plan-2/source/child"),
      ]);
    });

    it("reports a click, and opens nothing from its held answer, once only the ancestor's leaf changes, and asks from the new leaf on a new click", async () => {
      rig.lane.upsert([namedParent("docs/plan"), underPlan]);
      answerPaths({
        "docs/plan-renamed/source/child": artifactAt("renamed-spec"),
      });
      const held = rig.questions.holdNext("resolvePaths");
      await mountView(FIRST_VIEW);
      clickPath("./child/");
      await requestsSeen(1);

      act(() => rig.lane.upsert([namedParent("docs/plan-renamed")]));
      await waitFor(() => {
        const pin = readArtifactPin(taskSession(), SOURCE_ID, "row");
        if (pin.state !== "live") throw new Error("the source is not answered");
        const step = pin.row.ancestors.find((each) => each.step === "artifact");
        expect(step?.step === "artifact" ? step.relativePath : null).toBe(
          "docs/plan-renamed",
        );
      });
      held.release({
        kind: "answer",
        paths: [
          {
            path: "docs/plan/source/child",
            resolved: artifactAt("stale-spec"),
          },
        ],
      });
      await settled();

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");

      clickPath("./child/");
      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "renamed-spec" });
      expect(rig.questions.allRequests()).toEqual([
        askOf("docs/plan/source/child"),
        askOf("docs/plan-renamed/source/child"),
      ]);
    });
  });
});
