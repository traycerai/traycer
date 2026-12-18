/**
 * A relative link in a markdown artifact under the real `useArtifactLinkOpener`,
 * on a task read through the index lane. The artifact's own folder is asked of
 * `epic.index.resolvePaths` on the computer serving the task, raced in order
 * against the workspace candidates; the legacy `epic.resolveArtifactByPath`
 * is never asked. Only the workspace reads and the tab's source chain (its
 * host, client, worktrees and folder chain) are mocked.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { EpicIndexResolvedPath } from "@traycer/protocol/host/epic/index-questions";
import type { OpenableArtifactLink } from "@/editor-core";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import type { EpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { LinkClickEvent } from "@/lib/links/open-link";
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
  openTile: vi.fn<EpicTileNavigation["openTile"]>(() => null),
  toast: vi.fn<(message: string) => void>(),
  hostClient: null as HostClient<import("@/lib/host").HostRpcRegistry> | null,
  // The tab's own source chain: its host and client (`null` is a tab with no
  // workspace client), and the worktrees it would probe.
  tabHostId: { current: null as string | null },
  tabClientAvailable: { current: false },
  worktrees: vi.fn<
    () => {
      data: {
        rows: { runningDir: string; disabledReason: null }[];
      };
      isError: boolean;
    }
  >(),
  // Workspace probes answer when the test settles them.
  probes: {
    calls: [] as string[],
    pending: new Map<string, (exists: boolean) => void>(),
  },
  legacy: {
    resolveArtifactByPath: vi.fn<() => Promise<null>>(),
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
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(() => Promise.resolve()),
  useOpenLinkWithPending: () => ({
    isPending: false,
    openLink: vi.fn(() => Promise.resolve()),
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
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useArtifactFolderChain: () => ["root-artifact"],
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

function ui(props: ViewProps): ReactNode {
  return (
    <WhenSessionOpen>
      <PaneVisibilityContext value={props.visible}>
        <Harness {...props} />
      </PaneVisibilityContext>
    </WhenSessionOpen>
  );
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
  spies.openTile.mockClear();
  spies.toast.mockClear();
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
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  spies.hostClient = rig.questions.hostClient;
});

afterEach(() => {
  cleanup();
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
    it("opens nothing, and reports nothing, for a workspace file proven after the endpoint is gone, following a folder miss", async () => {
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

      expect(spies.toast).not.toHaveBeenCalled();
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
    it("opens nothing from a held destination once the index loses its confirmation, and opens a fresh click under the new one", async () => {
      answerWith(artifactAt("child-spec"));
      const held = rig.questions.holdNext("resolvePaths");
      await mountView(FIRST_VIEW);

      click();
      await requestsSeen(1);
      act(() => {
        rig.lane.setIndexConfirmed(false);
      });
      await act(async () => {
        held.release({
          kind: "answer",
          paths: [{ path: FOLDER_PATH, resolved: artifactAt("child-spec") }],
        });
        await waitFor(() => {
          expect(rig.queryClient.isFetching()).toBe(0);
        });
      });
      await settleProbe(PROBE_A, true);
      await settled();

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();

      act(() => {
        rig.lane.setIndexConfirmed(true);
      });
      await confirmedSession();
      click();

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(openedNode()).toMatchObject({ id: "child-spec" });
    });

    it("opens nothing for a settled folder miss whose workspace probe is still held when the confirmation changes", async () => {
      answerWith({ result: "notFound" });
      await mountView(FIRST_VIEW);

      click();
      await requestsSeen(1);
      await settled();
      act(() => {
        rig.lane.setIndexConfirmed(false);
      });
      act(() => {
        rig.lane.setIndexConfirmed(true);
      });
      await confirmedSession();
      await settleProbe(PROBE_A, true);
      await settled();

      expect(spies.openTile).not.toHaveBeenCalled();
      expect(spies.toast).not.toHaveBeenCalled();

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
