/**
 * A comment on a chat turn's page, raised during a hold of the task's index:
 * the box takes the text and no create leaves.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ArtifactRow } from "@/components/chat/segments/artifact-row";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  confirmedHead,
  placed,
} from "@/components/epic-canvas/renderers/__tests__/index-lane-session-reads";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  createCommentHost,
  type CommentHost,
} from "@/components/comments/__tests__/comment-write-fence-support";
import {
  composerEditorAt,
  settle,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { ChatFindForceTileInstanceIdContext } from "@/stores/chats/chat-find-force-store-context";
import {
  HEAD_SHA,
  STAMP,
  makeArtifactReadClient,
  scopeWithClient,
} from "./artifact-row-fixtures";

const EPIC_ID = "epic-card-comment-fence";
const TAB_ID = "tab-card-comment-fence";
const TEXT = "Needs attention";

const mocks = vi.hoisted(() => ({
  sessionClient: null as HostClient<
    import("@/lib/host").HostRpcRegistry
  > | null,
  openTile: vi.fn(() => null),
}));

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: () => <div data-testid="sandbox-frame" />,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));
vi.mock("@/components/html-artifact/html-artifact-download-button", () => ({
  HtmlArtifactDownloadButton: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostQuery: () => ({
    data: undefined,
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => [],
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.sessionClient,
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

const SCOPE = {
  ...scopeWithClient(
    makeArtifactReadClient(() =>
      Promise.reject(new Error("the frame shim reads nothing")),
    ),
  ),
  epicId: EPIC_ID,
};

let rig: IndexLaneRig;
let host: CommentHost;

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
      { userId: "viewer", username: "viewer" },
      [],
    );
  // A host below 1.4, so the box sends its comment itself.
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "epic.createCommentThread": { major: 1, minor: 2 },
  });
  host = createCommentHost();
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  mocks.sessionClient = host.client;
  setTestEpicSessionHostClientResolver(() => host.client);
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  resetNegotiatedManifests();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  mocks.sessionClient = null;
});

/** The turn's inline row for the HTML page `page`, inside `viewTabId`. */
function renderRow(viewTabId: string | null): void {
  rig.lane.upsert([
    placed(
      {
        id: "page",
        kind: "html",
        folderName: "report",
        layout: "folder",
        relativePath: null,
        parentId: null,
      },
      confirmedHead({ "index.html": HEAD_SHA }, 2_000),
    ),
  ]);
  render(
    <rig.Wrapper>
      <WhenSessionOpen>
        <TooltipProvider>
          <ChatFindForceTileInstanceIdContext value="chat-tile">
            <EpicViewTabContext value={viewTabId}>
              <TabHostContext.Provider value="host-1">
                <ChatAttachmentScopeContext.Provider value={SCOPE}>
                  <ArtifactRow
                    toolCallId="tool-call-1"
                    artifact={{
                      ...STAMP,
                      artifactId: "page",
                      title: "Report",
                    }}
                    fallback={<div data-testid="fallback" />}
                  />
                </ChatAttachmentScopeContext.Provider>
              </TabHostContext.Provider>
            </EpicViewTabContext>
          </ChatFindForceTileInstanceIdContext>
        </TooltipProvider>
      </WhenSessionOpen>
    </rig.Wrapper>,
  );
}

function holdIndex(): void {
  act(() => rig.lane.setIndexConfirmed(false));
  expect(
    getEpicSessionController().readArtifactIndexSession(EPIC_ID),
  ).toBeNull();
}

/** Raises the card's page and opens the box of a comment on the whole page. */
async function raiseAndOpenBox(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Expand" }));
  await screen.findByRole("dialog");
  act(() =>
    useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
      draftId: "draft-1",
      tileId: "chat-tile",
      commentCardId: "tool-call-1",
      artifactId: "page",
      artifactType: "html",
      anchor: { kind: "artifact" },
      quotedText: "",
      rect: { x: 10, y: 10, width: 100, height: 20 },
      selection: null,
      retargeted: false,
    }),
  );
  await screen.findByRole("button", { name: /^Comment$/ });
  typeIntoEditor(composerEditorAt(0), TEXT);
}

const commentButton = (): HTMLButtonElement =>
  screen.getByRole<HTMLButtonElement>("button", { name: /^Comment$/ });

const sent = (): string[] => host.sent.map((write) => write.method);

describe("a comment on a chat turn's page, raised in the chat", () => {
  it("sends the comment while the page stands", async () => {
    renderRow(TAB_ID);
    await screen.findByTestId("sandbox-frame");

    await raiseAndOpenBox();
    await waitFor(() => expect(commentButton().disabled).toBe(false));
    fireEvent.click(commentButton());

    await waitFor(() => expect(sent()).toEqual(["create"]));
  });

  it("sends no create when raised during a hold, and keeps the text", async () => {
    renderRow(TAB_ID);
    await screen.findByTestId("sandbox-frame");

    holdIndex();
    await raiseAndOpenBox();

    expect(commentButton().disabled).toBe(true);
    fireEvent.click(commentButton());
    act(() => {
      composerEditorAt(0).commands.keyboardShortcut("Mod-Enter");
    });
    await settle();
    expect(sent()).toEqual([]);
    expect(composerEditorAt(0).getText()).toBe(TEXT);
  });
});
