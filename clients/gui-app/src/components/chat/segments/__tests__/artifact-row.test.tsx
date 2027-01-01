import { useEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
  hashKey,
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  EpicListHtmlArtifactVersionsResponse,
  HtmlArtifactVersion,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import type { EpicReadArtifactObjectResponse } from "@traycer/protocol/host/epic/artifact-objects";
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentReadClient,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ChatFindForceTileInstanceIdContext } from "@/stores/chats/chat-find-force-store-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import type { SandboxFrameProps } from "@/components/sandbox/sandbox-frame";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { SandboxStatus } from "@/lib/sandbox/bridge-host";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import type {
  ArtifactProjection,
  ArtifactsSlice,
  DeletedArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { mentionAttachmentFromAttrs } from "@/lib/composer/tiptap-json-content";
import { ArtifactRow } from "@/components/chat/segments/artifact-row";
import {
  ARTIFACT_ID,
  HEAD_SHA,
  OTHER_SHA,
  SCOPE_BASE,
  STAMP,
  STAMP_SHA,
  UNKNOWN_SHA,
  makeArtifactReadClient,
  savedVersion,
  scopeWithClient,
} from "./artifact-row-fixtures";
import {
  CHAT_ARTIFACT_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";

const HEAD_BYTES_BASE64 = "aGVhZCBieXRlcw=="; // "head bytes"
const HEAD_BYTES_LENGTH = 10;

const PROJECTION: ArtifactProjection = {
  id: ARTIFACT_ID,
  kind: "html",
  title: "My Artifact",
  folderName: "my-artifact",
  parentId: null,
  artifactRoomId: null,
  createdAt: 1_000,
  updatedAt: 1_000,
  status: null,
  createdManually: false,
  layout: "folder",
};

const PROJECTION_WITH_HEAD: ArtifactProjection = {
  ...PROJECTION,
  head: {
    files: {
      "index.html": {
        sha256: HEAD_SHA,
        byteLength: HEAD_BYTES_LENGTH,
        mediaType: "text/html",
        status: "published",
      },
    },
    capturedAt: 2_000,
  },
};

/** Live head is the same bundle the card stamped, so Expand must open Latest. */
const PROJECTION_STAMP_IS_HEAD: ArtifactProjection = {
  ...PROJECTION,
  head: {
    files: {
      "index.html": {
        sha256: STAMP_SHA,
        byteLength: 100,
        mediaType: "text/html",
        status: "published",
      },
    },
    capturedAt: 1_000,
  },
};

/** The stamped files, under the instant the task gave them afterwards. */
const PROJECTION_STAMP_FILES_ARE_HEAD: ArtifactProjection = {
  ...PROJECTION,
  head: {
    files: {
      "index.html": {
        sha256: STAMP_SHA,
        byteLength: 100,
        mediaType: "text/html",
        status: "published",
      },
    },
    capturedAt: 2_000,
  },
};

const EMPTY_ARTIFACTS: ArtifactsSlice = { byId: {}, allIds: [] };
const EMPTY_DELETED: DeletedArtifactsSlice = { byId: {}, allIds: [] };

interface FakeEpicRowState {
  readonly artifacts: ArtifactsSlice;
  readonly deletedArtifacts: DeletedArtifactsSlice;
}

const storeMocks = vi.hoisted(() => {
  const state: { current: FakeEpicRowState } = {
    current: {
      artifacts: { byId: {}, allIds: [] },
      deletedArtifacts: { byId: {}, allIds: [] },
    },
  };
  return state;
});

vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useEpicStore: (selector: (state: FakeEpicRowState) => unknown) =>
    selector(storeMocks.current),
}));

const expandMocks = vi.hoisted(() => ({
  openTile: vi.fn<(intent: TileOpenIntent) => null>(() => null),
  coarsePointer: { current: false },
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: expandMocks.openTile }),
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => expandMocks.coarsePointer.current,
}));

// The real button drives a mutation over the file-save host; this suite only
// needs to know which bundle and host the row binds it to.
vi.mock("@/components/html-artifact/html-artifact-download-button", () => ({
  HtmlArtifactDownloadButton: (props: {
    source: {
      artifactId: string;
      manifest: { files: Record<string, { sha256: string }> };
    };
    title: string;
    hostId: string;
  }) => (
    <button
      type="button"
      aria-label="Download"
      data-testid="download-stub"
      data-host-id={props.hostId}
      data-artifact-id={props.source.artifactId}
      data-entry-sha256={props.source.manifest.files["index.html"].sha256}
    />
  ),
}));

// A task view's card reads its version history and the comment machinery
// through the host; those boundaries are fed here and everything between them
// runs for real.
const historyMocks = vi.hoisted(() => ({
  page: null as EpicListHtmlArtifactVersionsResponse | null,
  /** Answers any read with a cursor. */
  olderPage: null as EpicListHtmlArtifactVersionsResponse | null,
}));
const commentsFlag = vi.hoisted(() => ({ enabled: true }));
const NO_COMMENT_THREADS = vi.hoisted(() => []);

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  // The entry the newest page is filed under below, which an older page reads
  // the current version's number from.
  useHostQueryEntryHash: () => hashKey(["artifact-row-test-history", null]),
  useHostQuery: (args: {
    readonly params: { readonly before: string | undefined };
    readonly options: { readonly enabled: boolean };
  }) => {
    const { before } = args.params;
    const page =
      before === undefined ? historyMocks.page : historyMocks.olderPage;
    if (page === null && args.options.enabled)
      throw new Error("This test fed no version history.");
    return useQuery(
      queryOptions<EpicListHtmlArtifactVersionsResponse>({
        queryKey: ["artifact-row-test-history", before ?? null],
        queryFn: () =>
          page === null
            ? Promise.reject(new Error("This test fed no version history."))
            : Promise.resolve(page),
        initialData: page ?? undefined,
        staleTime: Infinity,
        enabled: args.options.enabled,
      }),
    );
  },
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => commentsFlag.enabled,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => NO_COMMENT_THREADS,
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: () => null,
}));

interface CapturedFrame {
  readonly source: SandboxFrameProps["source"];
  readonly height: number | null;
  readonly onStatus: (status: SandboxStatus) => void;
  readonly onSize: SandboxFrameProps["onSize"];
  readonly pageNavigation: SandboxFrameProps["pageNavigation"];
}

const sandboxFrameMocks = vi.hoisted(() => {
  const captured: { renders: CapturedFrame[]; mounts: number } = {
    renders: [],
    mounts: 0,
  };
  return captured;
});

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => {
    // Every render pushes a `renders` entry, but `mounts` only grows on an
    // actual mount (empty-deps effect) - the distinction a `key` change
    // (generation bump) relies on, and what the crash test below has to
    // prove rather than infer from "the mock ran again".
    useEffect(() => {
      sandboxFrameMocks.mounts += 1;
    }, []);
    sandboxFrameMocks.renders.push({
      source: props.source,
      height: props.height,
      onStatus: props.onStatus,
      onSize: props.onSize,
      pageNavigation: props.pageNavigation,
    });
    return <div data-testid="sandbox-frame-mock" />;
  },
}));

type ArtifactSandboxSource = Extract<
  SandboxFrameProps["source"],
  { readonly kind: "artifact" }
>;

interface ArtifactFrame {
  readonly source: ArtifactSandboxSource;
  readonly height: number | null;
  readonly onStatus: (status: SandboxStatus) => void;
  readonly onSize: SandboxFrameProps["onSize"];
  readonly pageNavigation: SandboxFrameProps["pageNavigation"];
}

/**
 * Narrows the latest captured frame to the artifact-kind shape every test
 * here actually needs, or throws - never a silent early return that would
 * let a wrong-kind or absent frame read as a passing test.
 */
