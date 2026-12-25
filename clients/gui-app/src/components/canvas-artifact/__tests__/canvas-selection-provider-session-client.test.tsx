import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { use } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { composerEditorAt } from "@/components/comments/__tests__/comment-submit-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

// A chat tile's HTML artifact row mounts the selection provider under a tab
// bound to the chat's computer for life, while the task's session may be on
// Traycer cloud. Comments belong to the task session, so the two peers are
// distinct requesters and each records what reaches it.

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "html-1";
const COMPUTER_HOST_ID = "computer-a";

const peers = vi.hoisted(() => ({
  tabClient: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => peers.tabClient,
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicCommentRoomAvailability: () => ({ kind: "available" }),
}));

interface Peer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
}

function peerAt(hostId: string, queryClient: QueryClient): Peer {
  const entry = { ...mockLocalHostEntry, hostId };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `req-${hostId}`,
    handlers: {
      "epic.createCommentThread": () => ({
        threadId: `thread-${hostId}`,
        commentId: "comment-1",
      }),
      "epic.listCommentThreads": () => ({ threads: [] }),
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (candidate) => (candidate === hostId ? entry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return { client: spine.createRequester(entry), messenger };
}

function methodsAt(peer: Peer): string[] {
  return peer.messenger.calls.map((call) => call.method);
}

/** What the chat row's surface gives the provider's events: the page's frame, a pin and its draft box. */
function ChatRowSurface() {
  const events = use(CanvasFrameEventsContext);
  if (events === null) throw new Error("Expected the provider's events");
  return (
    <>
      <button
        type="button"
        onClick={() =>
          events.onPaneComment?.({
            screen: { x: 10, y: 10 },
            canvas: { x: 1, y: 2 },
            page: "index.html",
            on: null,
          })
        }
      >
        Pin a comment
      </button>
      <iframe title="Page" />
      {events.renderCommentDraft?.()}
    </>
  );
}

let queryClient: QueryClient;
let handle: OpenEpicStoreHandle;
let computer: Peer;
let pool: Peer;

beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  queryClient = createAppQueryClient();
  computer = peerAt(COMPUTER_HOST_ID, queryClient);
  pool = peerAt(POOL_HOST_ID, queryClient);
  peers.tabClient = computer.client;
  for (const hostId of [COMPUTER_HOST_ID, POOL_HOST_ID]) {
    recordNegotiatedHostManifest(hostId, {
      "epic.createCommentThread": { major: 1, minor: 3 },
      "epic.listCommentThreads": { major: 1, minor: 1 },
    });
  }
  handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
});

afterEach(() => {
  cleanup();
  handle.dispose();
  queryClient.clear();
  peers.tabClient = null;
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  useAnchoredDraftStore.setState(useAnchoredDraftStore.getInitialState());
  useCommentThreadsStore.setState(useCommentThreadsStore.getInitialState());
});

function renderChatRow(): void {
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <EpicSessionHostClientContext.Provider value={pool.client}>
            <TabHostContext.Provider value={COMPUTER_HOST_ID}>
              <CanvasSelectionProvider
                draftOwner="chat-tile"
                epicId={EPIC_ID}
                artifactId={ARTIFACT_ID}
                artifactTitle="Site"
                artifactType="html"
                hostId={COMPUTER_HOST_ID}
                viewTabId="tab-1"
              >
                <ChatRowSurface />
              </CanvasSelectionProvider>
            </TabHostContext.Provider>
          </EpicSessionHostClientContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** A comment opened on the page, with words typed into it. */
async function writeComment(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Pin a comment" }));
  await screen.findByRole("dialog", { name: "New comment" });
  composerEditorAt(0).commands.insertContent("Looks good");
}

describe("<CanvasSelectionProvider /> under a chat tile bound to a computer", () => {
  it("lists and creates comments through the task's session, and sends the chat's computer nothing", async () => {
    renderChatRow();

    await waitFor(() => {
      expect(methodsAt(pool)).toContain("epic.listCommentThreads");
    });

    await writeComment();
    fireEvent.click(await screen.findByRole("button", { name: /^Comment/ }));

    await waitFor(() => {
      expect(methodsAt(pool)).toContain("epic.createCommentThread");
    });
    expect(
      pool.messenger.calls.filter(
        (call) => call.method === "epic.createCommentThread",
      ),
    ).toHaveLength(1);
    expect(methodsAt(computer)).toEqual([]);
  });

  // A page that takes the keyboard reaches the app as a press on its frame.
  it("asks before a press on the page's frame drops the words typed on it", async () => {
    renderChatRow();
    await writeComment();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    onTestFinished(() => confirm.mockRestore());

    fireEvent.pointerDown(screen.getByTitle("Page"));

    expect(confirm).toHaveBeenCalledOnce();
    expect(composerEditorAt(0).getText()).toBe("Looks good");
  });
});
