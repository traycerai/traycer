import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatLinkLifecycle } from "@/components/chat/build-chat-link-policy";
import type { FetchResolveArtifactByPathArgs } from "@/lib/host/resolve-artifact-by-path";
import type { ProjectedSidebarNodeOpenArgs } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import type { MarkdownFileLink } from "@/markdown/links/markdown-link-context";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { LinkClickEvent } from "@/lib/links/open-link";
import type { ArtifactRecordMode } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import { useArtifactLinkOpener } from "../use-artifact-link-opener";

const mocks = vi.hoisted(() => {
  const runPolicy = vi.fn<
    (link: MarkdownFileLink, lifecycle: ChatLinkLifecycle) => boolean
  >(() => true);
  const openTile = vi.fn();
  const worktreeQuery: {
    data:
      | {
          rows: Array<{ runningDir: string; disabledReason: string | null }>;
        }
      | undefined;
    isError: boolean;
  } = {
    data: { rows: [{ runningDir: "/tab/repo", disabledReason: null }] },
    isError: false,
  };
  const artifactRecordMode: ArtifactRecordMode = {
    pair: "state1",
    authorityEpoch: "whole-list",
    replicaGeneration: 1,
    cycle: 1,
  };
  const epicState: {
    artifactRecordMode: ArtifactRecordMode | null;
    artifactRecordDisplayMode: ArtifactRecordMode | null;
    writeSessionEnded: boolean;
    accessLost: boolean;
    epicDeleted: null;
  } = {
    artifactRecordMode,
    artifactRecordDisplayMode: artifactRecordMode,
    writeSessionEnded: false,
    accessLost: false,
    epicDeleted: null,
  };
  return {
    artifactRecordMode,
    epicState,
    tabClient: { request: vi.fn() },
    worktreeQuery,
    listBindingsForClient: vi.fn(() => worktreeQuery),
    runPolicy,
    buildPolicy: vi.fn(() => runPolicy),
    openLink: vi.fn<
      (url: string, kind: string, event: LinkClickEvent | null) => Promise<void>
    >(() => Promise.resolve()),
    toast: vi.fn(),
    folderChain: vi.fn<(artifactId: string) => readonly string[] | null>(() => [
      "root-artifact",
    ]),
    navigate: vi.fn(),
    openTile,
    epicHandle: {
      store: {
        getState: () => epicState,
        getInitialState: () => epicState,
        subscribe: () => () => undefined,
      },
    },
    // A STABLE object reference returned on every call, matching how the
    // real hook (context/Zustand-backed) behaves - a fresh literal per call
    // would destabilize every memo/callback downstream of it for reasons
    // that don't exist in production.
    tileNavigation: { openTile },
    candidateWorkspaceFileRefsForRelativeLinkPath: vi.fn<
      (
        hostId: string,
        roots: ReadonlyArray<string>,
        path: string,
      ) => ReadonlyArray<{
        readonly id: string;
        readonly workspacePath: string;
        readonly filePath: string;
      }> | null
    >(),
    fetchWorkspaceFileExists:
      vi.fn<(args: { readonly workspacePath: string }) => Promise<boolean>>(),
    resolveArtifactByPath:
      vi.fn<
        (
          args: FetchResolveArtifactByPathArgs,
        ) => Promise<ResolveArtifactByPathResult | null>
      >(),
    openProjectedSidebarNodeInTabWhenAvailable:
      vi.fn<(args: ProjectedSidebarNodeOpenArgs) => () => void>(),
    navigateToTabIntent: vi.fn(),
    openOrFocusEpicIntent: vi.fn(
      (input: { epicId: string; focus: unknown }) => ({
        kind: "epic" as const,
        ...input,
      }),
    ),
    setWorkspaceFileRevealTarget: vi.fn(),
  };
});

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "tab-host",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => mocks.tabClient,
}));
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpicForClient: mocks.listBindingsForClient,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useArtifactFolderChain: (artifactId: string) => mocks.folderChain(artifactId),
}));
// `buildChatLinkPolicy` (used for the ABSOLUTE-href branch, and internally
// for the shared workspace-file/artifact-open primitives the RELATIVE-href
// race reuses) is mocked ONLY at its `buildChatLinkPolicy` export;
// `firstEagerlyTrueIndex`/`openResolvedArtifact`/`openResolvedWorkspaceTarget`
// stay REAL - they're independently covered in build-chat-link-policy.test.ts,
// and the race logic under test here depends on their actual behavior, not a
// stand-in.
vi.mock("@/components/chat/build-chat-link-policy", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/components/chat/build-chat-link-policy")
    >();
  return { ...actual, buildChatLinkPolicy: mocks.buildPolicy };
});
vi.mock(
  "@/components/epic-canvas/workspace-file/workspace-file-link-ref",
  () => ({
    candidateWorkspaceFileRefsForRelativeLinkPath: (
      hostId: string,
      roots: ReadonlyArray<string>,
      path: string,
    ) =>
      mocks.candidateWorkspaceFileRefsForRelativeLinkPath(hostId, roots, path),
  }),
);
vi.mock("@/lib/host/probe-workspace-file-exists", () => ({
  fetchWorkspaceFileExists: (args: { readonly workspacePath: string }) =>
    mocks.fetchWorkspaceFileExists(args),
}));
vi.mock("@/lib/host/resolve-artifact-by-path", () => ({
  fetchResolveArtifactByPath: (args: FetchResolveArtifactByPathArgs) =>
    mocks.resolveArtifactByPath(args),
}));
vi.mock("@/components/epic-canvas/sidebar/open-projected-sidebar-node", () => ({
  openProjectedSidebarNodeInTabWhenAvailable: (
    args: ProjectedSidebarNodeOpenArgs,
  ) => mocks.openProjectedSidebarNodeInTabWhenAvailable(args),
}));
vi.mock("@/lib/tab-navigation", () => ({
  navigateToTabIntent: (navigate: unknown, intent: unknown) => {
    mocks.navigateToTabIntent(navigate, intent);
  },
  openOrFocusEpicIntent: (input: { epicId: string; focus: unknown }) =>
    mocks.openOrFocusEpicIntent(input),
}));
vi.mock("@/stores/epics/canvas/workspace-file-reveal-store", () => ({
  setWorkspaceFileRevealTarget: (
    tabId: string,
    contentId: string,
    line: number,
    col: number | null,
  ) => {
    mocks.setWorkspaceFileRevealTarget(tabId, contentId, line, col);
  },
}));
/** A plain primary click - the modifier-free default for these cases. */
const CLICK: LinkClickEvent = {
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  button: 0,
};

