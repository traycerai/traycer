import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { use, type ReactNode } from "react";
import { ChatMarkdownLinkProvider } from "@/components/chat/chat-markdown-link-provider";
import { AgentReferenceMarkdown } from "@/components/chat/segments/agent-reference-markdown";
import { workspaceFileRefFromLinkPath } from "@/components/epic-canvas/workspace-file/workspace-file-link-ref";
import { workspaceFileTabId } from "@/components/epic-canvas/workspace-file/workspace-file-ref";
import * as epicTileNavigationModule from "@/hooks/epic/use-epic-tile-navigation";
import type { EpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { MarkdownLinkContext } from "@/markdown/links/markdown-link-context";
import type { MarkdownFileLink } from "@/markdown/links/markdown-link-context";
import type { FetchResolveArtifactByPathArgs } from "@/lib/host/resolve-artifact-by-path";
import type { FetchWorkspaceFileExistsArgs } from "@/lib/host/probe-workspace-file-exists";
import type { ProjectedSidebarNodeOpenArgs } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import { TILE_NOT_PLACED } from "@/stores/epics/canvas/actions";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes, type TilePane } from "@/stores/epics/canvas/tile-tree";
import { useWorkspaceFileRevealStore } from "@/stores/epics/canvas/workspace-file-reveal-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import {
  createFileReadHostClient,
  readsOfFiles,
} from "@/components/chat/__tests__/file-read-host-client";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import {
  CHAT_ARTIFACT_DND_TYPE,
  WORKSPACE_FILE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";

const HOST_ID = "host-1";
const OPEN_EPIC_ID = "epic-open";
const EPIC_HANDLE = {
  store: {
    getState: () => ({
      writeSessionEnded: false,
      accessLost: false,
      epicDeleted: null,
    }),
    subscribe: vi.fn(),
  },
};

const mocks = vi.hoisted(() => ({
  /** A client that can be asked about files; most cases only record requests. */
  fileClient: null as HostClient<HostRpcRegistry> | null,
  request: vi.fn<(method: string, payload: unknown) => Promise<unknown>>(),
  workspaceRequest:
    vi.fn<(method: string, payload: unknown) => Promise<unknown>>(),
  navigate: vi.fn(),
  resolveArtifactByPath:
    vi.fn<
      (
        args: FetchResolveArtifactByPathArgs,
      ) => Promise<ResolveArtifactByPathResult | null>
    >(),
  openProjectedSidebarNodeInTabWhenAvailable:
    vi.fn<(args: ProjectedSidebarNodeOpenArgs) => () => void>(),
  openOrFocusEpicIntent: vi.fn(
    (input: { epicId: string; focus: EpicRouteFocusLike }) => ({
      kind: "epic" as const,
      epicId: input.epicId,
      tabId: "target-tab",
      focus: input.focus,
    }),
  ),
  // Relative chat links now probe each bound root for existence before
  // opening; these provider-wiring tests exercise the OPEN behavior, not the
  // probe itself (that's `fetchWorkspaceFileExists`'s own unit tests), so
  // every candidate reports "exists" by default.
  workspaceFileExists: vi.fn<
    (args: FetchWorkspaceFileExistsArgs) => Promise<boolean>
  >(() => Promise.resolve(true)),
}));

interface EpicRouteFocusLike {
  readonly focusedAt: number | undefined;
  readonly focusArtifactId: string | undefined;
  readonly focusThreadId: string | undefined;
  readonly migrationSource: "phase" | undefined;
}

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useRouter: () => null,
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => HOST_ID,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () =>
    mocks.fileClient ?? { request: mocks.workspaceRequest },
}));

vi.mock("@/lib/epic-selectors", () => ({
  useOpenEpicId: () => OPEN_EPIC_ID,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => EPIC_HANDLE,
}));

vi.mock("@/lib/host/resolve-artifact-by-path", () => ({
  fetchResolveArtifactByPath: (args: FetchResolveArtifactByPathArgs) =>
    mocks.resolveArtifactByPath(args),
}));