function requireArtifactFrame(frame: CapturedFrame | undefined): ArtifactFrame {
  if (frame === undefined) {
    throw new Error(
      "Expected the mocked sandbox frame to have rendered, but it never did.",
    );
  }
  if (frame.source.kind !== "artifact") {
    throw new Error(
      `Expected an artifact sandbox source, got "${frame.source.kind}".`,
    );
  }
  return {
    source: frame.source,
    height: frame.height,
    onStatus: frame.onStatus,
    onSize: frame.onSize,
    pageNavigation: frame.pageNavigation,
  };
}

function latestArtifactFrame(): ArtifactFrame {
  return requireArtifactFrame(sandboxFrameMocks.renders.at(-1));
}

/** The stamped object is evicted; the live head's sha serves real bytes; any other sha is a test-setup bug. */
function makeEvictionClient(): ChatAttachmentReadClient {
  return makeArtifactReadClient((params) => {
    if (params.sha256 === STAMP_SHA) {
      return Promise.resolve({ kind: "unavailable", reason: "missing" });
    }
    if (params.sha256 === HEAD_SHA) {
      return Promise.resolve({
        kind: "bytes",
        bytesBase64: HEAD_BYTES_BASE64,
        offset: 0,
        totalBytes: HEAD_BYTES_LENGTH,
        mediaType: "text/html",
      });
    }
    return Promise.reject(
      new Error(`Unexpected sha256 in this test: ${params.sha256}`),
    );
  });
}

function renderRow(
  scope: ChatAttachmentScopeValue | null,
  stamp: ToolCallArtifactStamp,
) {
  const queryClient = new QueryClient();
  return render(
    <ChatAttachmentScopeContext.Provider value={scope}>
      <ArtifactRow
        toolCallId="tool-call-1"
        artifact={stamp}
        fallback={<div data-testid="fallback">fallback</div>}
      />
    </ChatAttachmentScopeContext.Provider>,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          <ChatFindForceTileInstanceIdContext value="chat-tile">
            <TabHostContext.Provider value="host-1">
              {children}
            </TabHostContext.Provider>
          </ChatFindForceTileInstanceIdContext>
        </QueryClientProvider>
      ),
    },
  );
}

function rerenderRow(
  rerender: (ui: ReactNode) => void,
  scope: ChatAttachmentScopeValue | null,
  stamp: ToolCallArtifactStamp,
) {
  rerender(
    <ChatAttachmentScopeContext.Provider value={scope}>
      <ArtifactRow
        toolCallId="tool-call-1"
        artifact={stamp}
        fallback={<div data-testid="fallback">fallback</div>}
      />
    </ChatAttachmentScopeContext.Provider>,
  );
}

function neverRespond(): Promise<EpicReadArtifactObjectResponse> {
  return new Promise(() => undefined);
}

function lastOpenedIntent(): TileOpenIntent {
  const intent = expandMocks.openTile.mock.calls.at(-1)?.[0];
  if (intent === undefined)
    throw new Error("Expected Open in panel to open a tile.");
  return intent;
}

beforeEach(() => {
  storeMocks.current = {
    artifacts: EMPTY_ARTIFACTS,
    deletedArtifacts: EMPTY_DELETED,
  };
  sandboxFrameMocks.renders = [];
  sandboxFrameMocks.mounts = 0;
  expandMocks.openTile.mockClear();
  expandMocks.coarsePointer.current = false;
  historyMocks.page = null;
  historyMocks.olderPage = null;
  commentsFlag.enabled = true;
});

afterEach(() => {
  cleanup();
  useComposerDraftStore.setState({ drafts: {} });
});

/** The version the stamp captured, as the artifact's history lists it. */
const V1 = savedVersion(1, STAMP_SHA, 100, 1_000);
const V2 = savedVersion(2, OTHER_SHA, 20, 1_500);
/** What `PROJECTION_WITH_HEAD` serves now. */
const V3 = savedVersion(3, HEAD_SHA, HEAD_BYTES_LENGTH, 2_000);

/** The history page the host answers with, newest first; the first row is the current version. */
function historyOf(
  versions: readonly HtmlArtifactVersion[],
): EpicListHtmlArtifactVersionsResponse {
  return {
    versions: [...versions],
    nextCursor: null,
    currentVersionNumber: versions[0].versionNumber,
  };
}

