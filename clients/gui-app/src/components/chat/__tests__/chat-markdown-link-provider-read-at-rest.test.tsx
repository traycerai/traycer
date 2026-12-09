// A chat Traycer cloud serves (its computer is offline, or it is at rest): the
// REAL link provider and policy resolve an artifact link against the open
// task's projection, and open a workspace file link without asking the chat's
// computer anything. The chat is read from the cloud when its attachment scope
// names the pool, which is how `useChatReadAtRest` answers.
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
const EPIC_HANDLE = {
  store: {
    getState: () => ({
      artifacts: { byId: { [ARTIFACT_ID]: SPEC }, allIds: [ARTIFACT_ID] },
    }),
    subscribe: vi.fn(),
  },
};

const mocks = vi.hoisted(() => ({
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
  tabHostId: { current: "host-1" },
  workspaceFileExists: vi.fn<
    (args: FetchWorkspaceFileExistsArgs) => Promise<boolean>
  >(() => Promise.resolve(true)),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  useRouter: () => null,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => mocks.tabHostId.current,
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
    hostId: mocks.tabHostId.current,
    servingHostId: POOL_HOST_ID,
    computerOutOfReach,
    hostVersion: null,
    client: null,
  };
}

beforeEach(() => {
  mocks.tabHostId.current = HOST_ID;
  window.localStorage.clear();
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
  it("opens an artifact link from the task's projection and asks the computer nothing, when the computer is unreachable", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    renderProvider(
      tabId,
      true,
      <LinkButton
        label="Open artifact"
        link={{
          path: ARTIFACT_LINK_PATH,
          line: null,
          col: null,
          isDirectory: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open artifact" }));

    await waitFor(() => {
      expect(
        mocks.openProjectedSidebarNodeInTabWhenAvailable,
      ).toHaveBeenCalledTimes(1);
    });
    const openArgs =
      mocks.openProjectedSidebarNodeInTabWhenAvailable.mock.calls[0][0];
    expect(openArgs.nodeId).toBe(ARTIFACT_ID);
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    expect(mocks.workspaceRequest).not.toHaveBeenCalled();
  });

  it("opens an artifact link from the task's projection and asks no peer, when the tile is bound to Traycer cloud", async () => {
    // A tile bound to the cloud sets the scope's flag itself (see
    // chat-tile-read-at-rest.test.tsx); the provider reads only the flag.
    mocks.tabHostId.current = POOL_HOST_ID;
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    renderProvider(
      tabId,
      true,
      <LinkButton
        label="Open artifact"
        link={{
          path: ARTIFACT_LINK_PATH,
          line: null,
          col: null,
          isDirectory: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open artifact" }));

    await waitFor(() => {
      expect(
        mocks.openProjectedSidebarNodeInTabWhenAvailable,
      ).toHaveBeenCalledTimes(1);
    });
    expect(
      mocks.openProjectedSidebarNodeInTabWhenAvailable.mock.calls[0][0].nodeId,
    ).toBe(ARTIFACT_ID);
    expect(mocks.resolveArtifactByPath).not.toHaveBeenCalled();
    expect(mocks.workspaceRequest).not.toHaveBeenCalled();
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