vi.mock("@/lib/host/probe-workspace-file-exists", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/probe-workspace-file-exists")
  >()),
  fetchWorkspaceFileExists: (args: FetchWorkspaceFileExistsArgs) =>
    mocks.workspaceFileExists(args),
}));

vi.mock("@/components/epic-canvas/sidebar/open-projected-sidebar-node", () => ({
  openProjectedSidebarNodeInTabWhenAvailable: (
    args: ProjectedSidebarNodeOpenArgs,
  ) => mocks.openProjectedSidebarNodeInTabWhenAvailable(args),
}));

vi.mock("@/lib/tab-navigation", async () => {
  const actual = await vi.importActual<typeof import("@/lib/tab-navigation")>(
    "@/lib/tab-navigation",
  );
  return {
    ...actual,
    openOrFocusEpicIntent: (input: {
      epicId: string;
      focus: EpicRouteFocusLike;
    }) => mocks.openOrFocusEpicIntent(input),
    navigateToTabIntent: (
      navigate: (intent: unknown) => void,
      intent: unknown,
    ) => {
      navigate(intent);
    },
  };
});

// A structurally valid artifact link path under the OPEN epic and a FOREIGN
// epic (note the foreign-home prefix to prove root-prefix-agnostic matching).
const SAME_EPIC_ARTIFACT_PATH = `/Users/me/.traycer/epics/${OPEN_EPIC_ID}/artifacts/some-spec/index.md`;
const CROSS_EPIC_ARTIFACT_PATH =
  "/Users/them/.traycer/epics/epic-other/artifacts/parent/child-ticket/index.md";

// The exact markdown a Windows agent emits when it lists an epic's artifacts:
// a native drive path with backslash separators, wrapped in `<>` because the
// home directory contains a space. Rendering this reloaded the production
// renderer, so it is driven through the whole pipeline (markdown parse ->
// url transform -> sanitize -> anchor -> link policy -> artifact RPC).
// Assembled by joining rather than interpolated into one `String.raw` literal:
// a `${…}` directly after a backslash reads as an escaped `$`, which would
// quietly eat the separator this case is about.
const WINDOWS_SAME_EPIC_ARTIFACT_PATH = [
  String.raw`C:\Users\Traycer Dev\.traycer\epics`,
  OPEN_EPIC_ID,
  "artifacts",
  "dummy-alpha",
  "index.md",
].join("\\");

// What the link policy receives once the markdown parser is done with it. The
// `\.` before `.traycer` is a CommonMark escape and is consumed by the parser
// (spec behaviour, unrecoverable at render time) - every other separator
// survives, so the root-agnostic `epics/<id>/artifacts/<chain>/index.md` marker
// the artifact resolver keys on is intact and the link still resolves.
const WINDOWS_SAME_EPIC_RESOLVED_PATH = [
  String.raw`C:\Users\Traycer Dev.traycer\epics`,
  OPEN_EPIC_ID,
  "artifacts",
  "dummy-alpha",
  "index.md",
].join("\\");

