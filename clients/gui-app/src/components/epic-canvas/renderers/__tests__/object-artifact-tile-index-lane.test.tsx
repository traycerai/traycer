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
import { use, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type {
  EpicIndexContentRefs,
  EpicIndexLocalContentRefs,
  EpicIndexLocalObjectRef,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  epicReadArtifactObjectRequestSchema,
  type EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  createJoiningReadArtifactObject,
  type JoiningReadArtifactObject,
} from "@/lib/host/test-support/joining-read-artifact-object";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { HtmlArtifactLinkContext } from "@/components/html-artifact/html-artifact-link-context";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import type { EpicListFileArtifactVersionsResponse } from "@traycer/protocol/host/epic/file-artifact-versions";
import type { EpicListHtmlArtifactVersionsResponse } from "@traycer/protocol/host/epic/html-artifact-versions";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import type { ArtifactDocumentOptions } from "@/lib/sandbox/artifact-serving/artifact-document";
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

const EPIC_ID = "epic-tile-outside";
const TAB_ID = "tab-tile-outside";
const PAGE_SHA = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const OUTSIDE_SHA = "d".repeat(64);
const FILE_SHA = "f".repeat(64);
const PAGE_MARKER = "traycer-own-page";
const PAGE_BYTES = new TextEncoder().encode(
  `<html><body>${PAGE_MARKER}</body></html>`,
);
const FILE_BYTES = new TextEncoder().encode("hello file");
const OUTSIDE_PATH = "outside.bin";
const CONTENT = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

const DOCUMENT_OPTIONS: ArtifactDocumentOptions = {
  policySource: "traycer-sandbox:",
  csp: null,
  nonce: "n-1",
  shortcuts: [],
  theme: {
    appliesToRoot: true,
    colorScheme: "dark",
    background: null,
    variables: {},
  },
};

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
  downloadBlobToDevice: vi.fn<(blob: Blob, name: string) => Promise<void>>(),
  // The tile's own reader: a different requester from the task session's.
  tabHostReads: [] as unknown[],
  sandboxProps: [] as Array<{ readonly source: SandboxSource }>,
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
  SandboxFrame: (props: { readonly source: SandboxSource }) => {
    mocks.sandboxProps.push(props);
    mocks.openPageLink = use(HtmlArtifactLinkContext);
    useEffect(() => {
      mocks.frameMounts += 1;
    }, []);
    return <div data-testid="sandbox-frame" />;
  },
}));
vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifactBodyLease: () => undefined,
  useEpicCommentRoomAvailability: () => ({ kind: "checking" as const }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  const versionPageOf = (method: string): unknown => {
    if (method === "epic.listHtmlArtifactVersions") return EMPTY_VERSION_PAGE;
    if (method === "epic.listFileArtifactVersions")
      return mocks.fileVersionsPage ?? NO_FILE_VERSIONS;
    return undefined;
  };
  return {
    ...actual,
    useHostQuery: (args: { readonly method: string }) => ({
      data: versionPageOf(args.method),
      isPending: false,
      isError: false,
      isFetching: false,
      refetch: () => undefined,
    }),
  };
});
vi.mock("@/lib/files/save-blob-to-disk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/save-blob-to-disk")>()),
  downloadBlobToDevice: mocks.downloadBlobToDevice,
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
vi.mock("@/hooks/use-epic-store", () => ({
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

const sessionReads: Array<{
  readonly epicId: string;
  readonly sha256: string;
  readonly offset: number;
  readonly length: number;
}> = [];

/** What the task peer holds, by object; anything else is a page. */
const payloads = new Map<string, Uint8Array>();
/** Objects the peer answers `unavailable`, with the reason. */
const refused = new Map<string, "missing" | "failed">();
/** While set, a path ask waits here before the client sends it, as a queued one does. */
const dispatchHold: {
  gate: Promise<void> | null;
  readonly sending: Array<Promise<unknown>>;
} = { gate: null, sending: [] };
/** While set, byte reads go through a real request coordinator, which joins identical queued reads. */
const joining: {
  route: JoiningReadArtifactObject | null;
} = { route: null };
/** Objects whose read is checked at dispatch, after its gate, as a queued request is. */
const queuedDispatch = new Set<string>();
/** Settles when a queued read of the object is withdrawn at dispatch. */
const withdrawals = new Map<string, () => void>();
/** A read of an object waits here until its gate opens. */
const gates = new Map<
  string,
  { readonly gate: Promise<void>; readonly arrived: () => void }
>();

let rig: IndexLaneRig;

function base64(bytes: Uint8Array): string {
  // In chunks: spreading a large array into one call overflows the stack.
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192)
    binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(binary);
}

function bytesOf(sha256: string): Uint8Array {
  return payloads.get(sha256) ?? PAGE_BYTES;
}

/**
 * Holds every read of `sha256` made from now until `open()`; `received`
 * settles when the first held request reaches a session requester.
 */
function holdReadsOf(sha256: string): {
  readonly open: () => void;
  readonly received: Promise<void>;
} {
  let open: () => void = () => undefined;
  let arrived: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const received = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  gates.set(sha256, { gate, arrived });
  return { open, received };
}

function dispatchSignalOf(options: unknown): object | null {
  return typeof options === "object" &&
    options !== null &&
    "dispatchSignal" in options &&
    typeof options.dispatchSignal === "object"
    ? options.dispatchSignal
    : null;
}

/** The task session's requester: byte reads are scripted, all else is the fake's. */
function sessionRequester(
  original: HostClient<import("@/lib/host").HostRpcRegistry>,
  reads: typeof sessionReads,
): HostClient<import("@/lib/host").HostRpcRegistry> {
  return new Proxy(original, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      if (property !== "requestWithOptions" || typeof value !== "function")
        return value;
      return (method: string, params: unknown, options: unknown): unknown => {
        if (method !== "epic.readArtifactObject") {
          const held = dispatchHold.gate;
          if (method !== "epic.index.resolvePaths" || held === null)
            return Reflect.apply(value, target, [method, params, options]);
          const sending = held.then((): unknown =>
            Reflect.apply(value, target, [method, params, options]),
          );
          dispatchHold.sending.push(sending);
          return sending;
        }
        const request = epicReadArtifactObjectRequestSchema.parse(params);
        if (request.want.kind !== "range") {
          throw new Error("expected a range read");
        }
        const { offset, length } = request.want;
        reads.push({
          epicId: request.epicId,
          sha256: request.sha256,
          offset,
          length,
        });
        const answer = async (): Promise<EpicReadArtifactObjectResponse> => {
          const held = gates.get(request.sha256);
          held?.arrived();
          await held?.gate;
          if (
            queuedDispatch.has(request.sha256) &&
            !hostDispatchIsCurrent(dispatchSignalOf(options))
          ) {
            withdrawals.get(request.sha256)?.();
            throw new HostRequestAbortedError({
              message: "withdrawn before dispatch",
              requestId: "queued",
              method,
              mayHaveDispatched: false,
            });
          }
          const reason = refused.get(request.sha256);
          if (reason !== undefined) return { kind: "unavailable", reason };
          const all = bytesOf(request.sha256);
          return {
            kind: "bytes",
            bytesBase64: base64(all.slice(offset, offset + length)),
            offset,
            totalBytes: all.length,
            mediaType: "application/octet-stream",
          };
        };
        return joining.route === null
          ? answer()
          : joining.route(request, undefined, answer);
      };
    },
  });
}