/** The row inside a task's view tab and tile host; `null` renders it outside a task view. */
function taskTree(
  viewTabId: string | null,
  scope: ChatAttachmentScopeValue,
  stamp: ToolCallArtifactStamp,
): ReactNode {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <ChatFindForceTileInstanceIdContext value="chat-tile">
          <EpicViewTabContext.Provider value={viewTabId}>
            <TabHostContext.Provider value="host-1">
              <ChatAttachmentScopeContext.Provider value={scope}>
                <ArtifactRow
                  toolCallId="tool-call-1"
                  artifact={stamp}
                  fallback={<div data-testid="fallback">fallback</div>}
                />
              </ChatAttachmentScopeContext.Provider>
            </TabHostContext.Provider>
          </EpicViewTabContext.Provider>
        </ChatFindForceTileInstanceIdContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function openInPanelButton(): HTMLElement {
  return screen.getByRole("button", { name: "Open in panel" });
}

/** A drag of Open in panel, released away from the card. */
function dragOpenInPanel(): void {
  dragWithMouse(openInPanelButton(), document.body);
}

function toolbarButtons(): (string | null)[] {
  return within(screen.getByRole("toolbar", { name: "HTML artifact controls" }))
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
}

function servedEntrySha256(): string {
  return latestArtifactFrame().source.manifest.files["index.html"].sha256;
}

describe("<ArtifactRow />", () => {
  it("renders the fallback when there is no attachment scope", () => {
    renderRow(null, STAMP);

    expect(screen.getByTestId("fallback")).toBeTruthy();
    expect(screen.queryByTestId("artifact-row")).toBeNull();
  });

  it("shows a loading placeholder while the projection has not arrived yet (pending)", () => {
    renderRow(scopeWithClient(makeArtifactReadClient(neverRespond)), STAMP);

    expect(screen.getByText("Loading artifact")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame-mock")).toBeNull();
    expect(screen.queryByText("This artifact was deleted.")).toBeNull();
    expect(sandboxFrameMocks.mounts).toBe(0);
  });

  it("shows a loading placeholder when the client is not ready yet, even though the projection is live", () => {
    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    const { rerender } = renderRow(scopeWithClient(null), STAMP);

    expect(screen.getByText("Loading artifact")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame-mock")).toBeNull();

    rerenderRow(
      rerender,
      scopeWithClient(makeArtifactReadClient(neverRespond)),
      STAMP,
    );

    expect(screen.queryByText("Loading artifact")).toBeNull();
    expect(screen.getByTestId("sandbox-frame-mock")).toBeTruthy();
  });

  it("keeps the same frame while the scope has no client, and then another", () => {
    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    const { rerender } = renderRow(
      scopeWithClient(makeArtifactReadClient(neverRespond)),
      STAMP,
    );
    const frame = screen.getByTestId("sandbox-frame-mock");

    rerenderRow(rerender, scopeWithClient(null), STAMP);

    expect(screen.getByTestId("sandbox-frame-mock")).toBe(frame);
    expect(screen.queryByText("Loading artifact")).toBeNull();

    rerenderRow(
      rerender,
      scopeWithClient(makeArtifactReadClient(neverRespond)),
      STAMP,
    );

    expect(screen.getByTestId("sandbox-frame-mock")).toBe(frame);
  });

  it("keeps a whole-list card mounted while the task cannot say how it is read", () => {
    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    const opened = openStoreForTest({
      epicId: "epic-row",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    onTestFinished(() => opened.dispose());
    const wholeList = {
      pair: "state1",
      authorityEpoch: "authority-1",
      replicaGeneration: 1,
      cycle: 1,
    } as const;
    opened.store.setState({ artifactRecordMode: wholeList });
    const queryClient = new QueryClient();
    render(
      <EpicSessionContext.Provider value={opened}>
        <QueryClientProvider client={queryClient}>
          <ChatFindForceTileInstanceIdContext value="chat-tile">
            <TabHostContext.Provider value="host-1">
              <ChatAttachmentScopeContext.Provider
                value={scopeWithClient(makeArtifactReadClient(neverRespond))}
              >
                <ArtifactRow
                  toolCallId="tool-call-1"
                  artifact={STAMP}
                  fallback={null}
                />
              </ChatAttachmentScopeContext.Provider>
            </TabHostContext.Provider>
          </ChatFindForceTileInstanceIdContext>
        </QueryClientProvider>
      </EpicSessionContext.Provider>,
    );
    const frame = screen.getByTestId("sandbox-frame-mock");

    act(() =>
      opened.store.setState({
        artifactRecordMode: null,
        artifactRecordDisplayMode: null,
      }),
    );

    expect(screen.getByTestId("sandbox-frame-mock")).toBe(frame);

    act(() => opened.store.setState({ artifactRecordMode: wholeList }));

    expect(screen.getByTestId("sandbox-frame-mock")).toBe(frame);
  });

  it("keeps the reserved card height through loading, crash, reload and deletion", () => {
    const client = makeArtifactReadClient(neverRespond);
    const { rerender } = renderRow(scopeWithClient(client), STAMP);
    const card = screen.getByTestId("artifact-row");
    const reservedSize = card.style.height;
    expect(reservedSize).not.toBe("");

    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    rerenderRow(rerender, scopeWithClient(client), STAMP);
    expect(screen.getByTestId("artifact-row")).toBe(card);
    expect(screen.getByTestId("sandbox-frame-mock")).toBeTruthy();
    expect(card.style.height).toBe(reservedSize);

    act(() => latestArtifactFrame().onStatus("crashed"));
    expect(screen.getByText("This artifact stopped responding.")).toBeTruthy();
    expect(screen.getByTestId("artifact-row")).toBe(card);
    expect(card.style.height).toBe(reservedSize);
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(screen.getByTestId("sandbox-frame-mock")).toBeTruthy();
    expect(card.style.height).toBe(reservedSize);

    storeMocks.current = {
      artifacts: EMPTY_ARTIFACTS,
      deletedArtifacts: {
        byId: {
          [ARTIFACT_ID]: {
            id: ARTIFACT_ID,
            kind: "html",
            title: "My Artifact",
            deletedAt: "2026-01-01T00:00:00Z",
            status: null,
          },
        },
        allIds: [ARTIFACT_ID],
      },
    };
    rerenderRow(rerender, scopeWithClient(client), STAMP);
    expect(screen.getByText("This artifact was deleted.")).toBeTruthy();
    expect(screen.getByTestId("artifact-row")).toBe(card);
    expect(card.style.height).toBe(reservedSize);
  });

  it("renders the deleted placeholder once the tombstone is confirmed", () => {
    storeMocks.current = {
      artifacts: EMPTY_ARTIFACTS,
      deletedArtifacts: {
        byId: {
          [ARTIFACT_ID]: {
            id: ARTIFACT_ID,
            kind: "html",
            title: "My Artifact",
            deletedAt: "2026-01-01T00:00:00Z",
            status: null,
          },
        },
        allIds: [ARTIFACT_ID],
      },
    };
    renderRow(scopeWithClient(makeArtifactReadClient(neverRespond)), STAMP);

    expect(screen.getByText("This artifact was deleted.")).toBeTruthy();
    expect(screen.queryByText("Loading artifact")).toBeNull();
    expect(screen.queryByTestId("sandbox-frame-mock")).toBeNull();
  });

  it("stays pending until the projection arrives, then mounts", () => {
    const { rerender } = renderRow(
      scopeWithClient(makeArtifactReadClient(neverRespond)),
      STAMP,
    );

    expect(screen.getByText("Loading artifact")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame-mock")).toBeNull();
    expect(sandboxFrameMocks.mounts).toBe(0);

    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    rerenderRow(
      rerender,
      scopeWithClient(makeArtifactReadClient(neverRespond)),
      STAMP,
    );

    expect(screen.queryByText("Loading artifact")).toBeNull();
    expect(sandboxFrameMocks.mounts).toBe(1);
    const frame = latestArtifactFrame();
    expect(frame.source.treePath).toBe("my-artifact");
    expect(frame.source.entryPath).toBe("index.html");
  });

  it("preserves the resolved frame while the record is merely absent, then removes it on a confirmed tombstone", () => {
    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    const client = makeArtifactReadClient(neverRespond);
    const { rerender } = renderRow(scopeWithClient(client), STAMP);
    const resolved = latestArtifactFrame();
    expect(sandboxFrameMocks.mounts).toBe(1);

    // The record lane drops the entry WITHOUT a tombstone - e.g. a
    // reconnect gap. The row must keep showing what it already resolved,
    // not flash to "Loading artifact" or unmount the live document.
    storeMocks.current = {
      artifacts: EMPTY_ARTIFACTS,
      deletedArtifacts: EMPTY_DELETED,
    };
    rerenderRow(rerender, scopeWithClient(client), STAMP);

    expect(screen.queryByText("Loading artifact")).toBeNull();
    expect(screen.queryByText("This artifact was deleted.")).toBeNull();
    const stillResolved = latestArtifactFrame();
    expect(stillResolved.source).toBe(resolved.source);
    expect(sandboxFrameMocks.mounts).toBe(1);

    // Now a tombstone confirms the delete: the preserved frame is removed.
    storeMocks.current = {
      artifacts: EMPTY_ARTIFACTS,
      deletedArtifacts: {
        byId: {
          [ARTIFACT_ID]: {
            id: ARTIFACT_ID,
            kind: "html",
            title: "My Artifact",
            deletedAt: "2026-01-01T00:00:00Z",
            status: null,
          },
        },
        allIds: [ARTIFACT_ID],
      },
    };
    rerenderRow(rerender, scopeWithClient(client), STAMP);

    expect(screen.getByText("This artifact was deleted.")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame-mock")).toBeNull();
  });

  it("mounts the sandbox frame with the stamped manifest when the object has not been evicted", () => {
    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    renderRow(scopeWithClient(makeArtifactReadClient(neverRespond)), STAMP);

    expect(screen.queryByText("Showing latest")).toBeNull();
    const frame = latestArtifactFrame();
    expect(frame.source.manifest.files).toEqual(STAMP.manifest.files);
    expect(frame.source.treePath).toBe("my-artifact");
    expect(frame.source.entryPath).toBe("index.html");
  });

  it("keeps the mounted capture and learns its identical bytes have been published", () => {
    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    const scope = scopeWithClient(makeEvictionClient());
    const { rerender } = renderRow(scope, STAMP);
    const manifest = latestArtifactFrame().source.manifest;
    expect(manifest.isPublished?.("index.html")).toBeFalsy();
    storeMocks.current = {
      artifacts: {
        byId: { [ARTIFACT_ID]: PROJECTION_STAMP_IS_HEAD },
        allIds: [ARTIFACT_ID],
      },
      deletedArtifacts: EMPTY_DELETED,
    };
    rerenderRow(rerender, scope, STAMP);
    expect(latestArtifactFrame().source.manifest).toBe(manifest);
    expect(manifest.isPublished?.("index.html")).toBe(true);
  });

  it("serves the live head and shows 'Showing latest' once the stamped object is confirmed evicted (own-SHA eviction), and reads real head bytes while rejecting an unexpected sha", async () => {
    storeMocks.current = {
      artifacts: {
        byId: { [ARTIFACT_ID]: PROJECTION_WITH_HEAD },
        allIds: [ARTIFACT_ID],
      },
      deletedArtifacts: EMPTY_DELETED,
    };
    renderRow(scopeWithClient(makeEvictionClient()), STAMP);
    const beforeEviction = latestArtifactFrame();

    await act(async () => {
      await beforeEviction.source.readSpan(
        STAMP_SHA,
        0,
        10,
        new AbortController().signal,
      );
    });

    expect(screen.getByText("Showing latest")).toBeTruthy();
    const afterEviction = latestArtifactFrame();
    expect(afterEviction.source.manifest.files).toEqual(
      PROJECTION_WITH_HEAD.head?.files,
    );
    expect(afterEviction.source.manifest.isPublished?.("index.html")).toBe(
      true,
    );

    // The new source actually serves the head's own bytes, not just a
    // state label - and a sha the test never authorized must reject rather
    // than silently resolve.
    const headRead = await afterEviction.source.readSpan(
      HEAD_SHA,
      0,
      HEAD_BYTES_LENGTH,
      new AbortController().signal,
    );
    expect("bytes" in headRead).toBe(true);
    if ("bytes" in headRead) {
      expect(headRead.totalBytes).toBe(HEAD_BYTES_LENGTH);
      expect(headRead.mediaType).toBe("text/html");
      expect(new TextDecoder().decode(headRead.bytes)).toBe("head bytes");
    }

    await expect(
      afterEviction.source.readSpan(
        UNKNOWN_SHA,
        0,
        1,
        new AbortController().signal,
      ),
    ).rejects.toThrow(`Unexpected sha256 in this test: ${UNKNOWN_SHA}`);
  });

  it("keeps serving the live head and the same source across an equal-content stamp clone after eviction", async () => {
    storeMocks.current = {
      artifacts: {
        byId: { [ARTIFACT_ID]: PROJECTION_WITH_HEAD },
        allIds: [ARTIFACT_ID],
      },
      deletedArtifacts: EMPTY_DELETED,
    };
    const client = makeEvictionClient();
    const { rerender } = renderRow(scopeWithClient(client), STAMP);
    const beforeEviction = latestArtifactFrame();

    await act(async () => {
      await beforeEviction.source.readSpan(
        STAMP_SHA,
        0,
        10,
        new AbortController().signal,
      );
    });
    expect(screen.getByText("Showing latest")).toBeTruthy();
    const evicted = latestArtifactFrame();

    const equalStamp: ToolCallArtifactStamp = {
      artifactId: STAMP.artifactId,
      title: STAMP.title,
      manifest: {
        files: {
          "index.html": {
            sha256: STAMP_SHA,
            byteLength: 100,
            mediaType: "text/html",
          },
        },
        capturedAt: 1_000,
      },
      originChatId: STAMP.originChatId,
    };
    expect(equalStamp.manifest).not.toBe(STAMP.manifest);
    rerenderRow(rerender, scopeWithClient(client), equalStamp);

    expect(screen.getByText("Showing latest")).toBeTruthy();
    const afterRerender = latestArtifactFrame();
    expect(afterRerender.source).toBe(evicted.source);
  });

  it("treats a missing SIBLING object as unrelated and keeps the stamped state (outside missing)", async () => {
    storeMocks.current = {
      artifacts: {
        byId: { [ARTIFACT_ID]: PROJECTION_WITH_HEAD },
        allIds: [ARTIFACT_ID],
      },
      deletedArtifacts: EMPTY_DELETED,
    };
    const client = makeArtifactReadClient(() =>
      Promise.resolve({ kind: "unavailable", reason: "missing" }),
    );
    renderRow(scopeWithClient(client), STAMP);
    const mounted = latestArtifactFrame();

    await act(async () => {
      await mounted.source.readSpan(
        OTHER_SHA,
        0,
        10,
        new AbortController().signal,
      );
    });

    expect(screen.queryByText("Showing latest")).toBeNull();
    const after = latestArtifactFrame();
    expect(after.source).toBe(mounted.source);
  });

  it("passes a downloading-then-ready response through without marking the object missing", async () => {
    vi.useFakeTimers();
    try {
      storeMocks.current = {
        artifacts: {
          byId: { [ARTIFACT_ID]: PROJECTION },
          allIds: [ARTIFACT_ID],
        },
        deletedArtifacts: EMPTY_DELETED,
      };
      let calls = 0;
      const client = makeArtifactReadClient(() => {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({
            kind: "downloading",
            receivedBytes: 0,
            totalBytes: 2,
          });
        }
        return Promise.resolve({
          kind: "bytes",
          bytesBase64: "aGk=",
          offset: 0,
          totalBytes: 2,
          mediaType: "text/html",
        });
      });
      renderRow(scopeWithClient(client), STAMP);
      const mounted = latestArtifactFrame();

      const resultPromise = mounted.source.readSpan(
        STAMP_SHA,
        0,
        2,
        new AbortController().signal,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      const result = await resultPromise;

      expect("unavailable" in result).toBe(false);
      expect(screen.queryByText("Showing latest")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the same source reference across a rerender with an equal-content stamp", () => {
    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    const client = makeArtifactReadClient(neverRespond);
    const { rerender } = renderRow(scopeWithClient(client), STAMP);
    const first = latestArtifactFrame();

    const equalStamp: ToolCallArtifactStamp = {
      artifactId: STAMP.artifactId,
      title: STAMP.title,
      manifest: {
        files: {
          "index.html": {
            sha256: STAMP_SHA,
            byteLength: 100,
            mediaType: "text/html",
          },
        },
        capturedAt: 1_000,
      },
      originChatId: STAMP.originChatId,
    };
    expect(equalStamp.manifest).not.toBe(STAMP.manifest);
    rerenderRow(rerender, scopeWithClient(client), equalStamp);

    const second = latestArtifactFrame();
    expect(second.source).toBe(first.source);
  });

  it("keeps the same source reference when an unrelated store slice changes", () => {
    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    const client = makeArtifactReadClient(neverRespond);
    const { rerender } = renderRow(scopeWithClient(client), STAMP);
    const first = latestArtifactFrame();

    const unrelatedId = "art-unrelated";
    const unrelatedProjection: ArtifactProjection = {
      ...PROJECTION,
      id: unrelatedId,
      title: "Unrelated",
      folderName: "unrelated",
    };
    storeMocks.current = {
      artifacts: {
        byId: { [ARTIFACT_ID]: PROJECTION, [unrelatedId]: unrelatedProjection },
        allIds: [ARTIFACT_ID, unrelatedId],
      },
      deletedArtifacts: EMPTY_DELETED,
    };
    rerenderRow(rerender, scopeWithClient(client), STAMP);

    const second = latestArtifactFrame();
    expect(second.source).toBe(first.source);
  });

  it("shows a Reload action on crash and performs a real remount on click (generation bump)", () => {
    storeMocks.current = {
      artifacts: { byId: { [ARTIFACT_ID]: PROJECTION }, allIds: [ARTIFACT_ID] },
      deletedArtifacts: EMPTY_DELETED,
    };
    renderRow(scopeWithClient(makeArtifactReadClient(neverRespond)), STAMP);
    const mounted = latestArtifactFrame();
    expect(sandboxFrameMocks.mounts).toBe(1);

    act(() => {
      mounted.onStatus("crashed");
    });

    expect(screen.getByText("This artifact stopped responding.")).toBeTruthy();
    const reload = screen.getByRole("button", { name: "Reload" });
    expect(screen.queryByTestId("sandbox-frame-mock")).toBeNull();

    fireEvent.click(reload);

    expect(screen.queryByText("This artifact stopped responding.")).toBeNull();
    expect(screen.getByTestId("sandbox-frame-mock")).toBeTruthy();
    // Exactly one more MOUNT (not merely one more render of the same
    // instance) - the `key={generation}` bump proven by lifecycle, not by
    // the mock function having been called again.
    expect(sandboxFrameMocks.mounts).toBe(2);
  });
  describe("inline Open in panel", () => {
    function expectLatestExpand(): void {
      const intent = lastOpenedIntent();
      expect(intent).toMatchObject({
        node: {
          id: ARTIFACT_ID,
          type: "html",
          name: "My Artifact",
          hostId: "host-1",
        },
        target: { epicId: "epic-1" },
        dedupe: true,
        source: "direct_ui",
        adoptHtmlVersion: true,
      });
      expect(intent.node).not.toHaveProperty("htmlVersion");
    }

    it("opens a stamp older than the live head pinned to that capture", () => {
      storeMocks.current = {
        artifacts: {
          byId: { [ARTIFACT_ID]: PROJECTION_WITH_HEAD },
          allIds: [ARTIFACT_ID],
        },
        deletedArtifacts: EMPTY_DELETED,
      };
      renderRow(scopeWithClient(makeArtifactReadClient(neverRespond)), STAMP);

      fireEvent.click(screen.getByRole("button", { name: "Open in panel" }));

      // `dedupe: true` keeps a second click on the artifact's one tile; the
      // executor adopts this pin so the tile shows the card's older capture.
      expect(lastOpenedIntent()).toMatchObject({
        node: {
          id: ARTIFACT_ID,
          type: "html",
          name: "My Artifact",
          hostId: "host-1",
          htmlVersion: {
            manifest: { files: STAMP.manifest.files, capturedAt: 1_000 },
            entryPath: "index.html",
          },
        },
        target: { epicId: "epic-1" },
        dedupe: true,
        source: "direct_ui",
        adoptHtmlVersion: true,
      });
    });

    it("opens Latest from a Showing latest card, with no pin", async () => {
      storeMocks.current = {
        artifacts: {
          byId: { [ARTIFACT_ID]: PROJECTION_WITH_HEAD },
          allIds: [ARTIFACT_ID],
        },
        deletedArtifacts: EMPTY_DELETED,
      };
      renderRow(scopeWithClient(makeEvictionClient()), STAMP);
      await act(async () => {
        await latestArtifactFrame().source.readSpan(
          STAMP_SHA,
          0,
          10,
          new AbortController().signal,
        );
      });
      expect(screen.getByText("Showing latest")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Open in panel" }));

      expectLatestExpand();
    });

    it("opens Latest from a stamped card whose capture is the live head", () => {
      storeMocks.current = {
        artifacts: {
          byId: { [ARTIFACT_ID]: PROJECTION_STAMP_IS_HEAD },
          allIds: [ARTIFACT_ID],
        },
        deletedArtifacts: EMPTY_DELETED,
      };
      renderRow(scopeWithClient(makeArtifactReadClient(neverRespond)), STAMP);
      expect(screen.queryByText("Showing latest")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Open in panel" }));

      expectLatestExpand();
    });

    it("keeps Open in panel working once the card is expanded, on the same frame and with the same pin", () => {
      storeMocks.current = {
        artifacts: {
          byId: { [ARTIFACT_ID]: PROJECTION_WITH_HEAD },
          allIds: [ARTIFACT_ID],
        },
        deletedArtifacts: EMPTY_DELETED,
      };
      renderRow(scopeWithClient(makeArtifactReadClient(neverRespond)), STAMP);
      expect(sandboxFrameMocks.mounts).toBe(1);

      fireEvent.click(screen.getByRole("button", { name: "Expand" }));
      const dialog = screen.getByRole("dialog", { name: "My Artifact" });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Open in panel" }),
      );

      expect(within(dialog).getByTestId("download-stub")).toBeTruthy();
      expect(lastOpenedIntent()).toMatchObject({
        node: {
          id: ARTIFACT_ID,
          type: "html",
          hostId: "host-1",
          htmlVersion: {
            manifest: { files: STAMP.manifest.files, capturedAt: 1_000 },
            entryPath: "index.html",
          },
        },
        target: { epicId: "epic-1" },
        adoptHtmlVersion: true,
      });
      // Raising the card must not reload the page it shows.
      expect(sandboxFrameMocks.mounts).toBe(1);
    });

    it("hands the download the same host and artifact, and grows its touch target on a coarse pointer", () => {
      storeMocks.current = {
        artifacts: {
          byId: { [ARTIFACT_ID]: PROJECTION },
          allIds: [ARTIFACT_ID],
        },
        deletedArtifacts: EMPTY_DELETED,
      };
      expandMocks.coarsePointer.current = true;
      renderRow(scopeWithClient(makeArtifactReadClient(neverRespond)), STAMP);

      const download = screen.getByTestId("download-stub");
      expect(download.dataset.hostId).toBe("host-1");
      expect(download.dataset.artifactId).toBe(ARTIFACT_ID);
      expect(
        screen.getByRole("button", { name: "Open in panel" }).dataset.size,
      ).toBe("icon-touch");
    });
  });

  describe("in a task view", () => {
    function serveArtifact(projection: ArtifactProjection): void {
      storeMocks.current = {
        artifacts: {
          byId: { [ARTIFACT_ID]: projection },
          allIds: [ARTIFACT_ID],
        },
        deletedArtifacts: EMPTY_DELETED,
      };
    }

    function serveCaptureAsCurrent(): void {
      serveArtifact(PROJECTION_STAMP_IS_HEAD);
      historyMocks.page = historyOf([V1]);
    }

    function serveChangedSinceCapture(): void {
      serveArtifact(PROJECTION_WITH_HEAD);
      historyMocks.page = historyOf([V3, V2, V1]);
    }

    function renderTaskRow(client: ChatAttachmentReadClient) {
      return render(taskTree("tab-1", scopeWithClient(client), STAMP));
    }

    function versionButtonLabel(): string | null {
      return screen
        .getByRole("button", { name: /HTML version history/ })
        .getAttribute("aria-label");
    }

    /** The card takes comments only while raised, so Expand is how it is reached. */
    function raiseCard(): HTMLElement {
      fireEvent.click(screen.getByRole("button", { name: "Expand" }));
      return screen.getByRole("dialog", { name: "My Artifact" });
    }

    function commentsButton(raised: HTMLElement): HTMLButtonElement {
      const button = within(raised).getByRole("button", { name: "Comments" });
      if (!(button instanceof HTMLButtonElement))
        throw new Error("Comments is not a button");
      return button;
    }

    async function pickFromVersionMenu(
      user: UserEvent,
      row: RegExp,
    ): Promise<void> {
      await user.click(
        screen.getByRole("button", { name: /HTML version history/ }),
      );
      await user.click(screen.getByRole("menuitemradio", { name: row }));
    }

    it("opens on a capture that is the current version, with the picker, and a live Comments toggle once raised", () => {
      serveCaptureAsCurrent();
      renderTaskRow(makeArtifactReadClient(neverRespond));

      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      expect(servedEntrySha256()).toBe(STAMP_SHA);
      expect(toolbarButtons()).toEqual([
        "HTML version history: Latest",
        "Quote in chat",
        "Download",
        "Open in panel",
        "Expand",
      ]);
      expect(commentsButton(raiseCard()).disabled).toBe(false);
    });

    it("keeps an older capture on show under its version number, with Comments unavailable once raised", () => {
      serveChangedSinceCapture();
      renderTaskRow(makeArtifactReadClient(neverRespond));

      expect(versionButtonLabel()).toBe("HTML version history: v1 of 3");
      expect(servedEntrySha256()).toBe(STAMP_SHA);
      expect(toolbarButtons()).toEqual([
        "HTML version history: v1 of 3",
        "Quote in chat",
        "Download",
        "Open in panel",
        "Expand",
      ]);
      expect(commentsButton(raiseCard()).disabled).toBe(true);
    });

    it("reads a capture with the head's files as the current version, though the task timed it differently", () => {
      serveArtifact(PROJECTION_STAMP_FILES_ARE_HEAD);
      historyMocks.page = historyOf([savedVersion(1, STAMP_SHA, 100, 2_000)]);
      renderTaskRow(makeArtifactReadClient(neverRespond));

      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      fireEvent.click(screen.getByRole("button", { name: "Open in panel" }));
      expect(lastOpenedIntent().node).not.toHaveProperty("htmlVersion");
      expect(commentsButton(raiseCard()).disabled).toBe(false);
    });

    it("keeps a capture Latest through a comment, on the page as it is served", async () => {
      const page = "<html><body><p>Ferry times</p></body></html>";
      const marked = page.replace(
        "<p>",
        '<p data-tid="0f6c1b2e-8a44-4d19-9c3e-5b7a0d21f8ac">',
      );
      const pages = new Map([
        [STAMP_SHA, page],
        [HEAD_SHA, marked],
      ]);
      const captured = savedVersion(1, STAMP_SHA, page.length, 1_000);
      const current = savedVersion(2, HEAD_SHA, marked.length, 2_000);
      const serveVersion = ({ manifest }: HtmlArtifactVersion): void => {
        serveArtifact({
          ...PROJECTION,
          head: {
            files: {
              "index.html": {
                ...manifest.files["index.html"],
                status: "published",
              },
            },
            capturedAt: manifest.capturedAt,
          },
        });
      };
      serveVersion(captured);
      historyMocks.page = historyOf([captured]);
      const liveRead = Promise.withResolvers<void>();
      const client = makeArtifactReadClient(async (params) => {
        const text = pages.get(params.sha256);
        if (text === undefined || params.want.kind !== "range")
          throw new Error("Unexpected read");
        if (params.sha256 === HEAD_SHA) await liveRead.promise;
        const { offset, length } = params.want;
        return {
          kind: "bytes",
          bytesBase64: btoa(text.slice(offset, offset + length)),
          offset,
          totalBytes: text.length,
          mediaType: "text/html",
        };
      });
      const tree = () =>
        taskTree("tab-1", scopeWithClient(client), {
          ...STAMP,
          manifest: captured.manifest,
        });
      const view = render(tree());
      expect(versionButtonLabel()).toBe("HTML version history: Latest");

      serveVersion(current);
      view.rerender(tree());

      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      expect(servedEntrySha256()).toBe(STAMP_SHA);
      liveRead.resolve();
      await waitFor(() => {
        expect(servedEntrySha256()).toBe(HEAD_SHA);
      });
      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      expect(commentsButton(raiseCard()).disabled).toBe(false);
    });

    it("numbers an older capture by the listed version with its files when none has its instant", async () => {
      serveArtifact(PROJECTION_WITH_HEAD);
      historyMocks.page = historyOf([
        V3,
        savedVersion(2, STAMP_SHA, 100, 1_200),
        savedVersion(1, OTHER_SHA, 20, 500),
      ]);
      renderTaskRow(makeArtifactReadClient(neverRespond));

      expect(versionButtonLabel()).toBe("HTML version history: v2 of 3");
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: /HTML version history/ }));

      expect(
        screen.getByRole("menuitemradio", { checked: true }).textContent,
      ).toContain("Version 2");
      expect(
        screen.queryByRole("menuitemradio", { name: /Older version/ }),
      ).toBeNull();
    });

    it("numbers the capture by the version nearest it in time when several have its files", () => {
      serveArtifact(PROJECTION_WITH_HEAD);
      // One sha under three numbers, so each row needs an id of its own.
      historyMocks.page = historyOf([
        savedVersion(4, HEAD_SHA, HEAD_BYTES_LENGTH, 2_000),
        { ...savedVersion(3, STAMP_SHA, 100, 1_900), id: "3".repeat(64) },
        { ...savedVersion(2, STAMP_SHA, 100, 1_100), id: "2".repeat(64) },
        { ...savedVersion(1, STAMP_SHA, 100, 200), id: "1".repeat(64) },
      ]);
      renderTaskRow(makeArtifactReadClient(neverRespond));

      expect(versionButtonLabel()).toBe("HTML version history: v2 of 4");
    });

    it("calls a capture whose files no listed version has an older version", () => {
      serveArtifact(PROJECTION_WITH_HEAD);
      historyMocks.page = historyOf([V3, V2]);
      renderTaskRow(makeArtifactReadClient(neverRespond));

      expect(versionButtonLabel()).toBe("HTML version history: Older version");
    });

    async function showOlderCardVersions(user: UserEvent): Promise<void> {
      await user.click(
        screen.getByRole("button", { name: /HTML version history/ }),
      );
      await user.click(
        screen.getByRole("menuitem", { name: "Older versions" }),
      );
      await screen.findByRole("menuitemradio", { name: /Version 1/ });
    }

    it("keeps the number the newest page gives the capture while an older page is on show", async () => {
      serveArtifact(PROJECTION_WITH_HEAD);
      historyMocks.page = {
        ...historyOf([V3, savedVersion(2, STAMP_SHA, 100, 1_200)]),
        nextCursor: V2.id,
      };
      historyMocks.olderPage = {
        ...historyOf([savedVersion(1, OTHER_SHA, 20, 500)]),
        currentVersionNumber: V3.versionNumber,
      };
      renderTaskRow(makeArtifactReadClient(neverRespond));
      expect(versionButtonLabel()).toBe("HTML version history: v2 of 3");
      const user = userEvent.setup();

      await showOlderCardVersions(user);

      expect(
        screen.getByRole("menuitemradio", { checked: true }).textContent,
      ).toContain("Version 2");
      await user.keyboard("{Escape}");
      expect(versionButtonLabel()).toBe("HTML version history: v2 of 3");
    });

    it("does not renumber the capture from an older page that holds its files", async () => {
      serveArtifact(PROJECTION_WITH_HEAD);
      historyMocks.page = { ...historyOf([V3, V2]), nextCursor: V2.id };
      historyMocks.olderPage = {
        ...historyOf([savedVersion(1, STAMP_SHA, 100, 500)]),
        currentVersionNumber: V3.versionNumber,
      };
      renderTaskRow(makeArtifactReadClient(neverRespond));
      const user = userEvent.setup();

      await showOlderCardVersions(user);
      await user.keyboard("{Escape}");

      expect(versionButtonLabel()).toBe("HTML version history: Older version");
    });

    it("inserts only the artifact mention chip into the same chat after the existing draft", () => {
      serveChangedSinceCapture();
      const draft = {
        type: "paragraph",
        content: [{ type: "text", text: "I approve" }],
      };
      useComposerDraftStore
        .getState()
        .replaceDraft(SCOPE_BASE, { type: "doc", content: [draft] }, null);
      renderTaskRow(makeArtifactReadClient(neverRespond));
      fireEvent.click(
        within(raiseCard()).getByRole("button", { name: "Quote in chat" }),
      );

      expect(screen.queryByRole("dialog", { name: "My Artifact" })).toBeNull();
      const blocks =
        readComposerDraftSnapshot(SCOPE_BASE).content.content ?? [];
      expect(blocks).toHaveLength(2);
      expect(blocks[0]).toEqual(draft);
      expect(blocks[1]?.type).toBe("paragraph");
      expect(
        mentionAttachmentFromAttrs(blocks[1]?.content?.[0]?.attrs),
      ).toMatchObject({
        artifactId: ARTIFACT_ID,
        artifactType: "html",
        label: "My Artifact",
      });
    });

    it("moves to the current version when the reader picks Latest, and Open in panel then follows Latest", async () => {
      serveChangedSinceCapture();
      renderTaskRow(makeArtifactReadClient(neverRespond));

      await pickFromVersionMenu(userEvent.setup(), /Latest/);

      expect(servedEntrySha256()).toBe(HEAD_SHA);
      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      fireEvent.click(screen.getByRole("button", { name: "Open in panel" }));
      expect(lastOpenedIntent().node).not.toHaveProperty("htmlVersion");
      expect(commentsButton(raiseCard()).disabled).toBe(false);
    });

    it("moves to the version the reader picks, and Download and Open in panel follow it", async () => {
      serveChangedSinceCapture();
      // A pick is the version's page alone: what the list says about it stays
      // with the list.
      historyMocks.page = historyOf([V3, { ...V2, shownInChat: true }, V1]);
      renderTaskRow(makeArtifactReadClient(neverRespond));

      await pickFromVersionMenu(userEvent.setup(), /Version 2/);

      expect(servedEntrySha256()).toBe(OTHER_SHA);
      expect(versionButtonLabel()).toBe("HTML version history: v2 of 3");
      expect(screen.getByTestId("download-stub").dataset.entrySha256).toBe(
        OTHER_SHA,
      );
      fireEvent.click(screen.getByRole("button", { name: "Open in panel" }));
      expect(lastOpenedIntent().node).toHaveProperty("htmlVersion", {
        manifest: V2.manifest,
        entryPath: V2.entryPath,
        versionNumber: V2.versionNumber,
      });
      expect(commentsButton(raiseCard()).disabled).toBe(true);
    });

    it("opens on the capture again after a remount, whatever the reader had picked", async () => {
      serveChangedSinceCapture();
      const client = makeArtifactReadClient(neverRespond);
      const first = renderTaskRow(client);
      await pickFromVersionMenu(userEvent.setup(), /Latest/);
      expect(servedEntrySha256()).toBe(HEAD_SHA);

      first.unmount();
      renderTaskRow(client);

      expect(versionButtonLabel()).toBe("HTML version history: v1 of 3");
      expect(servedEntrySha256()).toBe(STAMP_SHA);
    });

    it("serves the current version, with the picker and a live Comments toggle, when the capture is evicted", async () => {
      serveChangedSinceCapture();
      renderTaskRow(makeEvictionClient());

      await act(async () => {
        await latestArtifactFrame().source.readSpan(
          STAMP_SHA,
          0,
          10,
          new AbortController().signal,
        );
      });

      expect(screen.getByText("Showing latest")).toBeTruthy();
      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      expect(servedEntrySha256()).toBe(HEAD_SHA);
      expect(commentsButton(raiseCard()).disabled).toBe(false);
    });

    it("offers the picker but no Comments control on an older version, raised, when frame comments are off", () => {
      commentsFlag.enabled = false;
      serveChangedSinceCapture();
      renderTaskRow(makeArtifactReadClient(neverRespond));

      expect(versionButtonLabel()).toBe("HTML version history: v1 of 3");
      expect(
        within(raiseCard()).queryByRole("button", { name: "Comments" }),
      ).toBeNull();
    });

    it("keeps the same frame through Expand and carries the toolbar into the raised surface", () => {
      serveCaptureAsCurrent();
      renderTaskRow(makeArtifactReadClient(neverRespond));
      expect(sandboxFrameMocks.mounts).toBe(1);

      fireEvent.click(screen.getByRole("button", { name: "Expand" }));

      const dialog = screen.getByRole("dialog", { name: "My Artifact" });
      expect(
        within(dialog).getByRole("button", { name: "Zoom in" }),
      ).toBeTruthy();
      for (const name of [
        "HTML version history: Latest",
        "Quote in chat",
        "Download",
        "Open in panel",
        "Comments",
        "More actions",
      ]) {
        expect(within(dialog).getByRole("button", { name })).toBeTruthy();
      }
      expect(sandboxFrameMocks.mounts).toBe(1);
    });

    // The card's row clips what paints outside it, the comment draft
    // included, so the card takes comments only while raised.
    it("shows no Comments control inline, on the current version or an older one", () => {
      serveCaptureAsCurrent();
      const current = renderTaskRow(makeArtifactReadClient(neverRespond));
      expect(screen.queryByRole("button", { name: "Comments" })).toBeNull();

      current.unmount();
      serveChangedSinceCapture();
      renderTaskRow(makeArtifactReadClient(neverRespond));
      expect(screen.queryByRole("button", { name: "Comments" })).toBeNull();
    });

    it("turns Comments on only when pressed on the raised card, and lowering turns it off so the next Expand opens with it off", () => {
      serveCaptureAsCurrent();
      renderTaskRow(makeArtifactReadClient(neverRespond));

      const raised = raiseCard();
      const comments = commentsButton(raised);
      expect(comments.getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(comments);
      expect(commentsButton(raised).getAttribute("aria-pressed")).toBe("true");
      expect(sandboxFrameMocks.mounts).toBe(1);

      fireEvent.click(within(raised).getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog", { name: "My Artifact" })).toBeNull();

      expect(commentsButton(raiseCard()).getAttribute("aria-pressed")).toBe(
        "false",
      );
    });

    describe("a raised card whose version changes under the reader", () => {
      function commentHostOf(dialog: HTMLElement): Element {
        const host = dialog.querySelector(
          '[data-slot="artifact-comment-host"]',
        );
        if (host === null)
          throw new Error("the raised card has no comment host");
        return host;
      }

      it("stays raised on the same comment host and frame when the head advances past the capture", () => {
        serveCaptureAsCurrent();
        const view = render(
          taskTree(
            "tab-1",
            scopeWithClient(makeArtifactReadClient(neverRespond)),
            STAMP,
          ),
        );
        const host = commentHostOf(raiseCard());
        const mountsBefore = sandboxFrameMocks.mounts;

        // A saved edit, or a first comment's id stamp, moves the head.
        serveArtifact(PROJECTION_WITH_HEAD);
        historyMocks.page = historyOf([V3, V1]);
        view.rerender(
          taskTree(
            "tab-1",
            scopeWithClient(makeArtifactReadClient(neverRespond)),
            STAMP,
          ),
        );

        const after = screen.getByRole("dialog", { name: "My Artifact" });
        expect(commentHostOf(after)).toBe(host);
        expect(sandboxFrameMocks.mounts).toBe(mountsBefore);
        const comments = within(after).getByRole("button", {
          name: "Comments",
        });
        expect(comments).toHaveProperty("disabled", true);
        expect(comments.getAttribute("aria-pressed")).toBeNull();
      });

      it("stays raised on the same comment host, serving the older version, when the reader picks it from the raised card", async () => {
        serveArtifact(PROJECTION_STAMP_IS_HEAD);
        historyMocks.page = historyOf([
          savedVersion(2, STAMP_SHA, 100, 1_000),
          savedVersion(1, OTHER_SHA, 20, 500),
        ]);
        renderTaskRow(makeArtifactReadClient(neverRespond));
        fireEvent.click(screen.getByRole("button", { name: "Expand" }));
        const host = commentHostOf(
          screen.getByRole("dialog", { name: "My Artifact" }),
        );

        await pickFromVersionMenu(userEvent.setup(), /Version 1/);

        const after = screen.getByRole("dialog", { name: "My Artifact" });
        expect(commentHostOf(after)).toBe(host);
        expect(servedEntrySha256()).toBe(OTHER_SHA);
      });

      it("stays raised, with Comments live, when the reader picks Latest from the raised card of an older capture", async () => {
        serveChangedSinceCapture();
        renderTaskRow(makeArtifactReadClient(neverRespond));
        fireEvent.click(screen.getByRole("button", { name: "Expand" }));
        const host = commentHostOf(
          screen.getByRole("dialog", { name: "My Artifact" }),
        );

        await pickFromVersionMenu(userEvent.setup(), /Latest/);

        const after = screen.getByRole("dialog", { name: "My Artifact" });
        expect(commentHostOf(after)).toBe(host);
        expect(servedEntrySha256()).toBe(HEAD_SHA);
        expect(
          within(after).getByRole("button", { name: "Comments" }),
        ).toHaveProperty("disabled", false);
      });
    });

    describe("dragging Open in panel", () => {
      function renderDraggableRow(viewTabId: string | null) {
        const onDrag =
          vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
        render(
          <DragSurface onDrag={onDrag}>
            {taskTree(
              viewTabId,
              scopeWithClient(makeArtifactReadClient(neverRespond)),
              STAMP,
            )}
          </DragSurface>,
        );
        return onDrag;
      }

      it("carries the older version the card shows", () => {
        serveChangedSinceCapture();
        const onDrag = renderDraggableRow("tab-1");
        expect(openInPanelButton().classList).toContain("cursor-grab");

        dragOpenInPanel();

        expect(onDrag.mock.calls).toMatchObject([
          [
            {
              kind: CHAT_ARTIFACT_DND_TYPE,
              epicId: "epic-1",
              viewTabId: "tab-1",
              artifact: {
                id: ARTIFACT_ID,
                type: "html",
                name: "My Artifact",
                hostId: "host-1",
                shownHtmlVersion: {
                  manifest: { files: STAMP.manifest.files, capturedAt: 1_000 },
                  entryPath: "index.html",
                },
              },
            },
          ],
        ]);
      });

      it("carries Latest once the reader picks it", async () => {
        serveChangedSinceCapture();
        const onDrag = renderDraggableRow("tab-1");
        await pickFromVersionMenu(userEvent.setup(), /Latest/);

        dragOpenInPanel();

        expect(onDrag.mock.calls).toMatchObject([
          [{ artifact: { shownHtmlVersion: null } }],
        ]);
      });

      it.each(["[Enter]", "[Space]"])(
        "opens the tile on %s instead of starting a drag",
        async (key) => {
          serveChangedSinceCapture();
          const onDrag = renderDraggableRow("tab-1");
          act(() => openInPanelButton().focus());

          await userEvent.setup().keyboard(key);

          expect(onDrag).not.toHaveBeenCalled();
          expect(expandMocks.openTile).toHaveBeenCalledOnce();
        },
      );

      it.each([
        {
          where: "in the expanded view",
          viewTabId: "tab-1",
          coarsePointer: false,
          raised: true,
        },
        {
          where: "with no owning view tab",
          viewTabId: null,
          coarsePointer: false,
          raised: false,
        },
        {
          where: "on a coarse pointer",
          viewTabId: "tab-1",
          coarsePointer: true,
          raised: false,
        },
      ])(
        "neither drags nor shows a grab cursor $where, and still opens on a click",
        ({ viewTabId, coarsePointer, raised }) => {
          serveChangedSinceCapture();
          expandMocks.coarsePointer.current = coarsePointer;
          const onDrag = renderDraggableRow(viewTabId);
          if (raised) raiseCard();

          dragOpenInPanel();

          expect(onDrag).not.toHaveBeenCalled();
          expect(openInPanelButton().classList).not.toContain("cursor-grab");
          fireEvent.click(openInPanelButton());
          expect(expandMocks.openTile).toHaveBeenCalledOnce();
        },
      );
    });
  });

  function renderLongPage(): HTMLElement {
    storeMocks.current = {
      artifacts: {
        byId: { [ARTIFACT_ID]: PROJECTION_WITH_HEAD },
        allIds: [ARTIFACT_ID],
      },
      deletedArtifacts: EMPTY_DELETED,
    };
    historyMocks.page = historyOf([V3, V2, V1]);
    const { container } = render(
      taskTree(
        "tab-1",
        scopeWithClient(makeArtifactReadClient(neverRespond)),
        STAMP,
      ),
    );
    act(() => {
      latestArtifactFrame().onSize({
        width: null,
        height: 2_000,
        overflows: true,
      });
    });
    return container;
  }

  it("leaves a page longer than its card on desktop to take its own presses", () => {
    const container = renderLongPage();

    expect(
      screen.getByTestId("sandbox-frame-mock").closest("[inert]"),
    ).toBeNull();
    expect(container.querySelector("button[aria-hidden]")).toBeNull();
  });

  describe("on a phone", () => {
    beforeEach(() => setPhoneLayoutOnly(true));
    afterEach(() => setPhoneLayoutOnly(false));

    it("is a preview with one button, which opens the artifact at the version shown", () => {
      storeMocks.current = {
        artifacts: {
          byId: { [ARTIFACT_ID]: PROJECTION_WITH_HEAD },
          allIds: [ARTIFACT_ID],
        },
        deletedArtifacts: EMPTY_DELETED,
      };
      historyMocks.page = historyOf([V3, V2, V1]);
      render(
        taskTree(
          "tab-1",
          scopeWithClient(makeArtifactReadClient(neverRespond)),
          STAMP,
        ),
      );

      const buttons = screen.getAllByRole("button");
      expect(buttons.map((button) => button.textContent)).toEqual(["Open"]);
      fireEvent.click(buttons[0]);

      expect(lastOpenedIntent()).toMatchObject({
        node: {
          id: ARTIFACT_ID,
          htmlVersion: {
            manifest: { files: STAMP.manifest.files, capturedAt: 1_000 },
            entryPath: "index.html",
          },
        },
        adoptHtmlVersion: true,
      });
    });

    /** The press target laid over a page the preview cuts short. */
    function pageCover(container: HTMLElement): HTMLButtonElement | null {
      return container.querySelector("button[aria-hidden]");
    }

    it("opens the same older version from a press on a cut page as from Open", () => {
      const cover = pageCover(renderLongPage());
      if (cover === null) throw new Error("the long page has no cover");

      fireEvent.click(screen.getByRole("button", { name: /^Open/ }));
      const fromOpen = lastOpenedIntent();
      fireEvent.pointerDown(cover);
      fireEvent.click(cover);

      expect(expandMocks.openTile).toHaveBeenCalledTimes(2);
      expect(lastOpenedIntent()).toEqual({
        ...fromOpen,
        node: {
          ...fromOpen.node,
          instanceId: lastOpenedIntent().node.instanceId,
        },
      });
      expect(fromOpen.node).toHaveProperty(
        "htmlVersion.manifest.capturedAt",
        1_000,
      );
    });

    it.each([
      {
        name: "a click without a press on it",
        before: (): void => undefined,
      },
      {
        name: "a click after a press that became a scroll",
        before: (cover: HTMLButtonElement): void => {
          fireEvent.pointerDown(cover);
          fireEvent.pointerCancel(cover);
        },
      },
    ])("does not open a cut page on $name", ({ before }) => {
      const cover = pageCover(renderLongPage());
      if (cover === null) throw new Error("the long page has no cover");

      before(cover);
      fireEvent.click(cover);
      expect(expandMocks.openTile).not.toHaveBeenCalled();

      fireEvent.pointerDown(cover);
      fireEvent.click(cover);
      expect(expandMocks.openTile).toHaveBeenCalledOnce();
    });

    it("lifts the cover from a long page whose files could not be read, leaving Retry", () => {
      const container = renderLongPage();
      expect(pageCover(container)).not.toBeNull();

      act(() => latestArtifactFrame().pageNavigation?.onPageUnreachable());

      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(pageCover(container)).toBeNull();
      expect(
        screen.getByTestId("sandbox-frame-mock").closest("[inert]"),
      ).toBeNull();
    });
  });

  describe("outside a task view", () => {
    it("is the plain card, with Download, Open in panel and Expand and no picker or Comments", () => {
      storeMocks.current = {
        artifacts: {
          byId: { [ARTIFACT_ID]: PROJECTION_STAMP_IS_HEAD },
          allIds: [ARTIFACT_ID],
        },
        deletedArtifacts: EMPTY_DELETED,
      };
      historyMocks.page = historyOf([V1]);
      render(
        taskTree(
          null,
          scopeWithClient(makeArtifactReadClient(neverRespond)),
          STAMP,
        ),
      );

      expect(toolbarButtons()).toEqual(["Download", "Open in panel", "Expand"]);
      expect(
        screen.queryByRole("button", { name: /HTML version history/ }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Comments" })).toBeNull();
    });
  });
});
