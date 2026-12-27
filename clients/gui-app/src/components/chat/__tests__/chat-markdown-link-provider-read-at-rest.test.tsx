// A chat Traycer cloud serves (its computer is offline, or it is at rest): the
// REAL link provider and policy resolve an artifact link against the open
// task's projection, and open a workspace file link without asking the chat's
// computer anything. The chat is read from the cloud when its attachment scope
// names the pool, which is how `useChatReadAtRest` answers.
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { use, type ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { ChatMarkdownLinkProvider } from "@/components/chat/chat-markdown-link-provider";
import { workspaceFileTabId } from "@/components/epic-canvas/workspace-file/workspace-file-ref";
import { MarkdownLinkContext } from "@/markdown/links/markdown-link-context";
import type { MarkdownFileLink } from "@/markdown/links/markdown-link-context";
import type { FetchResolveArtifactByPathArgs } from "@/lib/host/resolve-artifact-by-path";
import type { FetchWorkspaceFileExistsArgs } from "@/lib/host/probe-workspace-file-exists";
import type { ProjectedSidebarNodeOpenArgs } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import type { ResolveArtifactByPathResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useWorkspaceFileRevealStore } from "@/stores/epics/canvas/workspace-file-reveal-store";

const HOST_ID = "host-1";
const OPEN_EPIC_ID = "epic-open";
const ARTIFACT_ID = "artifact-projected";

const SPEC: ArtifactProjection = {
  id: ARTIFACT_ID,
  kind: "spec",
  title: "Some spec",
  folderName: "some-spec",
  parentId: null,
  artifactRoomId: null,
  createdAt: 1,
  updatedAt: 1,
  status: null,
  createdManually: false,
};
const PROJECTED_ARTIFACTS: readonly ArtifactProjection[] = [
  SPEC,
  {
    ...SPEC,
    id: "artifact-html",
    kind: "html",
    folderName: "nested-html",
    parentId: SPEC.id,
  },
  {
    ...SPEC,
    id: "artifact-canvas",
    kind: "canvas",
    folderName: "nested-canvas",
    parentId: "artifact-html",
  },
  { ...SPEC, id: "child", folderName: "child", parentId: "artifact-html" },
  { ...SPEC, id: "loose", layout: "file", relativePath: "notes/readme.md" },
  { ...SPEC, id: "first", folderName: "duplicate", parentId: "artifact-html" },
  { ...SPEC, id: "second", folderName: "duplicate", parentId: "artifact-html" },
];
const EPIC_HANDLE = {
  epicId: OPEN_EPIC_ID,
  store: {
    getState: () => ({
      artifactRecordMode: WHOLE_LIST_MODE,
      writeSessionEnded: false,
      accessLost: false,
      epicDeleted: null,
      artifacts: {
        byId: Object.fromEntries(
          PROJECTED_ARTIFACTS.map((artifact) => [artifact.id, artifact]),
        ),
        allIds: PROJECTED_ARTIFACTS.map((artifact) => artifact.id),
      },
    }),
    subscribe: vi.fn(),
  },
};

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  navigate: vi.fn(),
  workspaceRequest:
    vi.fn<(method: string, payload: unknown) => Promise<unknown>>(),
  resolveArtifactByPath:
    vi.fn<
      (
        args: FetchResolveArtifactByPathArgs,
      ) => Promise<ResolveArtifactByPathResult | null>
    >(),
  openProjectedSidebarNodeInTabWhenAvailable:
    vi.fn<(args: ProjectedSidebarNodeOpenArgs) => () => void>(),
  workspaceFileExists: vi.fn<
    (args: FetchWorkspaceFileExistsArgs) => Promise<boolean>
  >(() => Promise.resolve(true)),
}));