function objectRef<Status extends EpicIndexLocalObjectRef["status"]>(
  sha256: string,
  mediaType: string,
  status: Status,
): Omit<EpicIndexLocalObjectRef, "status"> & { readonly status: Status } {
  return { sha256, byteLength: bytesOf(sha256).length, mediaType, status };
}

/** A head naming `files` (path to object), as the index confirms it. */
function confirmedHead(
  files: Record<string, string>,
  capturedAt: number,
): EpicIndexContentRefs {
  return {
    refs: "head",
    head: {
      files: Object.fromEntries(
        Object.entries(files).map(([path, sha]) => [
          path,
          objectRef(
            sha,
            path.endsWith(".js") ? "text/javascript" : "text/html",
            "published",
          ),
        ]),
      ),
      capturedAt,
    },
  };
}

/** The same kind of head as the serving computer holds it before Traycer cloud accepts it. */
function localHead(files: Record<string, string>): EpicIndexLocalContentRefs {
  return {
    refs: "head",
    head: {
      files: Object.fromEntries(
        Object.entries(files).map(([path, sha]) => [
          path,
          objectRef(sha, "text/html", "unknown"),
        ]),
      ),
      capturedAt: null,
    },
  };
}

interface PlacedFields {
  readonly id: string;
  readonly kind: "html" | "file" | "spec";
  readonly folderName: string;
  readonly layout: "folder" | "file";
  readonly relativePath: string | null;
  readonly parentId: string | null;
}

