import { useAuthStore } from "@/stores/auth/auth-store";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { localHostCredential } from "@/lib/host/test-support/local-host-credential";
import {
  ArtifactIndexDisplaySessionContext,
  ArtifactIndexSessionContext,
  useArtifactIndexDisplaySession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
/**
 * The real `ObjectArtifactTile` on a task read through the index lane. The
 * `SandboxSource` it hands the frame is fed to a real `ArtifactServer`: a
 * request for a file outside the page's folder reaches the task peer, through
 * the session's requester, and never the tile's own reader. The cache, offset
 * and confirmation-loss behaviour is covered with the resolver itself, in
 * `use-stable-outside-reference-resolver-index-lane.test.tsx`.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { use, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { markerOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { EpicIndexContentRefs } from "@traycer/protocol/host/epic/index-subscribe";
import { createJoiningReadArtifactObject } from "@/lib/host/test-support/joining-read-artifact-object";
import {
  DOCUMENT_OPTIONS,
  PAGE_BYTES,
  PAGE_MARKER,
  bytesOf,
  confirmedHead,
  dispatchHold,
  gates,
  holdReadsOf,
  joining,
  localHead,
  objectRef,
  payloads,
  placed,
  queuedDispatch,
  refused,
  resetSessionReads,
  sessionReads,
  sessionRequester,
  withdrawals,
  type PlacedFields,
} from "./index-lane-session-reads";
import { createDetachableIndex } from "./detachable-index";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { HtmlArtifactLinkContext } from "@/components/html-artifact/html-artifact-link-context";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import type { EpicListFileArtifactVersionsResponse } from "@traycer/protocol/host/epic/file-artifact-versions";
import type { EpicListHtmlArtifactVersionsResponse } from "@traycer/protocol/host/epic/html-artifact-versions";
import type {
  SandboxFrameProps,
  SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { ActiveTabBody } from "@/components/epic-canvas/canvas/tab-group-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  ArtifactServer,
  type ArtifactReadSpanResult,
  type ArtifactServeResult,
} from "@/lib/sandbox/artifact-serving/artifact-server";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";

const taskSelection = vi.hoisted(() => ({ enabled: true }));
vi.mock(
  "@traycer-clients/shared/host-transport/served-stream-majors",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/served-stream-majors")
    >()),
    get TASK_STATE_SELECTION_SUPPORTED() {
      return taskSelection.enabled;
    },
  }),
);

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: () => "epic-tile-outside",
  useRouter: () => ({
    history: {},
    state: { location: { pathname: "/", search: {} } },
  }),
}));

const EPIC_ID = "epic-tile-outside";
const TAB_ID = "tab-tile-outside";
const PAGE_SHA = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const OUTSIDE_SHA = "d".repeat(64);
const FILE_SHA = "f".repeat(64);
const FILE_BYTES = new TextEncoder().encode("hello file");
const OUTSIDE_PATH = "outside.bin";
const CONTENT = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

const EMPTY_VERSION_PAGE: EpicListHtmlArtifactVersionsResponse = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

const NO_ARTIFACTS: ArtifactsSlice = { byId: {}, allIds: [] };

const NO_FILE_VERSIONS: EpicListFileArtifactVersionsResponse = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

const mocks = vi.hoisted(() => ({
  // How many times a frame has been mounted, not rendered.
  frameMounts: 0,
  // The file's version history on the tile's host: which version is current.
  fileVersionsPage: null as EpicListFileArtifactVersionsResponse | null,
  htmlVersionsPage: null as EpicListHtmlArtifactVersionsResponse | null,
  toast: vi.fn<(message: string) => void>(),
  downloadBlobToDevice: vi.fn<(blob: Blob, name: string) => Promise<void>>(),
  // The tile's own reader: a different requester from the task session's.
  tabHostReads: [] as unknown[],
  sandboxProps: [] as SandboxFrameProps[],
  // The link opener the frame is given by the tile's own link provider.
  openPageLink: null as
    | ((link: SandboxArtifactLink, documentSignal: AbortSignal) => void)
    | null,
  sessionClient: null as HostClient<
    import("@/lib/host").HostRpcRegistry
  > | null,
}));

// The tile's shims, as `object-artifact-tile.test.tsx` has them: jsdom runs no
// frame, and the projection, versions and comments are not under test here.
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => {
    mocks.sandboxProps.push(props);
    mocks.openPageLink = use(HtmlArtifactLinkContext);
    useEffect(() => {
      mocks.frameMounts += 1;
    }, []);
    return <div data-testid="sandbox-frame" />;
  },
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  // Drawn while the index is withheld, before the task reselects.
  useArtifactById: () => null,
  useEpicArtifactBodyLease: () => undefined,
  useEpicCommentRoomAvailability: () => ({ kind: "checking" as const }),
}));
// The tab body puts its tile on a browser-sessions stream, which needs the
// desktop shell.
vi.mock(
  "@/components/epic-canvas/renderers/browser-sessions-provider",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/renderers/browser-sessions-provider")
    >()),
    BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) =>
      props.children,
  }),
);
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  const versionPageOf = (method: string): unknown => {
    if (method === "epic.listHtmlArtifactVersions")
      return mocks.htmlVersionsPage ?? EMPTY_VERSION_PAGE;
    if (method === "epic.listFileArtifactVersions")
      return mocks.fileVersionsPage ?? NO_FILE_VERSIONS;
    return undefined;
  };
  return {
    ...actual,
    useHostQuery: (args: { readonly method: string }) => ({
      data: versionPageOf(args.method),
      error: null,
      isPending: false,
      isError: false,
      isFetching: false,
      refetch: () => undefined,
    }),
  };
});
vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: mocks.toast,
}));
vi.mock("@/lib/files/save-blob-to-disk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/save-blob-to-disk")>()),
  downloadBlobToDevice: mocks.downloadBlobToDevice,
  downloadBlobToDeviceWithAdmission: (blob: Blob, name: string) =>
    mocks.downloadBlobToDevice(blob, name),
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => [],
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: () => null,
}));
vi.mock("@/components/html-artifact/html-artifact-download-button", () => ({
  HtmlArtifactDownloadMenuItem: () => null,
}));
vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useEpicStore: <T,>(
    selector: (state: { artifacts: ArtifactsSlice }) => T,
  ): T => selector({ artifacts: NO_ARTIFACTS }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    requestWithSignal: (...args: unknown[]) => {
      mocks.tabHostReads.push(args);
      return Promise.resolve({ kind: "unavailable", reason: "missing" });
    },
  }),
}));
// The lane rig's own boundaries.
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

let rig: IndexLaneRig;

const PAGE_AT_REPORT: PlacedFields = {
  id: "page",
  kind: "html",
  folderName: "report",
  layout: "folder",
  relativePath: null,
  parentId: null,
};

function pageEntry(
  content: EpicIndexContentRefs | null,
  fields: Partial<PlacedFields>,
): FakeIndexEntry {
  return placed({ ...PAGE_AT_REPORT, ...fields }, content);
}

const NOTES_FILE: PlacedFields = {
  id: "doc",
  kind: "file",
  folderName: "notes",
  layout: "file",
  relativePath: "docs/notes.txt",
  parentId: null,
};

function notesEntry(content: EpicIndexContentRefs | null): FakeIndexEntry {
  return placed(NOTES_FILE, content);
}

function textObject(): EpicIndexContentRefs {
  return {
    refs: "object",
    object: objectRef(FILE_SHA, "text/plain", "published"),
  };
}

const NODE: EpicArtifactRef = {
  id: "page",
  instanceId: "instance-page",
  type: "html",
  name: "Report",
  hostId: "host-tile",
};

const FILE_NODE: EpicArtifactRef = {
  id: "doc",
  instanceId: "instance-doc",
  type: "file",
  name: "notes.txt",
  hostId: "host-tile",
};

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function mountTile(node: EpicArtifactRef): {
  readonly show: (next: EpicArtifactRef) => void;
} {
  const host = createFakeRunnerHost({});
  const tree = (shown: EpicArtifactRef) => (
    <rig.Wrapper>
      <RunnerHostContext value={host}>
        <WhenSessionOpen>
          <TabHostContext.Provider value="host-tile">
            <ObjectArtifactTile node={shown} epicId={EPIC_ID} />
          </TabHostContext.Provider>
        </WhenSessionOpen>
      </RunnerHostContext>
    </rig.Wrapper>
  );
  const view = render(tree(node));
  return { show: (next) => view.rerender(tree(next)) };
}

/** Tiles of one task side by side; the session stays open as they come and go. */
function mountTiles(nodes: readonly EpicArtifactRef[]): {
  readonly close: (instanceId: string) => void;
  readonly open: (node: EpicArtifactRef) => void;
} {
  let shown = nodes;
  const tree = () => (
    <rig.Wrapper>
      <WhenSessionOpen>
        <TabHostContext.Provider value="host-tile">
          {shown.map((node) => (
            <ObjectArtifactTile
              key={node.instanceId}
              node={node}
              epicId={EPIC_ID}
            />
          ))}
        </TabHostContext.Provider>
      </WhenSessionOpen>
    </rig.Wrapper>
  );
  const view = render(tree());
  return {
    close: (instanceId) => {
      shown = shown.filter((n) => n.instanceId !== instanceId);
      view.rerender(tree());
    },
    open: (node) => {
      shown = [...shown, node];
      view.rerender(tree());
    },
  };
}

/** A tile open in a task's view tab, which is what gives its page's links a tree to open in. */
function mountTileInViewTab(node: EpicArtifactRef): void {
  render(
    <rig.Wrapper>
      <WhenSessionOpen>
        <EpicViewTabContext value={TAB_ID}>
          <TabHostContext.Provider value="host-tile">
            <ObjectArtifactTile node={node} epicId={EPIC_ID} />
          </TabHostContext.Provider>
        </EpicViewTabContext>
      </WhenSessionOpen>
    </rig.Wrapper>,
  );
}

type ArtifactSource = Extract<SandboxSource, { kind: "artifact" }>;

function latestSource(): ArtifactSource {
  const source = mocks.sandboxProps.at(-1)?.source;
  if (source?.kind !== "artifact")
    throw new Error("Expected an artifact source.");
  return source;
}

function allSources(): ArtifactSource[] {
  return mocks.sandboxProps.map(({ source }) => {
    if (source.kind !== "artifact")
      throw new Error("Expected an artifact source.");
    return source;
  });
}

/** Mounts the page tile and waits for its first frame. */
async function mountPage(
  content: EpicIndexContentRefs | null,
  fields: Partial<PlacedFields>,
): Promise<ArtifactSource> {
  rig.lane.upsert([pageEntry(content, fields)]);
  mountTile(NODE);
  await screen.findByTestId("sandbox-frame");
  return latestSource();
}

function serverOf(source: ArtifactSource): ArtifactServer {
  return new ArtifactServer({
    treePath: source.treePath,
    manifest: source.manifest,
    readSpan: source.readSpan,
    document: DOCUMENT_OPTIONS,
    resolveOutsideReference: source.resolveOutsideReference,
  });
}

function requestOf(path: string) {
  return {
    path,
    offset: 0,
    length: 1024 * 1024,
    signal: new AbortController().signal,
  };
}

/** The page's tree path as the server names it. */
function entryRequestOf(source: ArtifactSource) {
  return requestOf(
    source.treePath === ""
      ? source.entryPath
      : `${source.treePath}/${source.entryPath}`,
  );
}

function textOf(result: ArtifactServeResult): string {
  return result.kind === "bytes" ? new TextDecoder().decode(result.bytes) : "";
}

/**
 * A read of `sha256` the task peer holds until `open()`, started and awaited
 * until a requester has it: a read is sent once the pin's answer is known to
 * name it, not when it is asked for.
 */
async function readHeldInFlight(
  source: ArtifactSource,
  sha256: string,
): Promise<{
  readonly open: () => void;
  readonly result: Promise<ArtifactReadSpanResult>;
}> {
  const { open, received } = holdReadsOf(sha256);
  const result = read(source, sha256);
  await received;
  return { open, result };
}

const FIRST_PAGE_BYTES = Array.from(PAGE_BYTES.slice(0, 8));

/** The bytes a read delivered; a read that delivered none is an error. */
function deliveredBytes(result: ArtifactReadSpanResult): number[] {
  if (!("bytes" in result)) throw new Error(`read ${result.unavailable}`);
  return Array.from(result.bytes);
}

function read(source: ArtifactSource, sha256: string) {
  return source.readSpan(sha256, 0, 8, new AbortController().signal);
}

function pinView(artifactId: string) {
  const session = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
  if (session === null) throw new Error("No index session.");
  return readArtifactPin(session, artifactId, "content");
}

function pinnedContent(artifactId: string) {
  const view = pinView(artifactId);
  return view.state === "live" ? view.content : null;
}

/** The transport recovers, the index confirms, and the re-pin answer waits for `flush()`. */
function holdPinPending(): void {
  rig.lane.mode = "queued";
  act(() => {
    rig.lane.session.drop();
    rig.lane.session.connect();
  });
  expect(pinView("page").state).toBe("pending");
}

const HEAD_WITH_SCRIPT = { "index.html": PAGE_SHA, "app.js": SHA_B };

/** The index names `outside.bin` as a file on the task peer. */
function answerOutsideFile(): void {
  rig.questions.answer("resolvePaths", (request) => ({
    kind: "answer",
    paths: request.paths.map((path) => ({
      path,
      resolved: {
        result: "artifact",
        artifactId: "outside-file",
        artifactKind: "file",
        title: OUTSIDE_PATH,
        naming: "local",
        object: {
          coverage: "local",
          object: {
            sha256: OUTSIDE_SHA,
            byteLength: CONTENT.length,
            mediaType: "application/octet-stream",
            status: "published",
          },
        },
      },
    })),
  }));
}

describe("<ObjectArtifactTile /> on a task read through the index lane", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mocks.tabHostReads = [];
    mocks.fileVersionsPage = null;
    mocks.htmlVersionsPage = null;
    mocks.frameMounts = 0;
    mocks.sandboxProps = [];
    mocks.openPageLink = null;
    mocks.downloadBlobToDevice.mockReset();
    mocks.downloadBlobToDevice.mockResolvedValue(undefined);
    resetSessionReads();
    payloads.set(OUTSIDE_SHA, CONTENT);
    payloads.set(FILE_SHA, FILE_BYTES);
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    mocks.sessionClient = sessionRequester(
      rig.questions.hostClient,
      sessionReads,
    );
    setTestEpicSessionHostClientResolver(() => mocks.sessionClient);
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    disposeIndexLaneRig();
    taskSelection.enabled = true;
    mocks.sessionClient = null;
  });

  it("keeps the mounted page and its cached bytes through a deletion answer during a hold", async () => {
    rig.lane.upsert([pageEntry(confirmedHead(HEAD_WITH_SCRIPT, 1), {})]);
    function Page(props: { readonly held: boolean }) {
      const display = useArtifactIndexDisplaySession();
      return (
        <ArtifactIndexDisplaySessionContext.Provider value={display}>
          <ArtifactIndexSessionContext.Provider
            value={props.held ? null : display}
          >
            <WhenSessionOpen>
              <TabHostContext.Provider value="host-tile">
                <ObjectArtifactTile node={NODE} epicId={EPIC_ID} />
              </TabHostContext.Provider>
            </WhenSessionOpen>
          </ArtifactIndexSessionContext.Provider>
        </ArtifactIndexDisplaySessionContext.Provider>
      );
    }
    const { rerender } = render(<Page held={false} />, {
      wrapper: rig.Wrapper,
    });
    const frame = await screen.findByTestId("sandbox-frame");
    const source = latestSource();
    const server = serverOf(source);
    expect(textOf(await server.serve(entryRequestOf(source)))).toContain(
      PAGE_MARKER,
    );
    const index = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (index === null) throw new Error("Expected the index to be active.");

    act(() => index.setTaskSelectionHeld(true));
    rerender(<Page held />);
    act(() => rig.lane.remove([markerOf("page")]));
    expect(screen.getByTestId("sandbox-frame")).toBe(frame);
    expect(mocks.frameMounts).toBe(1);
    expect(textOf(await server.serve(entryRequestOf(source)))).toContain(
      PAGE_MARKER,
    );

    act(() => {
      index.setTaskSelectionHeld(false);
      index.flush();
    });
    rerender(<Page held={false} />);
    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
    expect(textOf(await server.serve(entryRequestOf(source)))).not.toContain(
      PAGE_MARKER,
    );
  });

  it("keeps the same frame while the task's index is taken away and given back", async () => {
    rig.lane.upsert([pageEntry(confirmedHead(HEAD_WITH_SCRIPT, 1), {})]);
    const { DetachableIndex, detach } = createDetachableIndex();
    render(
      <rig.Wrapper>
        <WhenSessionOpen>
          <TabHostContext.Provider value="host-tile">
            <DetachableIndex>
              <ObjectArtifactTile node={NODE} epicId={EPIC_ID} />
            </DetachableIndex>
          </TabHostContext.Provider>
        </WhenSessionOpen>
      </rig.Wrapper>,
    );
    const frame = await screen.findByTestId("sandbox-frame");

    act(() => detach(true));

    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    expect(screen.queryByText("Artifact unavailable.")).toBeNull();

    const before = latestSource().readSpan;
    await act(async () => {
      rig.lane.changeAuthorityEpoch("authority-2");
      rig.serveCurrentEpoch();
      await Promise.resolve();
    });
    act(() => detach(false));

    await waitFor(() => {
      expect(latestSource().readSpan).not.toBe(before);
    });
    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    expect(screen.queryByText("Artifact unavailable.")).toBeNull();
  });

  it("keeps the same frame in its tab while a new session has yet to answer", async () => {
    rig.lane.upsert([pageEntry(confirmedHead(HEAD_WITH_SCRIPT, 1), {})]);
    const { DetachableIndex, detach } = createDetachableIndex();
    render(
      <rig.Wrapper>
        <WhenSessionOpen>
          <TooltipProvider>
            <TabHostContext.Provider value="host-tile">
              <DetachableIndex>
                <ActiveTabBody
                  activeTab={NODE}
                  epicId={EPIC_ID}
                  tabId={TAB_ID}
                  groupId="group-1"
                  selected
                  globallyActive
                />
              </DetachableIndex>
            </TabHostContext.Provider>
          </TooltipProvider>
        </WhenSessionOpen>
      </rig.Wrapper>,
    );
    // The tab body loads its tile on demand.
    const frame = await screen.findByTestId(
      "sandbox-frame",
      {},
      { timeout: 5_000 },
    );
    const expectSamePage = () => {
      expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
      expect(screen.queryByText("Loading…")).toBeNull();
      expect(screen.queryByText("Artifact unavailable.")).toBeNull();
    };

    act(() => detach(true));
    expectSamePage();

    await act(async () => {
      rig.lane.changeAuthorityEpoch("authority-2");
      rig.serveCurrentEpoch();
      await Promise.resolve();
    });
    holdPinPending();
    act(() => detach(false));
    expectSamePage();

    act(() => {
      rig.lane.flush();
    });
    expectSamePage();
  });

  it("waits for a fresh answer to read an uncached object after index confirmation recovers", async () => {
    taskSelection.enabled = true;
    const source = await mountPage(confirmedHead(HEAD_WITH_SCRIPT, 1), {});
    const index = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (index === null) throw new Error("Expected the index to be active.");
    const pinFrames = rig.lane.session.sentOfKind("pin").length;
    expect(index.pinAnswerConfirmed("page")).toBe(true);

    rig.lane.mode = "queued";
    act(() => {
      rig.lane.setIndexConfirmed(false);
      rig.lane.flush();
      rig.lane.setIndexConfirmed(true);
      rig.lane.flush();
      index.flush();
    });
    expect(index.pinAnswerConfirmed("page")).toBe(false);
    expect(rig.lane.session.sentOfKind("pin")).toHaveLength(pinFrames + 1);

    vi.useFakeTimers();
    try {
      const reply = read(source, SHA_B);
      // Let the read attempt dispatch while the peer still holds its reply.
      await vi.advanceTimersByTimeAsync(1);
      expect(sessionReads).toHaveLength(0);
      await act(async () => {
        rig.lane.flush();
        expect(deliveredBytes(await reply)).toEqual(FIRST_PAGE_BYTES);
      });
      expect(sessionReads.map((request) => request.sha256)).toEqual([SHA_B]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("serves a file outside the page from the task peer, through the session's requester and not the tile's reader", async () => {
    answerOutsideFile();
    rig.lane.upsert([
      pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 1), {}),
    ]);
    mountTile(NODE);
    await waitFor(() => {
      const session =
        getEpicSessionController().readArtifactIndexSession(EPIC_ID);
      expect(
        session === null ? null : epicIndexConfirmationOf(session),
      ).not.toBeNull();
      expect(mocks.sandboxProps.length).toBeGreaterThan(0);
    });
    const server = serverOf(latestSource());

    const result = await server.serve({
      path: OUTSIDE_PATH,
      offset: 0,
      length: 8,
      signal: new AbortController().signal,
    });

    if (result.kind !== "bytes") throw new Error(`served ${result.reason}`);
    expect(Array.from(result.bytes)).toEqual(Array.from(CONTENT.slice(0, 8)));
    expect(rig.questions.requests("resolvePaths")).toEqual([
      { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
    ]);
    expect(sessionReads).toEqual([
      { epicId: EPIC_ID, sha256: OUTSIDE_SHA, offset: 0, length: 32 },
    ]);
    expect(mocks.tabHostReads).toEqual([]);
  });

  it("reuses only the unchanged script across page reloads and forgets it when removed", async () => {
    payloads.set(SHA_B, new TextEncoder().encode("old()"));
    payloads.set(SHA_C, new TextEncoder().encode("new()"));
    const script = requestOf("report/app.js");
    const first = await mountPage(confirmedHead(HEAD_WITH_SCRIPT, 1), {});
    const initial = serverOf(first);
    expect(textOf(await initial.serve(script))).toBe("old()");
    initial.dispose();

    function reload(files: Record<string, string>, at: number) {
      act(() => rig.lane.upsert([pageEntry(confirmedHead(files, at), {})]));
      return serverOf(latestSource());
    }

    const changedPage = reload(
      { "index.html": FILE_SHA, "app.js": SHA_B, "copy.js": SHA_B },
      2,
    );
    expect(textOf(await changedPage.serve(script))).toBe("old()");
    expect(textOf(await changedPage.serve(requestOf("report/copy.js")))).toBe(
      "old()",
    );
    changedPage.dispose();
    const changedScript = reload(
      { "index.html": FILE_SHA, "app.js": SHA_C },
      3,
    );
    expect(textOf(await changedScript.serve(script))).toBe("new()");
    changedScript.dispose();
    rig.questions.answer("resolvePaths", (request) => ({
      kind: "answer",
      paths: request.paths.map((path) => ({
        path,
        resolved: { result: "notFound" },
      })),
    }));
    const deleted = reload({ "index.html": FILE_SHA }, 4);
    expect(await deleted.serve(script)).toMatchObject({
      kind: "unavailable",
      status: 404,
    });
    deleted.dispose();
    const restored = reload({ "index.html": FILE_SHA, "app.js": SHA_C }, 5);
    expect(textOf(await restored.serve(script))).toBe("new()");
    expect(sessionReads.map((r) => r.sha256)).toEqual([SHA_B, SHA_C, SHA_C]);
  });

  it("refuses a kept span under the old authority and reads it anew under the next", async () => {
    const first = await mountPage(confirmedHead(HEAD_WITH_SCRIPT, 1), {});
    expect(deliveredBytes(await read(first, PAGE_SHA))).toEqual(
      FIRST_PAGE_BYTES,
    );
    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.serveCurrentEpoch();
    });
    expect(await read(first, PAGE_SHA)).toEqual({ unavailable: "failed" });
    await waitFor(() =>
      expect(latestSource().readSpan).not.toBe(first.readSpan),
    );
    expect(deliveredBytes(await read(latestSource(), PAGE_SHA))).toEqual(
      FIRST_PAGE_BYTES,
    );
    expect(sessionReads.map((r) => r.sha256)).toEqual([PAGE_SHA, PAGE_SHA]);
  });

  it("keeps one source through confirmed, local with the same files, and confirmed again", async () => {
    const first = await mountPage(
      confirmedHead({ "index.html": PAGE_SHA }, 1),
      {},
    );

    act(() => {
      rig.lane.setLocalContent("page", localHead({ "index.html": PAGE_SHA }));
    });
    expect(pinnedContent("page")?.coverage).toBe("local");
    act(() => {
      rig.lane.setLocalContent("page", null);
    });
    expect(pinnedContent("page")?.coverage).toBe("confirmed");

    expect(new Set(allSources()).size).toBe(1);
    const last = latestSource();
    expect(last).toBe(first);
    expect([last.treePath, last.entryPath]).toEqual(["report", "index.html"]);
  });

  it("shows a local head with a different file, and reverts to the confirmed head when the local one goes", async () => {
    await mountPage(confirmedHead({ "index.html": PAGE_SHA }, 1), {});

    act(() => {
      rig.lane.setLocalContent("page", localHead({ "index.html": SHA_B }));
    });
    expect(latestSource().manifest.files["index.html"]?.sha256).toBe(SHA_B);
    act(() => {
      rig.lane.setLocalContent("page", null);
    });

    expect(latestSource().manifest.files["index.html"]?.sha256).toBe(PAGE_SHA);
  });

  it("drops a read made for an object the pin no longer names, and delivers one it still names", async () => {
    const source = await mountPage(
      confirmedHead({ "index.html": PAGE_SHA }, 1),
      {},
    );
    const held = await readHeldInFlight(source, PAGE_SHA);
    expect(sessionReads.map((r) => r.sha256)).toEqual([PAGE_SHA]);

    act(() => {
      rig.lane.upsert([
        pageEntry(confirmedHead({ "index.html": SHA_B }, 2), {}),
      ]);
    });
    held.open();

    expect(await held.result).toEqual({ unavailable: "failed" });
  });

  it("waits out the gap for a read withdrawn into a pending pin, then sends it and delivers once the pin answers naming the object", async () => {
    const source = await mountPage(
      confirmedHead({ "index.html": PAGE_SHA }, 1),
      {},
    );
    queuedDispatch.add(PAGE_SHA);
    const withdrawn = Promise.withResolvers<void>();
    withdrawals.set(PAGE_SHA, withdrawn.resolve);
    const held = await readHeldInFlight(source, PAGE_SHA);
    expect(sessionReads).toHaveLength(1);

    holdPinPending();
    held.open();
    await withdrawn.promise;
    act(() => {
      rig.lane.flush();
    });

    expect(deliveredBytes(await held.result)).toEqual(FIRST_PAGE_BYTES);
    expect(sessionReads.map((r) => r.sha256)).toEqual([PAGE_SHA, PAGE_SHA]);
  });

  it("ends a read withdrawn into a pending pin unavailable, without sending it again, when the pin answers without naming the object", async () => {
    const source = await mountPage(
      confirmedHead({ "index.html": PAGE_SHA }, 1),
      {},
    );
    queuedDispatch.add(PAGE_SHA);
    const withdrawn = Promise.withResolvers<void>();
    withdrawals.set(PAGE_SHA, withdrawn.resolve);
    const held = await readHeldInFlight(source, PAGE_SHA);

    holdPinPending();
    held.open();
    await withdrawn.promise;
    rig.lane.upsert([pageEntry(confirmedHead({ "index.html": SHA_B }, 2), {})]);
    act(() => {
      rig.lane.flush();
    });

    expect(await held.result).toEqual({ unavailable: "failed" });
    expect(sessionReads.map((r) => r.sha256)).toEqual([PAGE_SHA]);
  });

  it("sends a read again for the artifact whose answer still names the object when the host withdrew the identical read of another artifact it had joined", async () => {
    const headOf = (id: string, sha: string, revision: number) =>
      pageEntry(confirmedHead({ "index.html": sha }, revision), {
        id,
        folderName: id,
      });
    rig.lane.upsert([headOf("x", PAGE_SHA, 1), headOf("y", PAGE_SHA, 1)]);
    mountTiles([
      { ...NODE, id: "x", instanceId: "instance-x" },
      { ...NODE, id: "y", instanceId: "instance-y" },
    ]);
    const sourceOf = (artifactId: string): ArtifactSource => {
      const found = mocks.sandboxProps
        .filter(
          ({ source }) =>
            source.kind === "artifact" && source.artifactId === artifactId,
        )
        .at(-1)?.source;
      if (found?.kind !== "artifact")
        throw new Error(`no source for ${artifactId}`);
      return found;
    };
    await waitFor(() => {
      sourceOf("x");
      sourceOf("y");
    });
    const x = sourceOf("x");
    const y = sourceOf("y");
    joining.route = createJoiningReadArtifactObject();
    queuedDispatch.add(PAGE_SHA);
    const readOf = {
      epicId: EPIC_ID,
      sha256: PAGE_SHA,
      want: { kind: "range" as const, offset: 0, length: 8 },
    };
    // An identical read is active, so X's read queues behind it as a job of
    // its own and Y's identical read joins that job.
    const active = holdReadsOf(PAGE_SHA);
    const client = mocks.sessionClient;
    if (client === null) throw new Error("no session client");
    const busy = client.requestWithOptions("epic.readArtifactObject", readOf, {
      signal: undefined,
      dispatchSignal: new AbortController().signal,
      responseTimeoutMs: null,
      requiredHostMethodVersion: null,
      idempotencyKey: null,
    });
    await active.received;
    const pageReads = () => sessionReads.filter((r) => r.sha256 === PAGE_SHA);
    const readX = read(x, PAGE_SHA);
    await waitFor(() => {
      expect(pageReads()).toHaveLength(2);
    });
    const readY = read(y, PAGE_SHA);
    await waitFor(() => {
      expect(pageReads()).toHaveLength(3);
    });

    // X's answer moves on while Y's read waits in X's queued job.
    rig.lane.upsert([headOf("x", SHA_B, 2)]);
    active.open();
    await busy;

    expect(deliveredBytes(await readY)).toEqual(FIRST_PAGE_BYTES);
    expect(await readX).toEqual({ unavailable: "failed" });
    // Y's read was asked for twice: once joined to X's job, which X's answer
    // withdrew, and once of its own.
    expect(pageReads()).toHaveLength(4);
  });

  it("saves the whole file for a press on a reopened tile without joining the full read a closed tile's press left out", async () => {
    const BIG_SHA = "e".repeat(64);
    const BIG_BYTES = new Uint8Array(150_000).fill(65);
    payloads.set(BIG_SHA, BIG_BYTES);
    rig.lane.upsert([
      notesEntry({
        refs: "object",
        object: objectRef(BIG_SHA, "text/plain", "published"),
      }),
    ]);
    const tiles = mountTiles([{ ...FILE_NODE, instanceId: "first" }]);
    await screen.findByText(/AAAA/);
    const held = holdReadsOf(BIG_SHA);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await held.received;
    // Only that press's read waits; later reads of the object go through.
    gates.delete(BIG_SHA);
    const reads = sessionReads.filter((r) => r.sha256 === BIG_SHA).length;

    tiles.close("first");
    tiles.open({ ...FILE_NODE, instanceId: "second" });
    await screen.findByText(/AAAA/);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    await waitFor(() => {
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1);
    });
    held.open();
    expect(mocks.downloadBlobToDevice.mock.calls[0][0].size).toBe(
      BIG_BYTES.length,
    );
    expect(screen.queryByText("Couldn't save this file. Please retry.")).toBe(
      null,
    );
    expect(
      sessionReads.filter((r) => r.sha256 === BIG_SHA).length,
    ).toBeGreaterThan(reads);
  });

  it("gives the content pin back when the tile of a Download still waiting for the pin's answer closes", async () => {
    const BIN_SHA = "c".repeat(64);
    payloads.set(BIN_SHA, FILE_BYTES);
    rig.lane.upsert([
      notesEntry({
        refs: "object",
        object: objectRef(BIN_SHA, "application/octet-stream", "published"),
      }),
    ]);
    const tiles = mountTiles([
      { ...FILE_NODE, name: "data.bin", instanceId: "only" },
    ]);
    const download = await screen.findByRole("button", { name: "Download" });
    holdPinPending();
    const unpins = () =>
      rig.lane.session.queued.filter(
        (frame) => frame.kind === "unpin" && frame.artifactIds.includes("doc"),
      );
    fireEvent.click(download);
    expect(unpins()).toEqual([]);

    tiles.close("only");

    // Nothing has answered: the read's own wait for the answer lets go too.
    await waitFor(() => {
      expect(unpins()).toHaveLength(1);
    });
    act(() => {
      rig.lane.flush();
    });
    expect(sessionReads.filter((r) => r.sha256 === BIN_SHA)).toEqual([]);
  });

  it("delivers a late read of an object the new head still names", async () => {
    const source = await mountPage(
      confirmedHead({ "index.html": PAGE_SHA }, 1),
      {},
    );
    const held = await readHeldInFlight(source, PAGE_SHA);

    act(() => {
      rig.lane.upsert([
        pageEntry(
          confirmedHead({ "index.html": SHA_B, "extra.js": PAGE_SHA }, 2),
          {},
        ),
      ]);
    });
    held.open();

    expect(deliveredBytes(await held.result)).toEqual(FIRST_PAGE_BYTES);
  });

  it("keeps the shown head through an unavailable answer, placed where it was shown, and moves it with the next confirmed head", async () => {
    const first = await mountPage(
      confirmedHead({ "index.html": PAGE_SHA }, 1),
      { relativePath: "a/report" },
    );
    expect(first.treePath).toBe("a/report");

    act(() => {
      rig.lane.upsert([pageEntry(null, { relativePath: "b/report" })]);
    });
    expect(pinnedContent("page")?.coverage).toBe("unavailable");
    expect(latestSource().manifest).toBe(first.manifest);
    expect(latestSource().treePath).toBe("a/report");

    act(() => {
      rig.lane.upsert([
        pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 1), {
          relativePath: "b/report",
        }),
      ]);
    });

    expect(latestSource().treePath).toBe("b/report");
    expect(latestSource().manifest.files["index.html"]?.sha256).toBe(PAGE_SHA);
  });

  it("keeps the same source through an unavailable answer that moves nothing", async () => {
    const first = await mountPage(
      confirmedHead({ "index.html": PAGE_SHA }, 1),
      {},
    );

    act(() => {
      rig.lane.upsert([pageEntry(null, {})]);
    });
    expect(pinnedContent("page")?.coverage).toBe("unavailable");

    expect(latestSource()).toBe(first);
    expect(new Set(allSources()).size).toBe(1);
  });

  it("names an artifact whose first answer has no content, and shows no frame", async () => {
    rig.lane.upsert([pageEntry(null, {})]);
    mountTile(NODE);

    expect(
      await screen.findByText("Its content can't be shown here yet."),
    ).toBeTruthy();
    expect(screen.getByText("Report")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
  });

  it("asks for sign-in only while the page has no content to draw", async () => {
    const computer = localHostCredential(mockLocalHostEntry.hostId);
    rig.lane.mode = "queued";
    rig.lane.upsert([
      pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 1), {}),
    ]);
    mountTile(NODE);
    await screen.findByText("Loading…");
    computer.report("needs-reauth", false);
    expect(
      screen.getByText("Sign in again to open this document."),
    ).toBeTruthy();
    expect(screen.queryByText("Loading…")).toBeNull();
    act(() => rig.lane.flush());
    const page = await screen.findByTestId("sandbox-frame");
    expect(
      screen.getByText("Sign in again to open this document."),
    ).toBeTruthy();
    act(() => mocks.sandboxProps.at(-1)?.onStatus("ready"));
    expect(screen.queryByText("Sign in again")).toBeNull();
    computer.report("active", false);
    act(() => mocks.sandboxProps.at(-1)?.onStatus("crashed"));
    computer.report("needs-reauth", false);
    expect(screen.getByTestId("sandbox-frame")).toBe(page);
    expect(screen.queryByText("Sign in again")).toBeNull();
  });

  it("waits with no frame until the pin is answered", async () => {
    rig.lane.mode = "queued";
    rig.lane.upsert([
      pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 1), {}),
    ]);
    mountTile(NODE);

    expect(await screen.findByText("Loading…")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame")).toBeNull();

    act(() => {
      rig.lane.flush();
    });
    expect(await screen.findByTestId("sandbox-frame")).toBeTruthy();
  });

  it.each([
    ["remove", () => rig.lane.remove([markerOf("page")])],
    ["forget", () => rig.lane.forget(["page"])],
  ] as const)(
    "closes the tile when the artifact is gone by %s, and drops a read held from before",
    async (_name, retire) => {
      const source = await mountPage(
        confirmedHead({ "index.html": PAGE_SHA }, 1),
        {},
      );
      const held = await readHeldInFlight(source, PAGE_SHA);

      act(() => {
        retire();
      });
      held.open();

      expect(await screen.findByText("Artifact unavailable.")).toBeTruthy();
      expect(screen.queryByTestId("sandbox-frame")).toBeNull();
      expect(await held.result).toEqual({ unavailable: "failed" });
    },
  );

  it("reads under a new reader when the authority changes with identical references", async () => {
    const first = await mountPage(
      confirmedHead({ "index.html": PAGE_SHA }, 1),
      {},
    );
    const held = await readHeldInFlight(first, PAGE_SHA);

    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.serveCurrentEpoch();
    });
    held.open();

    expect(await held.result).toEqual({ unavailable: "failed" });
    const next = latestSource();
    expect(next.readSpan).not.toBe(first.readSpan);
    expect(next.manifest.files["index.html"]?.sha256).toBe(PAGE_SHA);
    gates.clear();
    expect(deliveredBytes(await read(next, PAGE_SHA))).toEqual(
      FIRST_PAGE_BYTES,
    );
  });

  describe("a fresh read while the pin waits for its answer", () => {
    it("sends it on the answer that names the object, keeping the page drawn and the source", async () => {
      const source = await mountPage(confirmedHead(HEAD_WITH_SCRIPT, 1), {});
      const server = serverOf(source);
      expect(textOf(await server.serve(entryRequestOf(source)))).toContain(
        PAGE_MARKER,
      );
      holdPinPending();

      const waiting = read(source, SHA_B);

      expect(sessionReads.filter((r) => r.sha256 === SHA_B)).toEqual([]);
      expect(textOf(await server.serve(entryRequestOf(source)))).toContain(
        PAGE_MARKER,
      );
      act(() => {
        rig.lane.flush();
      });
      expect(deliveredBytes(await waiting)).toEqual(FIRST_PAGE_BYTES);
      expect(sessionReads.filter((r) => r.sha256 === SHA_B)).toHaveLength(1);
      expect(latestSource()).toBe(source);
    });

    it("sends nothing when the answer no longer names the object", async () => {
      const source = await mountPage(confirmedHead(HEAD_WITH_SCRIPT, 1), {});
      holdPinPending();
      const waiting = read(source, SHA_B);

      rig.lane.upsert([
        pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 2), {}),
      ]);
      act(() => {
        rig.lane.flush();
      });

      expect(await waiting).toEqual({ unavailable: "failed" });
      expect(sessionReads.filter((r) => r.sha256 === SHA_B)).toEqual([]);
    });
  });

  it("reads under a new reader after a context swap of the task session's requester", async () => {
    const readsA: typeof sessionReads = [];
    const readsB: typeof sessionReads = [];
    const requesterA = sessionRequester(rig.questions.hostClient, readsA);
    const requesterB = sessionRequester(rig.questions.hostClient, readsB);
    const treeOf = (requester: typeof requesterA) => (
      <rig.Wrapper>
        <EpicSessionHostClientContext.Provider value={requester}>
          <WhenSessionOpen>
            <TabHostContext.Provider value="host-tile">
              <ObjectArtifactTile node={NODE} epicId={EPIC_ID} />
            </TabHostContext.Provider>
          </WhenSessionOpen>
        </EpicSessionHostClientContext.Provider>
      </rig.Wrapper>
    );
    rig.lane.upsert([
      pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 1), {}),
    ]);
    const view = render(treeOf(requesterA));
    await screen.findByTestId("sandbox-frame");
    const first = latestSource();
    const held = await readHeldInFlight(first, PAGE_SHA);
    expect(readsA).toHaveLength(1);

    view.rerender(treeOf(requesterB));
    held.open();

    expect(await held.result).toEqual({ unavailable: "failed" });
    const next = latestSource();
    expect(next.readSpan).not.toBe(first.readSpan);
    expect(deliveredBytes(await read(next, PAGE_SHA))).toEqual(
      FIRST_PAGE_BYTES,
    );
    expect(readsB.map((r) => r.sha256)).toEqual([PAGE_SHA]);
    expect(readsA).toHaveLength(1);
  });

  it("keeps the frame while a new authority answers without content, then serves what it answers with", async () => {
    await mountPage(confirmedHead({ "index.html": PAGE_SHA }, 1), {});
    const frame = screen.getByTestId("sandbox-frame");
    const first = latestSource();
    act(() => {
      rig.lane.upsert([pageEntry(null, {})]);
    });

    await act(async () => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.serveCurrentEpoch();
      await Promise.resolve();
    });

    expect(screen.getByTestId("sandbox-frame")).toBe(frame);
    expect(
      screen.queryByText("Its content can't be shown here yet."),
    ).toBeNull();

    act(() => {
      rig.lane.upsert([
        pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 1), {}),
      ]);
    });
    await waitFor(() => {
      expect(latestSource().readSpan).not.toBe(first.readSpan);
    });
    expect(screen.getByTestId("sandbox-frame")).toBe(frame);

    act(() => {
      rig.lane.upsert([
        pageEntry(confirmedHead({ "index.html": SHA_B }, 2), {}),
      ]);
    });
    await waitFor(() => {
      expect(latestSource().manifest.files["index.html"].sha256).toBe(SHA_B);
    });
  });

  it("splits a file-layout artifact under a folder-layout parent into its folder and its file", async () => {
    payloads.set(SHA_B, new TextEncoder().encode("console.log(1)"));
    rig.lane.upsert([
      placed(
        {
          id: "plan",
          kind: "spec",
          folderName: "plan",
          layout: "folder",
          relativePath: null,
          parentId: null,
        },
        null,
      ),
      pageEntry(confirmedHead({ "page.html": PAGE_SHA, "app.js": SHA_B }, 1), {
        layout: "file",
        relativePath: "pages/page.html",
        parentId: "plan",
      }),
    ]);
    mountTile(NODE);
    await screen.findByTestId("sandbox-frame");
    const source = latestSource();

    expect([source.treePath, source.entryPath]).toEqual([
      "plan/pages",
      "page.html",
    ]);
    const server = serverOf(source);
    const page = await server.serve(requestOf("plan/pages/page.html"));
    const script = await server.serve(requestOf("plan/pages/app.js"));
    expect(textOf(page)).toContain(PAGE_MARKER);
    expect(textOf(script)).toBe("console.log(1)");
    expect(sessionReads.map((r) => r.sha256).sort()).toEqual(
      [PAGE_SHA, SHA_B].sort(),
    );
    expect(rig.questions.requests("resolvePaths")).toEqual([]);
  });

  it("mounts a file-layout page at the root with an empty tree path", async () => {
    const source = await mountPage(
      confirmedHead({ "page.html": PAGE_SHA }, 1),
      { layout: "file", relativePath: "page.html" },
    );

    expect([source.treePath, source.entryPath]).toEqual(["", "page.html"]);
  });

  it("mounts a folder-layout page under its parent at the parent's folder and the artifact's own", async () => {
    rig.lane.upsert([
      placed(
        {
          id: "plan",
          kind: "spec",
          folderName: "plan",
          layout: "folder",
          relativePath: null,
          parentId: null,
        },
        null,
      ),
      pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 1), {
        parentId: "plan",
      }),
    ]);
    mountTile(NODE);
    await screen.findByTestId("sandbox-frame");

    expect([latestSource().treePath, latestSource().entryPath]).toEqual([
      "plan/report",
      "index.html",
    ]);
  });

  it("reads a captured version through the tile's own host, mounted at the row's folder, with no outside lookup", async () => {
    rig.lane.upsert([
      pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 1), {}),
    ]);
    mountTile({
      ...NODE,
      htmlVersion: {
        manifest: {
          files: {
            "index.html": {
              sha256: SHA_C,
              byteLength: PAGE_BYTES.length,
              mediaType: "text/html",
            },
          },
          capturedAt: 5,
        },
        entryPath: "index.html",
      },
    });
    await screen.findByTestId("sandbox-frame");
    const source = latestSource();

    expect(source.manifest.files["index.html"]?.sha256).toBe(SHA_C);
    expect([source.treePath, source.entryPath]).toEqual([
      "report",
      "index.html",
    ]);
    expect(await read(source, SHA_C)).toEqual({ unavailable: "missing" });
    const outside = await serverOf(source).serve(
      requestOf("report/outside.bin"),
    );
    expect(outside.kind).toBe("unavailable");
    expect(mocks.tabHostReads).toHaveLength(1);
    expect(sessionReads).toEqual([]);
    expect(rig.questions.requests("resolvePaths")).toEqual([]);
  });

  describe("a chosen captured version of a file-layout page under a plain folder", () => {
    const PLANS_PARENT: PlacedFields = {
      id: "plans",
      kind: "spec",
      folderName: "plans",
      layout: "folder",
      relativePath: null,
      parentId: null,
    };
    const GUIDE: Partial<PlacedFields> = {
      layout: "file",
      folderName: "guide",
      relativePath: "docs/guide.html",
      parentId: "plans",
    };

    async function mountGuideVersion(): Promise<void> {
      rig.lane.upsert([
        placed(PLANS_PARENT, null),
        pageEntry(confirmedHead({ "guide.html": PAGE_SHA }, 1), GUIDE),
      ]);
      mountTileInViewTab({
        ...NODE,
        htmlVersion: {
          manifest: {
            files: {
              "docs/guide.html": {
                sha256: SHA_C,
                byteLength: PAGE_BYTES.length,
                mediaType: "text/html",
              },
            },
            capturedAt: 5,
          },
          entryPath: "docs/guide.html",
        },
      });
      await screen.findByTestId("sandbox-frame");
    }

    it("mounts a version keyed under the outer folder at that folder, with its keyed entry, as the chat card does", async () => {
      await mountGuideVersion();

      const source = latestSource();
      expect([source.treePath, source.entryPath]).toEqual([
        "plans",
        "docs/guide.html",
      ]);
      expect(source.manifest.files["docs/guide.html"]?.sha256).toBe(SHA_C);
    });

    it("refuses a link of a version whose folders no longer meet the artifact's", async () => {
      mocks.toast.mockClear();
      rig.lane.upsert([
        placed(PLANS_PARENT, null),
        pageEntry(confirmedHead({ "guide.html": PAGE_SHA }, 1), {
          ...GUIDE,
          relativePath: "guide.html",
        }),
      ]);
      mountTileInViewTab({
        ...NODE,
        htmlVersion: {
          manifest: {
            files: {
              "docs/guide.html": {
                sha256: SHA_C,
                byteLength: PAGE_BYTES.length,
                mediaType: "text/html",
              },
            },
            capturedAt: 5,
          },
          entryPath: "docs/guide.html",
        },
      });
      await screen.findByTestId("sandbox-frame");
      expect([latestSource().treePath, latestSource().entryPath]).toEqual([
        "plans",
        "docs/guide.html",
      ]);
      if (mocks.openPageLink === null) throw new Error("no link opener");

      mocks.openPageLink(
        {
          href: "notes.md",
          pagePath: "plans/docs/guide.html",
          pageUrl: "traycer-artifact://artifact-page--m1/plans/docs/guide.html",
        },
        new AbortController().signal,
      );

      expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
      expect(rig.questions.requests("resolvePaths")).toEqual([]);
    });

    it("opens a link of that page, which stays where the artifact is placed", async () => {
      await mountGuideVersion();
      rig.questions.answer("resolvePaths", (request) => ({
        kind: "answer",
        paths: request.paths.map((path) => ({
          path,
          resolved: { result: "notFound" },
        })),
      }));
      if (mocks.openPageLink === null) throw new Error("no link opener");

      mocks.openPageLink(
        {
          href: "other.html",
          pagePath: "plans/docs/guide.html",
          pageUrl: "traycer-artifact://artifact-page--m1/plans/docs/guide.html",
        },
        new AbortController().signal,
      );

      await waitFor(() => {
        expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
      });
    });
  });

  it("offers sign-in on the reader's computer while a text file waits for bytes", async () => {
    const computer = localHostCredential(mockLocalHostEntry.hostId);
    const held = holdReadsOf(FILE_SHA);
    rig.lane.upsert([notesEntry(textObject())]);
    mountTile(FILE_NODE);
    await held.received;
    expect(screen.queryByText("Loading file…")).toBeNull();
    const download = screen.getByRole("button", { name: "Download" });
    computer.report("needs-reauth", false);
    expect(screen.getByText("notes.txt")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download" })).toBe(download);
    expect(
      screen.getByText("Sign in again to open this document."),
    ).toBeTruthy();
    held.open();
    expect(await screen.findByText(/hello file/)).toBeTruthy();
    expect(screen.queryByText("Sign in again")).toBeNull();
  });

  it("reads a confirmed file through the session's requester and shows it", async () => {
    rig.lane.upsert([notesEntry(textObject())]);
    mountTile(FILE_NODE);

    expect(await screen.findByText(/hello file/)).toBeTruthy();
    expect(sessionReads.map((r) => r.sha256)).toEqual([FILE_SHA]);
    expect(mocks.tabHostReads).toEqual([]);
  });

  it("asks the session again for a local file whose publication is unknown", async () => {
    refused.set(FILE_SHA, "missing");
    rig.lane.upsert([notesEntry(null)]);
    rig.lane.setLocalContent("doc", {
      refs: "object",
      object: objectRef(FILE_SHA, "text/plain", "unknown"),
    });
    vi.useFakeTimers();
    try {
      mountTile(FILE_NODE);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(sessionReads).toHaveLength(1);
      expect(screen.queryByText("Couldn't load this file.")).toBeNull();
      refused.delete(FILE_SHA);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1001);
      });
      expect(screen.getByText(/hello file/)).toBeTruthy();
      expect(sessionReads).toHaveLength(2);
      expect(mocks.tabHostReads).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a file again when the authority changes with the same object", async () => {
    rig.lane.upsert([notesEntry(textObject())]);
    mountTile(FILE_NODE);
    await screen.findByText(/hello file/);
    expect(sessionReads.filter((r) => r.sha256 === FILE_SHA)).toHaveLength(1);

    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      rig.serveCurrentEpoch();
    });

    await waitFor(() =>
      expect(sessionReads.filter((r) => r.sha256 === FILE_SHA)).toHaveLength(2),
    );
    expect(await screen.findByText(/hello file/)).toBeTruthy();
  });

  it("keeps naming a shown file by the row its object was answered with, after a move that answers it unavailable", async () => {
    rig.lane.upsert([notesEntry(textObject())]);
    mountTile(FILE_NODE);
    await screen.findByText(/hello file/);

    act(() => {
      rig.lane.upsert([
        placed({ ...NOTES_FILE, relativePath: "docs/notes.md" }, null),
      ]);
    });

    expect(pinnedContent("doc")?.coverage).toBe("unavailable");
    expect(screen.getByText(/hello file/)).toBeTruthy();
    expect(screen.getAllByText("notes.txt").length).toBeGreaterThan(0);
    expect(screen.queryByText("notes.md")).toBeNull();
  });

  it.each([
    ["a tree path over 1,024 characters", 6, 200],
    ["a folder within 1,024 characters whose entry page is not", 4, 254],
  ])(
    "shows no frame for a page the sandbox cannot mount: %s",
    async (_name, segments, width) => {
      rig.lane.upsert([
        pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 1), {
          relativePath: Array.from({ length: segments }, (_, index) =>
            String(index).repeat(width),
          ).join("/"),
        }),
      ]);
      mountTile(NODE);

      expect(
        await screen.findByText("Its content can't be shown here yet."),
      ).toBeTruthy();
      expect(screen.queryByTestId("sandbox-frame")).toBeNull();
    },
  );

  it("matches a local page with no capture time to the history's current version", async () => {
    mocks.htmlVersionsPage = {
      versions: [
        {
          id: "1".repeat(64),
          versionNumber: 1,
          entryPath: "index.html",
          manifest: {
            files: {
              "index.html": {
                sha256: PAGE_SHA,
                byteLength: PAGE_BYTES.length,
                mediaType: "text/html",
              },
            },
            capturedAt: 1,
          },
        },
      ],
      nextCursor: null,
      currentVersionNumber: 1,
    };
    rig.lane.upsert([pageEntry(null, {})]);
    rig.lane.setLocalContent("page", localHead({ "index.html": PAGE_SHA }));
    mountTileInViewTab(NODE);
    await screen.findByTestId("sandbox-frame");

    await userEvent
      .setup()
      .click(
        screen.getByRole("button", { name: "HTML version history: Latest" }),
      );

    const rows = screen.getAllByRole("menuitemradio");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("Version 1 · Latest");
  });

  it("reads a tab's stored capture through the tile's host once the live head is kept rather than answered", async () => {
    rig.lane.upsert([
      pageEntry(confirmedHead({ "index.html": PAGE_SHA }, 1), {}),
    ]);
    mountTile({
      ...NODE,
      htmlVersion: {
        manifest: {
          files: {
            "index.html": {
              sha256: PAGE_SHA,
              byteLength: PAGE_BYTES.length,
              mediaType: "text/html",
            },
          },
          capturedAt: 1,
        },
        entryPath: "index.html",
      },
    });
    await screen.findByTestId("sandbox-frame");
    const answered = latestSource();
    expect(deliveredBytes(await read(answered, PAGE_SHA))).toEqual(
      FIRST_PAGE_BYTES,
    );
    expect(sessionReads.map((r) => r.sha256)).toEqual([PAGE_SHA]);
    expect(mocks.tabHostReads).toEqual([]);

    act(() => {
      rig.lane.upsert([pageEntry(null, {})]);
    });

    expect(pinnedContent("page")?.coverage).toBe("unavailable");
    const kept = latestSource();
    expect(await read(kept, PAGE_SHA)).toEqual({ unavailable: "missing" });
    expect(mocks.tabHostReads).toHaveLength(1);
    expect(sessionReads).toHaveLength(1);
    const outside = await serverOf(kept).serve(requestOf("report/outside.bin"));
    expect(outside.kind).toBe("unavailable");
    expect(rig.questions.requests("resolvePaths")).toEqual([]);
  });

  describe("a tile that showed the head as the artifact's Latest, while the pin waits for its next answer", () => {
    const PAGE_ONLY = { "index.html": PAGE_SHA };
    const SIGNAL = new AbortController().signal;

    /** A stored capture equal to the live head, so the tile shows Latest. */
    function captureOf(files: Record<string, string>) {
      return {
        manifest: {
          files: Object.fromEntries(
            Object.entries(files).map(([path, sha]) => [
              path,
              {
                sha256: sha,
                byteLength: bytesOf(sha).length,
                mediaType: path.endsWith(".js")
                  ? "text/javascript"
                  : "text/html",
              },
            ]),
          ),
          capturedAt: 1,
        },
        entryPath: "index.html",
      };
    }

    async function showLatest(files: Record<string, string>) {
      rig.lane.upsert([pageEntry(confirmedHead(files, 1), {})]);
      const view = mountTile({ ...NODE, htmlVersion: captureOf(files) });
      await screen.findByTestId("sandbox-frame");
      return { view, answered: latestSource() };
    }

    it("keeps its source and mount through the gap, with no outside lookups and no reads of the tile's host, and resumes them on the live answer", async () => {
      const { answered } = await showLatest(PAGE_ONLY);
      answerOutsideFile();

      holdPinPending();

      expect(latestSource()).toBe(answered);
      expect(mocks.frameMounts).toBe(1);
      expect(mocks.tabHostReads).toEqual([]);
      expect(
        await answered.resolveOutsideReference("outside.bin", SIGNAL),
      ).toBe("unavailable");
      expect(rig.questions.requests("resolvePaths")).toEqual([]);

      act(() => {
        rig.lane.flush();
      });

      expect(latestSource()).toBe(answered);
      expect(mocks.frameMounts).toBe(1);
      expect(
        await answered.resolveOutsideReference("outside.bin", SIGNAL),
      ).not.toBe("unavailable");
      expect(rig.questions.requests("resolvePaths")).toEqual([
        { epicId: EPIC_ID, paths: ["outside.bin"] },
      ]);
    });

    /** A live page open in a view tab, and how its page opens a link to a sibling. */
    async function mountLinkedPage(withCapture: boolean): Promise<() => void> {
      rig.lane.upsert([pageEntry(confirmedHead(PAGE_ONLY, 1), {})]);
      mountTileInViewTab(
        withCapture ? { ...NODE, htmlVersion: captureOf(PAGE_ONLY) } : NODE,
      );
      await screen.findByTestId("sandbox-frame");
      rig.questions.answer("resolvePaths", (request) => ({
        kind: "answer",
        paths: request.paths.map((path) => ({
          path,
          resolved: { result: "notFound" },
        })),
      }));
      return () => {
        if (mocks.openPageLink === null) throw new Error("no link opener");
        mocks.openPageLink(
          {
            href: "../sibling/index.html",
            pagePath: "report/index.html",
            pageUrl: "traycer-artifact://artifact-page--m1/report/index.html",
          },
          SIGNAL,
        );
      };
    }

    it("opens a page link only while the pin answers live: none is looked up through the gap, and one is after the live answer", async () => {
      const open = await mountLinkedPage(true);
      holdPinPending();

      open();

      expect(rig.questions.requests("resolvePaths")).toEqual([]);
      act(() => {
        rig.lane.flush();
      });
      open();
      await waitFor(() => {
        expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
      });
    });

    it.each([
      ["moved to another folder", false],
      ["moved to another folder and back", true],
    ])(
      "sends no ask for a link queued when its page is %s before the ask goes out",
      async (_label, movedBack) => {
        const open = await mountLinkedPage(false);
        const shown = latestSource();
        const release = Promise.withResolvers<void>();
        dispatchHold.gate = release.promise;
        open();
        await waitFor(() => {
          expect(dispatchHold.sending).toHaveLength(1);
        });

        // The index stays confirmed; the artifact is now in another folder.
        act(() => {
          rig.lane.upsert([pageEntry(null, { folderName: "elsewhere" })]);
        });
        if (movedBack)
          act(() => {
            rig.lane.upsert([pageEntry(null, {})]);
          });
        // Nothing was captured, so the tile keeps its source while the row
        // moves: only the placement tells the link its page is gone.
        expect(latestSource()).toBe(shown);
        expect(shown.treePath).toBe("report");
        release.resolve();
        await Promise.allSettled(dispatchHold.sending);

        expect(rig.questions.requests("resolvePaths")).toEqual([]);
      },
    );

    it("shows the stored capture through the tile's host, with no outside lookup, once the live answer moves to another head", async () => {
      await showLatest(PAGE_ONLY);
      holdPinPending();

      rig.lane.upsert([
        pageEntry(confirmedHead({ "index.html": SHA_B }, 2), {}),
      ]);
      act(() => {
        rig.lane.flush();
      });

      const advanced = latestSource();
      expect(advanced.manifest.files["index.html"]?.sha256).toBe(PAGE_SHA);
      expect(await read(advanced, PAGE_SHA)).toEqual({
        unavailable: "missing",
      });
      expect(mocks.tabHostReads).toHaveLength(1);
      expect(sessionReads).toEqual([]);
      expect(
        await advanced.resolveOutsideReference("outside.bin", SIGNAL),
      ).toBeNull();
      expect(rig.questions.requests("resolvePaths")).toEqual([]);
    });

    it("shows the stored capture through the tile's host, with no outside lookup, for a tile mounted during the gap", async () => {
      rig.lane.upsert([pageEntry(confirmedHead(PAGE_ONLY, 1), {})]);
      mountTile(NODE);
      await screen.findByTestId("sandbox-frame");
      holdPinPending();

      mountTile({
        ...NODE,
        instanceId: "instance-page-2",
        htmlVersion: captureOf(PAGE_ONLY),
      });

      const mounted = latestSource();
      expect(await read(mounted, PAGE_SHA)).toEqual({
        unavailable: "missing",
      });
      expect(mocks.tabHostReads).toHaveLength(1);
      expect(sessionReads).toEqual([]);
      expect(
        await mounted.resolveOutsideReference("outside.bin", SIGNAL),
      ).toBeNull();
    });

    it("gives no continuity to a tab whose chosen version changed and changed back during the gap, until the pin answers", async () => {
      const { view } = await showLatest(PAGE_ONLY);
      holdPinPending();

      view.show(NODE);
      view.show({ ...NODE, htmlVersion: captureOf(PAGE_ONLY) });

      expect(await read(latestSource(), PAGE_SHA)).toEqual({
        unavailable: "missing",
      });
      expect(mocks.tabHostReads).toHaveLength(1);
      act(() => {
        rig.lane.flush();
      });
      expect(deliveredBytes(await read(latestSource(), PAGE_SHA))).toEqual(
        FIRST_PAGE_BYTES,
      );
      expect(sessionReads.map((r) => r.sha256)).toEqual([PAGE_SHA]);
    });

    it("sends a read of a page file never loaded only once the live answer arrives", async () => {
      const { answered } = await showLatest(HEAD_WITH_SCRIPT);
      holdPinPending();

      const waiting = read(answered, SHA_B);

      expect(sessionReads.filter((r) => r.sha256 === SHA_B)).toEqual([]);
      act(() => {
        rig.lane.flush();
      });
      expect(deliveredBytes(await waiting)).toEqual(FIRST_PAGE_BYTES);
      expect(sessionReads.filter((r) => r.sha256 === SHA_B)).toHaveLength(1);
      expect(mocks.tabHostReads).toEqual([]);
    });
  });

  describe("a file tile that showed its object as the artifact's Latest, while the pin waits for its next answer", () => {
    const stored = {
      id: "version-1",
      versionNumber: 1,
      object: {
        sha256: FILE_SHA,
        byteLength: FILE_BYTES.length,
        mediaType: "text/plain",
      },
      capturedAt: 1,
    };

    async function showLatestFile() {
      mocks.fileVersionsPage = {
        versions: [stored],
        nextCursor: null,
        currentVersionNumber: 1,
      };
      rig.lane.upsert([notesEntry(textObject())]);
      const view = mountTile({ ...FILE_NODE, fileVersion: stored });
      await screen.findByText(/hello file/);
      return view;
    }

    it("keeps the preview and reads nothing more through the gap and after the live answer", async () => {
      await showLatestFile();

      holdPinPending();

      expect(screen.getByText(/hello file/)).toBeTruthy();
      expect(sessionReads).toHaveLength(1);
      expect(mocks.tabHostReads).toEqual([]);
      act(() => {
        rig.lane.flush();
      });
      expect(screen.getByText(/hello file/)).toBeTruthy();
      expect(sessionReads).toHaveLength(1);
      expect(mocks.tabHostReads).toEqual([]);
    });

    it("shows the stored capture through the tile's host once the live answer moves to another object", async () => {
      await showLatestFile();
      holdPinPending();

      rig.lane.upsert([
        notesEntry({
          refs: "object",
          object: objectRef(SHA_B, "text/plain", "published"),
        }),
      ]);
      act(() => {
        rig.lane.flush();
      });

      expect(await screen.findByText("Couldn't load this file.")).toBeTruthy();
      expect(mocks.tabHostReads.length).toBeGreaterThan(0);
      expect(sessionReads.filter((r) => r.sha256 === SHA_B)).toEqual([]);
    });

    it("still shows the preview when the tile whose reader read it is closed, because another tile of the artifact waits on the same read", async () => {
      mocks.fileVersionsPage = {
        versions: [stored],
        nextCursor: null,
        currentVersionNumber: 1,
      };
      rig.lane.upsert([notesEntry(textObject())]);
      const held = holdReadsOf(FILE_SHA);
      const tiles = mountTiles([
        { ...FILE_NODE, instanceId: "first", fileVersion: stored },
        { ...FILE_NODE, instanceId: "second", fileVersion: stored },
      ]);
      await held.received;

      tiles.close("first");
      held.open();

      expect(await screen.findByText(/hello file/)).toBeTruthy();
      expect(screen.queryByText("Couldn't load this file.")).toBeNull();
    });

    it("keeps the Latest it showed through the gap when the version history then names another version as current, and decides again from history once the pin answers", async () => {
      const view = await showLatestFile();
      holdPinPending();

      mocks.fileVersionsPage = {
        versions: [{ ...stored, id: "version-2", versionNumber: 2 }, stored],
        nextCursor: null,
        currentVersionNumber: 2,
      };
      view.show({ ...FILE_NODE, fileVersion: stored });

      expect(screen.getByText(/hello file/)).toBeTruthy();
      expect(sessionReads).toHaveLength(1);
      expect(mocks.tabHostReads).toEqual([]);
      act(() => {
        rig.lane.flush();
      });
      expect(await screen.findByText("Couldn't load this file.")).toBeTruthy();
      expect(mocks.tabHostReads).not.toEqual([]);
    });

    it("never moves a tile that showed its capture to Latest during the gap, even when the version history then says the capture is current", async () => {
      rig.lane.upsert([notesEntry(textObject())]);
      const view = mountTile({ ...FILE_NODE, fileVersion: stored });
      expect(await screen.findByText("Couldn't load this file.")).toBeTruthy();
      expect(sessionReads).toEqual([]);
      holdPinPending();

      mocks.fileVersionsPage = {
        versions: [stored],
        nextCursor: null,
        currentVersionNumber: 1,
      };
      view.show({ ...FILE_NODE, fileVersion: stored });

      expect(screen.getByText("Couldn't load this file.")).toBeTruthy();
      expect(sessionReads).toEqual([]);
      act(() => {
        rig.lane.flush();
      });
      expect(await screen.findByText(/hello file/)).toBeTruthy();
      expect(sessionReads.map((r) => r.sha256)).toEqual([FILE_SHA]);
    });

    it("shows the stored capture through the tile's host for a tile mounted during the gap", async () => {
      await showLatestFile();
      holdPinPending();

      mountTile({
        ...FILE_NODE,
        instanceId: "instance-doc-2",
        fileVersion: stored,
      });

      expect(await screen.findByText("Couldn't load this file.")).toBeTruthy();
      expect(mocks.tabHostReads.length).toBeGreaterThan(0);
    });
  });

  it("reads a tab's stored file capture through the tile's host once the live object is kept rather than answered", async () => {
    const stored = {
      id: "version-1",
      versionNumber: 1,
      object: {
        sha256: FILE_SHA,
        byteLength: FILE_BYTES.length,
        mediaType: "text/plain",
      },
      capturedAt: 1,
    };
    mocks.fileVersionsPage = {
      versions: [stored],
      nextCursor: null,
      currentVersionNumber: 1,
    };
    rig.lane.upsert([notesEntry(textObject())]);
    mountTile({ ...FILE_NODE, fileVersion: stored });
    await screen.findByText(/hello file/);
    expect(sessionReads.map((r) => r.sha256)).toEqual([FILE_SHA]);
    expect(mocks.tabHostReads).toEqual([]);

    act(() => {
      rig.lane.upsert([notesEntry(null)]);
    });

    expect(await screen.findByText("Couldn't load this file.")).toBeTruthy();
    expect(mocks.tabHostReads.length).toBeGreaterThan(0);
    expect(sessionReads).toHaveLength(1);
  });

  describe("own bytes at delivery", () => {
    it.each([
      [
        "the authority epoch changes with the same head",
        () => {
          rig.lane.changeAuthorityEpoch("epoch-2");
          rig.serveCurrentEpoch();
        },
      ],
      ["the artifact is removed", () => rig.lane.remove([markerOf("page")])],
      [
        "the pin answers a head that no longer names the object",
        () =>
          rig.lane.upsert([
            pageEntry(confirmedHead({ "index.html": SHA_B }, 2), {}),
          ]),
      ],
    ] as const)(
      "serves a warmed page no more once %s",
      async (_name, retire) => {
        const source = await mountPage(
          confirmedHead({ "index.html": PAGE_SHA }, 1),
          {},
        );
        const server = serverOf(source);
        const warmed = await server.serve(entryRequestOf(source));
        expect(textOf(warmed)).toContain(PAGE_MARKER);

        act(() => {
          retire();
        });

        expect(
          textOf(await server.serve(entryRequestOf(source))),
        ).not.toContain(PAGE_MARKER);
      },
    );

    it("tells the hand-off the reply is no longer current once the authority retires", async () => {
      const source = await mountPage(
        confirmedHead({ "index.html": PAGE_SHA }, 1),
        {},
      );
      const reply = await serverOf(source).serve(entryRequestOf(source));
      expect(textOf(reply)).toContain(PAGE_MARKER);
      expect(reply.isCurrent?.()).toBe(true);

      act(() => {
        rig.lane.changeAuthorityEpoch("epoch-2");
        rig.serveCurrentEpoch();
      });

      expect(reply.isCurrent?.()).toBe(false);
    });

    it("attaches no check to an own file read through a reader with no fence", async () => {
      const server = new ArtifactServer({
        treePath: "report",
        manifest: {
          files: {
            "index.html": {
              sha256: PAGE_SHA,
              byteLength: PAGE_BYTES.length,
              mediaType: "text/html",
            },
          },
        },
        readSpan: (_sha256, offset, length) =>
          Promise.resolve({
            bytes: PAGE_BYTES.slice(offset, offset + length),
            totalBytes: PAGE_BYTES.length,
            mediaType: "text/html",
          }),
        document: DOCUMENT_OPTIONS,
      });

      const reply = await server.serve(requestOf("report/index.html"));

      expect(textOf(reply)).toContain(PAGE_MARKER);
      expect(reply.isCurrent).toBeUndefined();
    });
  });
});