vi.mock("sonner", () => ({ toast: mocks.toast }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useRouter: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => HOST_ID,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({ request: mocks.workspaceRequest }),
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
vi.mock("@/lib/host/probe-workspace-file-exists", () => ({
  fetchWorkspaceFileExists: (args: FetchWorkspaceFileExistsArgs) =>
    mocks.workspaceFileExists(args),
}));
vi.mock("@/components/epic-canvas/sidebar/open-projected-sidebar-node", () => ({
  openProjectedSidebarNodeInTabWhenAvailable: (
    args: ProjectedSidebarNodeOpenArgs,
  ) => mocks.openProjectedSidebarNodeInTabWhenAvailable(args),
}));

const ARTIFACT_LINK_PATH = `/Users/me/.traycer/epics/${OPEN_EPIC_ID}/artifacts/some-spec/index.md`;

// The chat's computer is the tab's bound host; the cloud serves the chat. The
// chat tile reads the computer's reachability once and carries it in the scope.
function cloudServedScope(
  computerOutOfReach: boolean,
): ChatAttachmentScopeValue {
  return {
    epicId: OPEN_EPIC_ID,
    chatId: "chat-1",
    hostId: HOST_ID,
    servingHostId: POOL_HOST_ID,
    computerOutOfReach,
    imageWaitsFor: null,
    hostVersion: null,
    client: null,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  mocks.toast.mockReset();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useWorkspaceFileRevealStore.setState({ targetsByKey: {} }, true);
  mocks.navigate.mockReset();
  mocks.workspaceRequest.mockReset();
  mocks.resolveArtifactByPath.mockReset();
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockReset();
  mocks.openProjectedSidebarNodeInTabWhenAvailable.mockReturnValue(
    () => undefined,
  );
  mocks.workspaceFileExists.mockReset();
  mocks.workspaceFileExists.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

function LinkButton(props: {
  readonly label: string;
  readonly link: MarkdownFileLink;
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

function renderProvider(
  tabId: string,
  computerOutOfReach: boolean,
  children: ReactNode,
): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ChatAttachmentScopeContext value={cloudServedScope(computerOutOfReach)}>
        <ChatMarkdownLinkProvider tabId={tabId} workspaceRoots={["/repo"]}>
          {children}
        </ChatMarkdownLinkProvider>
      </ChatAttachmentScopeContext>
    </QueryClientProvider>,
  );
}

function previewTileContentId(tabId: string): string | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const panes = collectPanes(canvas.root);
  const previewTabId = panes.length === 1 ? panes[0].previewTabId : null;
  return previewTabId === null
    ? null
    : (canvas.tilesByInstanceId[previewTabId]?.id ?? null);
}

describe("chat links in a chat read from Traycer cloud", () => {
  const root = `/repo/epics/${OPEN_EPIC_ID}/artifacts`;
  const bundle = `${root}/some-spec/nested-html`;

  function clickArtifactLink(path: string, offline: boolean): string {
    const tabId = useEpicCanvasStore
      .getState()
      .openEpicTab(OPEN_EPIC_ID, "Epic");
    renderProvider(
      tabId,
      offline,
      <LinkButton
        label="Open artifact"
        link={{
          path,
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open artifact" }));
    return tabId;
  }

  it.each([
    [ARTIFACT_LINK_PATH, ARTIFACT_ID],
    [`${bundle}/assets/app.js`, "artifact-html"],
    [`${bundle}/nested-canvas/canvas.json`, "artifact-canvas"],
    [`${bundle}/child/index.md`, "child"],
    [`${root}/notes/readme.md`, "loose"],
  ] as const)("opens the offline projection for %s", (path, expectedId) => {
    const tabId = clickArtifactLink(path, true);
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable.mock.calls.map(
        ([args]) => args.nodeId,
      ),
    ).toEqual([expectedId]);
    expect(previewTileContentId(tabId)).toBeNull();
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    expect(mocks.workspaceRequest).not.toHaveBeenCalled();
  });

  it.each([
    `${root}/missing/index.md`,
    "/repo/epics/epic-other/artifacts/some-spec/nested-html/assets/app.js",
    `${bundle}/duplicate/index.md`,
    `${bundle}/child/unowned.txt`,
  ])(
    "reports an offline path with no unique owner in this task (%s)",
    (path) => {
      const tabId = clickArtifactLink(path, true);
      expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
      expect(previewTileContentId(tabId)).toBeNull();
      expect(
        mocks.openProjectedSidebarNodeInTabWhenAvailable,
      ).not.toHaveBeenCalled();
      expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
      expect(mocks.workspaceRequest).not.toHaveBeenCalled();
    },
  );

  it("respects a denial even when the same path is projected", async () => {
    mocks.resolveArtifactByPath.mockRejectedValue(new Error("denied"));
    const tabId = clickArtifactLink(`${root}/some-spec/index.md`, false);
    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
    });
    expect(previewTileContentId(tabId)).toBeNull();
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable,
    ).not.toHaveBeenCalled();
  });

  it("opens a workspace file link's tile without probing the computer, when the computer is unreachable", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    renderProvider(
      tabId,
      true,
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
      expect(previewTileContentId(tabId)).toBe(
        workspaceFileTabId(HOST_ID, "/repo", "src/deep/module.ts"),
      );
    });
    expect(mocks.workspaceFileExists).not.toHaveBeenCalled();
    expect(mocks.workspaceRequest).not.toHaveBeenCalled();
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
  });

  it("still resolves an artifact link on the computer when the cloud serves a chat its reachable computer evicted", async () => {
    mocks.resolveArtifactByPath.mockResolvedValue({
      artifactId: "artifact-from-computer",
      kind: "spec",
    });
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    renderProvider(
      tabId,
      false,
      <LinkButton
        label="Open artifact"
        link={{
          path: ARTIFACT_LINK_PATH,
          line: null,
          col: null,
          isDirectory: false,
          mustExist: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open artifact" }));

    await waitFor(() => {
      expect(
        mocks.openProjectedSidebarNodeInTabWhenAvailable,
      ).toHaveBeenCalledTimes(1);
    });
    expect(mocks.resolveArtifactByPath).toHaveBeenCalledTimes(1);
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable.mock.calls[0][0].nodeId,
    ).toBe("artifact-from-computer");
  });
});