function placed(
  fields: PlacedFields,
  content: EpicIndexContentRefs | null,
): FakeIndexEntry {
  const base = entryOf(fields.id, {
    kind: fields.kind,
    title: fields.id === "page" ? "Report" : fields.id,
    parentId: fields.parentId,
    relativePath: fields.relativePath,
  });
  return {
    artifact: {
      ...base.artifact,
      folderName: fields.folderName,
      layout: fields.layout,
    },
    content,
  };
}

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
  const tree = (shown: EpicArtifactRef) => (
    <rig.Wrapper>
      <WhenSessionOpen>
        <TabHostContext.Provider value="host-tile">
          <ObjectArtifactTile node={shown} epicId={EPIC_ID} />
        </TabHostContext.Provider>
      </WhenSessionOpen>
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
    mocks.frameMounts = 0;
    mocks.sandboxProps = [];
    mocks.openPageLink = null;
    mocks.downloadBlobToDevice.mockReset();
    mocks.downloadBlobToDevice.mockResolvedValue(undefined);
    sessionReads.length = 0;
    payloads.clear();
    payloads.set(OUTSIDE_SHA, CONTENT);
    payloads.set(FILE_SHA, FILE_BYTES);
    refused.clear();
    gates.clear();
    queuedDispatch.clear();
    joining.route = null;
    dispatchHold.gate = null;
    dispatchHold.sending.length = 0;
    withdrawals.clear();
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    mocks.sessionClient = sessionRequester(
      rig.questions.hostClient,
      sessionReads,
    );
    setTestEpicSessionHostClientResolver(() => mocks.sessionClient);
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    mocks.sessionClient = null;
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

  it("shows no frame for content that is unavailable after an authority change, whatever was shown before", async () => {
    await mountPage(confirmedHead({ "index.html": PAGE_SHA }, 1), {});
    act(() => {
      rig.lane.upsert([pageEntry(null, {})]);
    });
    expect(screen.queryByTestId("sandbox-frame")).not.toBeNull();

    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
    });

    expect(
      await screen.findByText("Its content can't be shown here yet."),
    ).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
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

  it("reads a confirmed file through the session's requester and shows it", async () => {
    rig.lane.upsert([notesEntry(textObject())]);
    mountTile(FILE_NODE);

    expect(await screen.findByText(/hello file/)).toBeTruthy();
    expect(sessionReads.map((r) => r.sha256)).toEqual([FILE_SHA]);
    expect(mocks.tabHostReads).toEqual([]);
  });

  it("says a local file with missing bytes can't load, through the session's requester", async () => {
    refused.set(FILE_SHA, "missing");
    rig.lane.upsert([notesEntry(null)]);
    rig.lane.setLocalContent("doc", {
      refs: "object",
      object: objectRef(FILE_SHA, "text/plain", "unknown"),
    });
    mountTile(FILE_NODE);

    expect(await screen.findByText("Couldn't load this file.")).toBeTruthy();
    expect(screen.queryByText("Artifact unavailable.")).toBeNull();
    expect(sessionReads.length).toBeGreaterThan(0);
    expect(mocks.tabHostReads).toEqual([]);
  });

  it("reads a file again when the authority changes with the same object", async () => {
    rig.lane.upsert([notesEntry(textObject())]);
    mountTile(FILE_NODE);
    await screen.findByText(/hello file/);
    expect(sessionReads.filter((r) => r.sha256 === FILE_SHA)).toHaveLength(1);

    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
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
        () => rig.lane.changeAuthorityEpoch("epoch-2"),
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