beforeEach(() => {
  window.localStorage.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useWorkspaceFileRevealStore.setState({ targetsByKey: {} }, true);
  mocks.request.mockReset();
  mocks.workspaceRequest.mockReset();
  mocks.navigate.mockReset();
  mocks.resolveArtifactByPath.mockReset();
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockReset();
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockReturnValue(
    () => undefined,
  );
  mocks.openOrFocusEpicIntent.mockClear();
  mocks.workspaceFileExists.mockReset();
  mocks.workspaceFileExists.mockResolvedValue(true);
  mocks.fileClient = null;
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

function LinkButton(props: {
  readonly label: string;
  readonly link: MarkdownFileLink;
}) {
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

function renderProvider(tabId: string, children: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ChatMarkdownLinkProvider tabId={tabId} workspaceRoots={["/repo"]}>
        {children}
      </ChatMarkdownLinkProvider>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

function requireOnlyPane(tabId: string): TilePane {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`Expected tab ${tabId}`);
  const panes = collectPanes(canvas.root);
  if (panes.length !== 1) throw new Error("Expected one canvas pane");
  return panes[0];
}

function requirePreviewTileContentId(tabId: string): string {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error(`Expected tab ${tabId}`);
  const pane = requireOnlyPane(tabId);
  if (pane.previewTabId === null) throw new Error("Expected preview tab");
  const tile = canvas.tilesByInstanceId[pane.previewTabId];
  if (tile === undefined) throw new Error("Expected preview tile payload");
  return tile.id;
}

function previewTabId(tabId: string): string | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const panes = collectPanes(canvas.root);
  if (panes.length !== 1) return null;
  return panes[0].previewTabId;
}

function expectedWorkspaceFileContentId(linkPath: string): string {
  const ref = workspaceFileRefFromLinkPath(HOST_ID, ["/repo"], linkPath);
  if (ref === null) throw new Error("Expected a resolvable workspace-file ref");
  return ref.id;
}

describe("ChatMarkdownLinkProvider", () => {
  it("routes rendered markdown file links through the shared tile navigation hook", async () => {
    const openTile = vi.fn<EpicTileNavigation["openTile"]>(() => null);
    // Placement is not under test here: the open is recorded and places nothing.
    const openTileReportingPlacement = vi.fn<
      EpicTileNavigation["openTileReportingPlacement"]
    >((intent, provenance) => {
      openTile(intent, provenance);
      return { target: null, placement: TILE_NOT_PLACED };
    });
    const hookSpy = vi
      .spyOn(epicTileNavigationModule, "useEpicTileNavigation")
      .mockReturnValue({ openTile, openTileReportingPlacement });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");

    try {
      renderProvider(
        tabId,
        <AgentReferenceMarkdown
          isStreaming={false}
          markdown="[Open app](src/app.ts)"
          proseSize="compact"
          quotable={false}
          components={null}
        />,
      );

      fireEvent.click(screen.getByRole("link", { name: "Open app" }));

      await waitFor(() => {
        expect(openTile).toHaveBeenCalledWith(
          expect.objectContaining({
            target: { tabId },
            gesture: "single",
            placement: null,
            node: expect.objectContaining({
              id: workspaceFileTabId(HOST_ID, "/repo", "src/app.ts"),
            }) as EpicCanvasTileRef,
          }),
          "user",
        );
      });
    } finally {
      hookSpy.mockRestore();
    }
  });

  it("opens chat file links as replaceable preview tabs", async () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic 1");

    renderProvider(
      tabId,
      <>
        <LinkButton
          label="Open app"
          link={{
            path: "src/app.ts",
            line: null,
            col: null,
            isDirectory: false,
            mustExist: false,
          }}
        />
        <LinkButton
          label="Open route"
          link={{
            path: "src/route.ts",
            line: null,
            col: null,
            isDirectory: false,
            mustExist: false,
          }}
        />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open app" }));
    await waitFor(() => {
      expect(requirePreviewTileContentId(tabId)).toBe(
        workspaceFileTabId(HOST_ID, "/repo", "src/app.ts"),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Open route" }));
    await waitFor(() => {
      expect(requirePreviewTileContentId(tabId)).toBe(
        workspaceFileTabId(HOST_ID, "/repo", "src/route.ts"),
      );
    });
    const pane = requireOnlyPane(tabId);
    expect(pane.tabInstanceIds).toHaveLength(1);
  });

  it("declines a relative file link when no workspace roots are bound (the no-binding failure mode #2 fixes upstream)", () => {
    // With zero roots, a relative link cannot be tied to any workspace, so the
    // policy opens nothing. This is exactly the dead-click a no-binding chat
    // hit before the chat tile started feeding the link policy its composer
    // fallback roots (`useWorkspaceMentionRoots(mentionRoots, true)`); the chat
    // tile now resolves the global fallback so this empty-roots case no longer
    // reaches the provider for an epic-workspace chat.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");

    render(
      <QueryClientProvider client={queryClient}>
        <ChatMarkdownLinkProvider tabId={tabId} workspaceRoots={[]}>
          <LinkButton
            label="Open relative"
            link={{
              path: "src/app.ts",
              line: null,
              col: null,
              isDirectory: false,
              mustExist: false,
            }}
          />
        </ChatMarkdownLinkProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open relative" }));

    expect(previewTabId(tabId)).toBeNull();
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
  });

  it("opens a same-epic artifact preview through the projection waiter with the tab's host as fallback", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-same",
      kind: "spec",
    });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    renderProvider(
      tabId,
      <LinkButton
        label="Open artifact"
        link={{
          path: SAME_EPIC_ARTIFACT_PATH,
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open artifact" }));

    // Resolve the path on the tab's host in the open epic.
    await waitFor(() => {
      expect(mocks.resolveArtifactByPath).toHaveBeenCalledTimes(1);
    });
    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: HOST_ID,
        epicId: OPEN_EPIC_ID,
        filePath: SAME_EPIC_ARTIFACT_PATH,
      }),
    );

    // The preview stays in this epic and falls back to the tab's host.
    await waitFor(() => {
      expect(
        mocks.openProjectedSidebarNodeInTabWhenAvailable,
      ).toHaveBeenCalledTimes(1);
    });
    const openArgs =
      mocks.openProjectedSidebarNodeInTabWhenAvailable.mock.calls[0][0];
    expect(openArgs.nodeId).toBe("artifact-same");
    expect(openArgs.fallbackHostId).toBe(HOST_ID);
    expect(typeof openArgs.openNode).toBe("function");
    expect(mocks.navigate).not.toHaveBeenCalled();
    // It claimed the click without falling through to a file preview.
    expect(previewTabId(tabId)).toBeNull();
  });

  it("opens a Windows-authored artifact link without letting the browser navigate the anchor", async () => {
    // The production crash: the drive-letter bypass in `markdownUrlTransform`
    // only matched a LITERAL `\` or `/` after the colon, but remark hands it a
    // percent-encoded destination (`C:%5CUsers…`). The bypass missed and
    // `defaultUrlTransform` emptied the href as an unsafe `C:` scheme - and
    // `<a href="">` points at the current document, so the click navigated for
    // real and unloaded the whole renderer. The path now renders as a chip
    // button that opens it through the link policy, so the drive prefix is
    // asserted on the path the policy resolves (the exact `filePath` below).
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-dummy-alpha",
      kind: "spec",
    });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    renderProvider(
      tabId,
      <AgentReferenceMarkdown
        isStreaming={false}
        markdown={`- [Dummy Alpha](<${WINDOWS_SAME_EPIC_ARTIFACT_PATH}>)`}
        proseSize="compact"
        quotable={false}
        components={null}
      />,
    );

    const chip = screen.getByRole("button", { name: "Dummy Alpha" });

    // `fireEvent.click` returns false when the handler called `preventDefault`.
    // True means the browser owns the navigation - the renderer reload.
    expect(fireEvent.click(chip)).toBe(false);

    await waitFor(() => {
      expect(mocks.resolveArtifactByPath).toHaveBeenCalledTimes(1);
    });
    expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: HOST_ID,
        epicId: OPEN_EPIC_ID,
        filePath: WINDOWS_SAME_EPIC_RESOLVED_PATH,
      }),
    );

    await waitFor(() => {
      expect(
        mocks.openProjectedSidebarNodeInTabWhenAvailable,
      ).toHaveBeenCalledTimes(1);
    });
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable.mock.calls[0][0].nodeId,
    ).toBe("artifact-dummy-alpha");
  });

  it("resolves an artifact whose chain folder contains a space", async () => {
    // A POSIX artifact link into a folder named "space path test". The parser
    // percent-encodes the space either way - whether the agent wrote `%20`
    // itself or wrapped a literal space in `<>` - so the policy used to receive
    // `space%20path%20test`, which matches no folder in the epic's
    // `folderName -> id` index. The resolve came back null and the click ended
    // in the "Couldn't open link" toast (the tolerable macOS symptom of the
    // same encoding bug that reloads the renderer on Windows).
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-spaced",
      kind: "spec",
    });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    const decodedPath = `/Users/me/.traycer/epics/${OPEN_EPIC_ID}/artifacts/space path test/index.md`;
    renderProvider(
      tabId,
      <AgentReferenceMarkdown
        isStreaming={false}
        markdown={`[Encoded](/Users/me/.traycer/epics/${OPEN_EPIC_ID}/artifacts/space%20path%20test/index.md) [Bracketed](<${decodedPath}>)`}
        proseSize="compact"
        quotable={false}
        components={null}
      />,
    );

    for (const name of ["Encoded", "Bracketed"]) {
      mocks.resolveArtifactByPath.mockClear();
      expect(fireEvent.click(screen.getByRole("button", { name }))).toBe(false);
      await waitFor(() => {
        expect(mocks.resolveArtifactByPath).toHaveBeenCalledWith(
          expect.objectContaining({
            epicId: OPEN_EPIC_ID,
            filePath: decodedPath,
          }),
        );
      });
    }
  });

  it("lets an external click supersede a slow artifact resolution", async () => {
    let resolveArtifact: (
      value: ResolveArtifactByPathResult | null,
    ) => void = () => undefined;
    mocks.resolveArtifactByPath.mockReturnValue(
      new Promise((resolve) => {
        resolveArtifact = resolve;
      }),
    );
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    renderProvider(
      tabId,
      <AgentReferenceMarkdown
        isStreaming={false}
        markdown={`[Artifact](${SAME_EPIC_ARTIFACT_PATH}) [External](https://example.com)`}
        proseSize="compact"
        quotable={false}
        components={null}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Artifact" }));
    await waitFor(() =>
      expect(mocks.resolveArtifactByPath).toHaveBeenCalledTimes(1),
    );
    fireEvent.click(screen.getByRole("link", { name: "External" }));
    await act(async () => {
      resolveArtifact({ artifactId: "stale-artifact", kind: "spec" });
      await Promise.resolve();
    });

    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(previewTabId(tabId)).toBeNull();
  });

  it("navigates and focuses a cross-epic artifact link with a fresh focusedAt", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-cross",
      kind: "ticket",
    });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    const before = Date.now();

    renderProvider(
      tabId,
      <LinkButton
        label="Open foreign artifact"
        link={{
          path: CROSS_EPIC_ARTIFACT_PATH,
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Open foreign artifact" }),
    );

    await waitFor(() => {
      expect(mocks.openOrFocusEpicIntent).toHaveBeenCalledTimes(1);
    });
    const intentInput = mocks.openOrFocusEpicIntent.mock.calls[0][0];
    expect(intentInput.epicId).toBe("epic-other");
    expect(intentInput.focus).toEqual(
      expect.objectContaining({
        focusArtifactId: "artifact-cross",
        focusThreadId: undefined,
        migrationSource: undefined,
      }),
    );
    expect(intentInput.focus.focusedAt).toBeGreaterThanOrEqual(before);
    // Navigation fired; nothing opened in the source tab.
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
    expect(previewTabId(tabId)).toBeNull();
  });

  it("makes an artifact link a no-op when it resolves to null and its index.md is outside the chat roots", async () => {
    // SAME_EPIC_ARTIFACT_PATH lives under ~/.traycer, outside the chat's
    // workspaceRoots (["/repo"]). Before the CL-1 boundary fix the null-resolve
    // fallback synthesized a workspace from the path's dirname and previewed the
    // raw index.md; CL-1 removed that synthesis, so an out-of-root artifact path
    // yields no workspace-file ref and the click degrades to a safe no-op — no
    // pane, no navigation, no projection open. (The degrade-to-file-preview
    // fallback still fires for artifact paths that resolve within a bound root.)
    mocks.resolveArtifactByPath.mockResolvedValue(null);
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");

    renderProvider(
      tabId,
      <LinkButton
        label="Open unresolved"
        link={{
          path: SAME_EPIC_ARTIFACT_PATH,
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open unresolved" }));

    await waitFor(() => {
      expect(mocks.resolveArtifactByPath).toHaveBeenCalledTimes(1);
    });
    // Let the resolve's `.then` null-fallback branch flush, then confirm the
    // out-of-root path opened nothing.
    await waitFor(() => {
      expect(previewTabId(tabId)).toBeNull();
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
  });

  it("treats a non-artifact path as a normal file preview without calling the RPC", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");

    renderProvider(
      tabId,
      <LinkButton
        label="Open file"
        link={{
          path: "src/deep/module.ts",
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open file" }));
    await waitFor(() => {
      expect(requirePreviewTileContentId(tabId)).toBe(
        workspaceFileTabId(HOST_ID, "/repo", "src/deep/module.ts"),
      );
    });
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
  });

  it("uses the chat tab's client for a relative link's existence probe", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    renderProvider(
      tabId,
      <LinkButton
        label="Open app"
        link={{
          path: "src/app.ts",
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open app" }));

    await waitFor(() => {
      expect(mocks.workspaceFileExists).toHaveBeenCalled();
    });
    const [args] = mocks.workspaceFileExists.mock.calls.at(-1) ?? [];
    const client = (args as { readonly client: { readonly request: unknown } })
      .client;
    expect(client.request).toBe(mocks.workspaceRequest);
  });

  it("opens a parent-escaping relative link end-to-end via its resolved absolute target", async () => {
    // Real (unmocked) `candidateWorkspaceFileRefsForRelativeLinkPath` +
    // `firstEagerlyTrueIndex` racing - only the RPC (`fetchWorkspaceFileExists`)
    // is mocked, defaulting every candidate to "exists". `../sibling/app.ts`
    // resolved against the bound root `/repo` escapes it, so the opened ref
    // must be the client-side-resolved absolute target, not a rejected
    // `{ workspacePath: "/repo", filePath: "../sibling/app.ts" }` candidate.
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    renderProvider(
      tabId,
      <LinkButton
        label="Open sibling"
        link={{
          path: "../sibling/app.ts",
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open sibling" }));

    await waitFor(() => {
      expect(requirePreviewTileContentId(tabId)).toBe(
        workspaceFileTabId(HOST_ID, "/sibling", "app.ts"),
      );
    });
  });

  it("opens a directory-shaped relative link end-to-end at its index.md", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    renderProvider(
      tabId,
      <LinkButton
        label="Open dir"
        link={{
          path: "sub-dir/",
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open dir" }));

    await waitFor(() => {
      expect(requirePreviewTileContentId(tabId)).toBe(
        workspaceFileTabId(HOST_ID, "/repo", "sub-dir/index.md"),
      );
    });
  });

  it("records a reveal target on the file content id when a line is present, then opens the preview", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    const contentId = expectedWorkspaceFileContentId("src/app.ts");

    renderProvider(
      tabId,
      <LinkButton
        label="Open line"
        link={{
          path: "src/app.ts",
          line: 1177,
          col: 5,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open line" }));

    // The reveal target is keyed on the (tabId, content id) composite and set
    // before the tab opens, so it lands only on this tab's preview (CL-6).
    await waitFor(() => {
      expect(
        useWorkspaceFileRevealStore.getState().targetsByKey[
          `${tabId}\u0000${contentId}`
        ],
      ).toEqual({ line: 1177, col: 5, nonce: 1 });
    });
    // The file still opens as a normal preview tab.
    expect(requirePreviewTileContentId(tabId)).toBe(contentId);
  });

  it("does not record a reveal target for a file link without a line", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");

    renderProvider(
      tabId,
      <LinkButton
        label="Open plain"
        link={{
          path: "src/app.ts",
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open plain" }));

    expect(useWorkspaceFileRevealStore.getState().targetsByKey).toEqual({});
  });

  it("reuses the same tab and bumps the reveal nonce when a different line is clicked on an open file", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    const contentId = expectedWorkspaceFileContentId("src/app.ts");

    renderProvider(
      tabId,
      <>
        <LinkButton
          label="Line 10"
          link={{
            path: "src/app.ts",
            line: 10,
            col: null,
            isDirectory: false,
            mustExist: false,
          }}
        />
        <LinkButton
          label="Line 20"
          link={{
            path: "src/app.ts",
            line: 20,
            col: null,
            isDirectory: false,
            mustExist: false,
          }}
        />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Line 10" }));
    await waitFor(() => {
      expect(
        useWorkspaceFileRevealStore.getState().targetsByKey[
          `${tabId}\u0000${contentId}`
        ],
      ).toEqual({ line: 10, col: null, nonce: 1 });
    });

    fireEvent.click(screen.getByRole("button", { name: "Line 20" }));
    await waitFor(() => {
      expect(
        useWorkspaceFileRevealStore.getState().targetsByKey[
          `${tabId}\u0000${contentId}`
        ],
      ).toEqual({ line: 20, col: null, nonce: 2 });
    });
    // Same content id -> single tab; the channel re-fires with a bumped nonce.
    expect(requireOnlyPane(tabId).tabInstanceIds).toHaveLength(1);
  });
});

describe("ChatMarkdownLinkProvider file link drags", () => {
  it("lets its links drag on the chat's task, tab, computer and folder", async () => {
    mocks.fileClient = createFileReadHostClient(
      HOST_ID,
      readsOfFiles(["/repo/src/app.ts"]),
      () => null,
    );
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "some-spec",
      kind: "spec",
    });
    // The task already holds the document the resolve names.
    mocks.openProjectedSidebarNodeInTabWhenAvailable.mockImplementation(
      (args) => {
        args.openNode(
          {
            id: args.nodeId,
            instanceId: "some-spec-instance",
            type: "spec",
            name: "Some spec",
            hostId: args.fallbackHostId,
          },
          null,
        );
        return () => undefined;
      },
    );
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
    renderProvider(
      tabId,
      <DragSurface onDrag={onDrag}>
        <AgentReferenceMarkdown
          isStreaming={false}
          markdown={`[the app](src/app.ts) [the spec](${SAME_EPIC_ARTIFACT_PATH})`}
          proseSize="compact"
          quotable={false}
          components={null}
        />
      </DragSurface>,
    );

    // The pointer arriving is what asks what each link opens.
    const link = screen.getByRole("link", { name: "the app" });
    fireEvent.pointerEnter(link);
    await waitFor(() => expect(link.classList).toContain("cursor-grab"));
    dragWithMouse(link, document.body);
    const chip = screen.getByRole("button", { name: "the spec" });
    fireEvent.pointerEnter(chip);
    await waitFor(() => expect(chip.classList).toContain("cursor-grab"));
    dragWithMouse(chip, document.body);

    expect(onDrag.mock.calls).toMatchObject([
      [
        {
          kind: WORKSPACE_FILE_DND_TYPE,
          epicId: OPEN_EPIC_ID,
          viewTabId: tabId,
          ref: {
            hostId: HOST_ID,
            workspacePath: "/repo",
            filePath: "src/app.ts",
          },
          reveal: undefined,
        },
      ],
      [
        {
          kind: CHAT_ARTIFACT_DND_TYPE,
          epicId: OPEN_EPIC_ID,
          viewTabId: tabId,
          artifact: {
            id: "some-spec",
            type: "spec",
            name: "Some spec",
            hostId: HOST_ID,
          },
        },
      ],
    ]);
    // Pointing at the links opened neither.
    expect(previewTabId(tabId)).toBeNull();
  });

  it("finds a file written since a pointer over its link found none", async () => {
    const { fetchWorkspaceFileExists } = await vi.importActual<
      typeof import("@/lib/host/probe-workspace-file-exists")
    >("@/lib/host/probe-workspace-file-exists");
    mocks.workspaceFileExists.mockImplementation(fetchWorkspaceFileExists);
    let written = false;
    const read = vi.fn(() => Promise.resolve(written ? "x" : null));
    mocks.fileClient = createFileReadHostClient(HOST_ID, read, () => null);
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    const { queryClient } = renderProvider(
      tabId,
      <AgentReferenceMarkdown
        isStreaming={false}
        markdown="[the app](src/app.ts)"
        proseSize="compact"
        quotable={false}
        components={null}
      />,
    );
    const link = screen.getByRole("link", { name: "the app" });
    fireEvent.pointerEnter(link);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(read).toHaveBeenCalled();

    written = true;
    fireEvent.click(link);

    await waitFor(() =>
      expect(requirePreviewTileContentId(tabId)).toBe(
        expectedWorkspaceFileContentId("src/app.ts"),
      ),
    );
  });
});