/** The bridge mutation's pending flag, driven per test. */
const bridge = vi.hoisted(() => ({ isPending: false }));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => mocks.openLink,
  useOpenLinkWithPending: () => ({
    isPending: bridge.isPending,
    openLink: mocks.openLink,
  }),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => mocks.tileNavigation,
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => mocks.epicHandle,
}));
vi.mock("@tanstack/react-router", () => ({
  // A STABLE reference across renders, matching the real `useNavigate`'s
  // behavior (it doesn't change identity when the router context doesn't) -
  // an unstable mock here would destabilize every memo/callback downstream
  // of `navigate` for reasons that don't exist in production.
  useNavigate: () => mocks.navigate,
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));

function QueryWrapper(props: { readonly children: ReactNode }) {
  // A STABLE client across rerenders - constructing `new QueryClient()`
  // inline in the render body would hand `useQueryClient()` a different
  // instance on every rerender, destabilizing anything memoized on it.
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  bridge.isPending = false;
  mocks.epicState.artifactRecordMode = mocks.artifactRecordMode;
  mocks.epicState.artifactRecordDisplayMode = mocks.artifactRecordMode;
  mocks.epicState.writeSessionEnded = false;
  mocks.epicState.accessLost = false;
  mocks.worktreeQuery.data = {
    rows: [{ runningDir: "/tab/repo", disabledReason: null }],
  };
  mocks.worktreeQuery.isError = false;
  mocks.listBindingsForClient.mockClear();
  mocks.buildPolicy.mockClear();
  mocks.runPolicy.mockReset();
  mocks.runPolicy.mockReturnValue(true);
  mocks.openLink.mockClear();
  mocks.toast.mockClear();
  mocks.folderChain.mockReset();
  mocks.folderChain.mockReturnValue(["root-artifact"]);
  mocks.navigate.mockClear();
  mocks.openTile.mockReset();
  mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReset();
  mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue(null);
  mocks.fetchWorkspaceFileExists.mockReset();
  mocks.fetchWorkspaceFileExists.mockResolvedValue(false);
  mocks.resolveArtifactByPath.mockReset();
  mocks.resolveArtifactByPath.mockResolvedValue(null);
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockReset();
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockReturnValue(
    () => undefined,
  );
  mocks.navigateToTabIntent.mockReset();
  mocks.openOrFocusEpicIntent.mockClear();
  mocks.setWorkspaceFileRevealTarget.mockReset();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** One function for every render, as the tile's own check is. */
const alwaysNavigable = (): boolean => true;

describe("useArtifactLinkOpener", () => {
  it("queries roots with the tab client while resolving artifacts with the default client", () => {
    renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    expect(mocks.listBindingsForClient).toHaveBeenCalledWith({
      client: mocks.tabClient,
      epicId: "epic-1",
      enabled: true,
    });
    expect(mocks.buildPolicy).toHaveBeenCalledWith(
      expect.objectContaining({
        client: mocks.tabClient,
        workspaceClient: mocks.tabClient,
        hostId: "tab-host",
        activeHostId: "tab-host",
        workspaceRoots: ["/tab/repo"],
      }),
    );
  });

  it("gates file routing until workspace roots have loaded", () => {
    mocks.worktreeQuery.data = undefined;
    const { result, rerender } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );
    // Absolute, so the gate is exercised in isolation from the relative-href
    // race (which never even reaches `openFile`/`runPolicy`).
    const link = {
      kind: "file" as const,
      path: "/artifact/index.md",
      line: null,
      col: null,
    };

    result.current.openLink(link, CLICK);

    expect(mocks.runPolicy).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith("Folder links are still loading");

    mocks.worktreeQuery.data = {
      rows: [{ runningDir: "/tab/repo", disabledReason: null }],
    };
    rerender();
    result.current.openLink(link, CLICK);

    expect(mocks.runPolicy).toHaveBeenCalledTimes(1);
  });

  it("supersedes an earlier async file click when a newer click hits the readiness gate", () => {
    const cancel = vi.fn();
    const state: { firstLifecycle: ChatLinkLifecycle | null } = {
      firstLifecycle: null,
    };
    mocks.runPolicy.mockImplementationOnce((_link, lifecycle) => {
      state.firstLifecycle = lifecycle;
      lifecycle.beginClick();
      lifecycle.setPendingProjectedOpenCancel(cancel);
      return true;
    });
    const { result, rerender } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );
    const link = {
      kind: "file" as const,
      path: "/artifact/index.md",
      line: null,
      col: null,
    };

    result.current.openLink(link, CLICK);
    mocks.worktreeQuery.data = undefined;
    rerender();
    result.current.openLink(link, CLICK);

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(state.firstLifecycle?.isCurrent(1)).toBe(false);
  });

  it("reports a workspace-root loading failure without routing", () => {
    mocks.worktreeQuery.data = undefined;
    mocks.worktreeQuery.isError = true;
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "src/index.ts",
        line: null,
        col: null,
      },
      CLICK,
    );

    expect(mocks.runPolicy).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
  });

  it("routes external links through the link seam as markdown egress", () => {
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "external",
        url: "https://example.com",
      },
      CLICK,
    );

    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://example.com",
      "markdown",
      CLICK,
    );
  });

  it("drops an external link while an OS handoff is still in flight", () => {
    // Each call fires a fresh bridge request, so a second click landing on an
    // outstanding handoff would open a second OS tab.
    bridge.isPending = true;
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      { kind: "external", url: "https://example.com" },
      CLICK,
    );

    expect(mocks.openLink).not.toHaveBeenCalled();
  });

  it("keeps the opener stable across rerenders", () => {
    const { result, rerender } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );
    const firstOpenLink = result.current.openLink;

    rerender();

    expect(result.current.openLink).toBe(firstOpenLink);
  });

  it("supersedes an in-flight artifact open before routing an external link", () => {
    const cancel = vi.fn();
    mocks.runPolicy.mockImplementationOnce((_link, lifecycle) => {
      lifecycle.beginClick();
      lifecycle.setPendingProjectedOpenCancel(cancel);
      return true;
    });
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "/artifact/index.md",
        line: null,
        col: null,
      },
      CLICK,
    );
    result.current.openLink(
      {
        kind: "external",
        url: "https://example.com",
      },
      CLICK,
    );

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://example.com",
      "markdown",
      CLICK,
    );
  });

  it("toasts when the async artifact outcome reports that nothing opened", () => {
    mocks.runPolicy.mockImplementationOnce((_link, lifecycle) => {
      lifecycle.onAsyncFailure();
      return true;
    });
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "/artifact/index.md",
        line: null,
        col: null,
      },
      CLICK,
    );

    expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
  });

  it("passes an absolute href through unchanged to the shared policy (A, C1 now live in build-chat-link-policy)", () => {
    mocks.folderChain.mockReturnValue(null);
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "/Users/me/.traycer/epics/epic-1/artifacts/some-spec/README.md",
        line: null,
        col: null,
      },
      CLICK,
    );

    expect(mocks.runPolicy).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/Users/me/.traycer/epics/epic-1/artifacts/some-spec/README.md",
      }),
      expect.anything(),
    );
  });

  it("passes a rootless artifact-shaped href through unchanged to the shared policy", () => {
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "epics/epic-2/artifacts/spec/index.md",
        line: null,
        col: null,
      },
      CLICK,
    );

    expect(mocks.runPolicy).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "epics/epic-2/artifacts/spec/index.md",
      }),
      expect.anything(),
    );
    expect(
      mocks.candidateWorkspaceFileRefsForRelativeLinkPath,
    ).not.toHaveBeenCalled();
  });

  it("opens the artifact-folder candidate when it resolves, racing against the plain-file candidates (E)", async () => {
    mocks.folderChain.mockReturnValue(["ticket-breakdown", "01-something"]);
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      {
        id: "file-candidate",
        workspacePath: "/tab/repo",
        filePath: "01-sub-ticket/index.md",
      },
    ]);
    mocks.fetchWorkspaceFileExists.mockResolvedValue(false);
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-sub",
      kind: "ticket",
    });
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "01-sub-ticket/",
        line: null,
        col: null,
      },
      CLICK,
    );
    await flush();

    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "tab-host",
        epicId: "epic-1",
        filePath:
          "epics/epic-1/artifacts/ticket-breakdown/01-something/01-sub-ticket/index.md",
      }),
    );
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: "artifact-sub",
        fallbackHostId: "tab-host",
      }),
    );
    // Nothing opens until the projection lands - the destination tab now
    // rides on the `openNode` closure rather than a `tabId` arg, so drive it
    // to prove the wait still targets this tab.
    expect(mocks.openTile).not.toHaveBeenCalled();
    expect(mocks.runPolicy).not.toHaveBeenCalled();
    const waitArgs =
      mocks.openProjectedSidebarNodeInTabWhenAvailable.mock.calls[0][0];
    waitArgs.openNode(
      {
        id: "artifact-sub",
        instanceId: "instance-sub",
        type: "ticket",
        name: "Sub ticket",
        hostId: "tab-host",
      },
      null,
    );
    // A tab of its own: a preview would take the linking artifact's place.
    expect(mocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: "tab-1" },
        gesture: "explicit",
      }),
      "user",
    );
  });

  it("resolves a relative link from its folder in a whole list whose task status is held", async () => {
    mocks.epicState.artifactRecordMode = null;
    const resolved = Promise.withResolvers<FetchResolveArtifactByPathArgs>();
    mocks.resolveArtifactByPath.mockImplementationOnce((args) => {
      resolved.resolve(args);
      return Promise.resolve(null);
    });
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      { kind: "file", path: "01-child/", line: null, col: null },
      CLICK,
    );

    expect(mocks.toast).not.toHaveBeenCalled();
    expect((await resolved.promise).filePath).toBe(
      "epics/epic-1/artifacts/root-artifact/01-child/index.md",
    );
  });

  it("asks for no artifact behind a relative link once the task's session has ended", () => {
    mocks.epicState.writeSessionEnded = true;
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      { kind: "file", path: "01-child/", line: null, col: null },
      CLICK,
    );

    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
  });

  it("opens the own-directory artifact candidate over a same-named workspace file when both exist (#1)", async () => {
    mocks.folderChain.mockReturnValue(["ticket-breakdown", "01-something"]);
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      {
        id: "same-named-file",
        workspacePath: "/tab/repo",
        filePath: "01-child/index.md",
      },
    ]);
    mocks.fetchWorkspaceFileExists.mockResolvedValue(true);
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-own-dir",
      kind: "ticket",
    });
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "./01-child/",
        line: null,
        col: null,
      },
      CLICK,
    );
    await flush();

    // The own-directory artifact wins even though a same-named workspace file
    // also exists - own-directory resolution is the corpus's majority case,
    // so it must not be shadowed by a coincidentally-matching file elsewhere
    // in the chat's bound roots.
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: "artifact-own-dir" }),
    );
    expect(mocks.openTile).not.toHaveBeenCalled();
  });

  it("opens the own-directory artifact candidate as soon as it resolves, without waiting on a slower file probe (#1)", async () => {
    mocks.folderChain.mockReturnValue(["ticket-breakdown", "01-something"]);
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      {
        id: "slow-file",
        workspacePath: "/tab/repo",
        filePath: "01-child/index.md",
      },
    ]);
    // Never settles within the test - proves the artifact candidate winning
    // doesn't wait on it.
    mocks.fetchWorkspaceFileExists.mockReturnValue(
      new Promise(() => undefined),
    );
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-fast",
      kind: "ticket",
    });
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "./01-child/",
        line: null,
        col: null,
      },
      CLICK,
    );
    await flush();

    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: "artifact-fast" }),
    );
  });

  it("toasts instead of hanging when the folder RPC rejects and no plain-file candidate exists (#2)", async () => {
    mocks.folderChain.mockReturnValue(["ticket-breakdown", "01-something"]);
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue(null);
    mocks.resolveArtifactByPath.mockRejectedValue(new Error("transport error"));
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "index.md",
        line: null,
        col: null,
      },
      CLICK,
    );
    await flush();

    expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
  });

  it("drops a rejected folder-RPC settlement from a superseded click instead of surfacing a stale toast (#2)", async () => {
    mocks.folderChain.mockReturnValue(["ticket-breakdown", "01-something"]);
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue(null);
    let rejectFirst: (error: Error) => void = () => undefined;
    mocks.resolveArtifactByPath
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValueOnce({
        artifactId: "artifact-second-click",
        kind: "spec",
      });
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "index.md",
        line: null,
        col: null,
      },
      CLICK,
    );
    result.current.openLink(
      {
        kind: "file",
        path: "index.md",
        line: null,
        col: null,
      },
      CLICK,
    );
    rejectFirst(new Error("transport error"));
    await flush();

    expect(mocks.toast).not.toHaveBeenCalled();
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledTimes(1);
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: "artifact-second-click" }),
    );
  });

  it("opens the winning plain-file candidate for a relative href with a non-index.md extension, without ever attempting the folder RPC race to win (E)", async () => {
    mocks.folderChain.mockReturnValue(["ticket-breakdown", "01-something"]);
    const fileRef = {
      id: "main-ts",
      workspacePath: "/tab/repo",
      filePath: "src/main.ts",
    };
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
      fileRef,
    ]);
    mocks.fetchWorkspaceFileExists.mockResolvedValue(true);
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "../src/main.ts",
        line: null,
        col: null,
      },
      CLICK,
    );
    await flush();

    // Not rewritten into an artifact-folder reference: the real file wins the
    // race, so it opens as a plain workspace-file preview.
    expect(mocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        node: fileRef,
        target: { tabId: "tab-1" },
        gesture: "single",
        placement: null,
      }),
      "user",
    );
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
  });

  it("resolves a bare index.md href back to this artifact's own directory via the folder RPC candidate", async () => {
    mocks.folderChain.mockReturnValue(["ticket-breakdown", "01-something"]);
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue(null);
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-self",
      kind: "spec",
    });
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "index.md",
        line: null,
        col: null,
      },
      CLICK,
    );
    await flush();

    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath:
          "epics/epic-1/artifacts/ticket-breakdown/01-something/index.md",
      }),
    );
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: "artifact-self" }),
    );
  });

  it("toasts without opening when the folder chain can't be resolved and no plain-file candidate exists", async () => {
    mocks.folderChain.mockReturnValue(null);
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue(null);
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "./index.md",
        line: null,
        col: null,
      },
      CLICK,
    );
    await flush();

    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
  });

  it("toasts without opening (not a parent/artifacts-root fallback guess) when a relative href walks above the epic root and no plain-file candidate exists", async () => {
    mocks.folderChain.mockReturnValue(["only-artifact"]);
    mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue(null);
    const { result } = renderHook(
      () =>
        useArtifactLinkOpener({
          epicId: "epic-1",
          artifactId: "artifact-1",
          viewTabId: "tab-1",
          canNavigate: alwaysNavigable,
        }),
      { wrapper: QueryWrapper },
    );

    result.current.openLink(
      {
        kind: "file",
        path: "../../escaped/index.md",
        line: null,
        col: null,
      },
      CLICK,
    );
    await flush();

    // resolveArtifactRelativeLinkPath (real) returns null for this walk, so
    // the folder candidate is never even attempted via the RPC.
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
  });

  describe("a relative link once the task's artifact list is not drawn", () => {
    const FILE_REF = {
      id: "plain-file",
      workspacePath: "/tab/repo",
      filePath: "src/index.ts",
    };

    function clickWorkspaceFile(canNavigate: () => boolean): void {
      mocks.candidateWorkspaceFileRefsForRelativeLinkPath.mockReturnValue([
        FILE_REF,
      ]);
      mocks.fetchWorkspaceFileExists.mockResolvedValue(true);
      const { result } = renderHook(
        () =>
          useArtifactLinkOpener({
            epicId: "epic-1",
            artifactId: "artifact-1",
            viewTabId: "tab-1",
            canNavigate,
          }),
        { wrapper: QueryWrapper },
      );
      result.current.openLink(
        { kind: "file", path: "src/index.ts", line: null, col: null },
        CLICK,
      );
    }

    function withdrawList(): void {
      mocks.epicState.artifactRecordMode = null;
      mocks.epicState.artifactRecordDisplayMode = null;
      mocks.epicState.accessLost = true;
    }

    it("opens a workspace file, asking for no artifact, after access to the task is lost", async () => {
      withdrawList();

      clickWorkspaceFile(alwaysNavigable);
      await flush();

      expect(mocks.openTile).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ node: FILE_REF }),
        "user",
      );
      expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
      expect(mocks.toast).not.toHaveBeenCalled();
    });

    it("says nothing is loading where the tile refuses the link after access is lost", () => {
      withdrawList();

      clickWorkspaceFile(() => false);

      expect(mocks.toast).not.toHaveBeenCalled();
      expect(mocks.fetchWorkspaceFileExists).not.toHaveBeenCalled();
    });

    it("says the artifacts are loading for a link on a paged task whose index has never stood, asking nothing", () => {
      mocks.epicState.artifactRecordMode = null;
      mocks.epicState.artifactRecordDisplayMode = {
        ...mocks.artifactRecordMode,
        pair: "state2Index1",
      };

      clickWorkspaceFile(alwaysNavigable);

      expect(mocks.toast).toHaveBeenCalledExactlyOnceWith("Loading artifacts…");
      expect(mocks.fetchWorkspaceFileExists).not.toHaveBeenCalled();
    });
  });
});
