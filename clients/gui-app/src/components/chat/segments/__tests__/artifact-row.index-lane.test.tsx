/**
 * The real `ArtifactRow` on a task read through the index lane. The chat
 * scope's client and the task session's requester are two recording peers: a
 * read of the turn's capture or of an older version goes through the first,
 * a read of the current version through the second, so each test can tell
 * which one a page was read through. The sandbox frame is a shim that keeps
 * the `source` it was handed.
 */
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { use, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { markerOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { EpicIndexContentRefs } from "@traycer/protocol/host/epic/index-subscribe";
import type {
  EpicListHtmlArtifactVersionsResponse,
  HtmlArtifactVersion,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ArtifactCardSegment } from "@/components/chat/segments/artifact-card-segment";
import { ArtifactRow } from "@/components/chat/segments/artifact-row";
import { createDetachableIndex } from "@/components/epic-canvas/renderers/__tests__/detachable-index";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  DOCUMENT_OPTIONS,
  PAGE_BYTES,
  PAGE_MARKER,
  bytesOf,
  confirmedHead,
  holdReadsOf,
  localHead,
  payloads,
  placed,
  resetSessionReads,
  sessionReads,
  sessionRequester,
  type PlacedFields,
} from "@/components/epic-canvas/renderers/__tests__/index-lane-session-reads";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { HtmlArtifactLinkContext } from "@/components/html-artifact/html-artifact-link-context";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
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
} from "@/lib/sandbox/artifact-serving/artifact-server";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { ChatFindForceTileInstanceIdContext } from "@/stores/chats/chat-find-force-store-context";
import {
  HEAD_SHA,
  OTHER_SHA,
  STAMP,
  STAMP_SHA,
  makeArtifactReadClient,
  savedVersion,
  scopeWithClient,
} from "./artifact-row-fixtures";

const EPIC_ID = "epic-row-index";
const TAB_ID = "tab-row-index";
const OUTSIDE_PATH = "outside.bin";
const SIBLING_SHA = "e".repeat(64);

const mocks = vi.hoisted(() => ({
  frameMounts: 0,
  sandboxProps: [] as Array<{ readonly source: SandboxSource }>,
  history: null as EpicListHtmlArtifactVersionsResponse | null,
  // The link opener the frame is given by the card's own link provider.
  openPageLink: null as
    | ((link: SandboxArtifactLink, documentSignal: AbortSignal) => void)
    | null,
  toast: vi.fn<(message: string) => void>(),
  openTile: vi.fn<(intent: TileOpenIntent) => null>(() => null),
  sessionClient: null as HostClient<
    import("@/lib/host").HostRpcRegistry
  > | null,
}));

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
vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: mocks.toast,
}));
vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useEpicStore: <T,>(
    selector: (state: {
      artifacts: { byId: Record<string, never>; allIds: string[] };
      // Read by the projected row, drawn while the index is withheld.
      deletedArtifacts: { byId: Record<string, never> };
    }) => T,
  ): T =>
    selector({
      artifacts: { byId: {}, allIds: [] },
      deletedArtifacts: { byId: {} },
    }),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: mocks.openTile,
  }),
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
  useHostQuery: (args: { readonly method: string }) => ({
    data:
      args.method === "epic.listHtmlArtifactVersions"
        ? (mocks.history ?? undefined)
        : undefined,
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
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: () => null,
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
const { DetachableIndex, detach: detachIndex } = createDetachableIndex();

/** The chat scope's own client: what a capture or an older version is read through. */
const chat = {
  reads: [] as string[],
  refused: new Map<string, "missing" | "failed">(),
  gates: new Map<
    string,
    { readonly gate: Promise<void>; readonly arrived: () => void }
  >(),
};

function holdChatReads(sha256: string): {
  readonly open: () => void;
  readonly received: Promise<void>;
} {
  const opened = Promise.withResolvers<void>();
  const arrived = Promise.withResolvers<void>();
  chat.gates.set(sha256, {
    gate: opened.promise,
    arrived: arrived.resolve,
  });
  return { open: opened.resolve, received: arrived.promise };
}

const chatClient = makeArtifactReadClient(async (params) => {
  chat.reads.push(params.sha256);
  const held = chat.gates.get(params.sha256);
  held?.arrived();
  await held?.gate;
  const reason = chat.refused.get(params.sha256);
  if (reason !== undefined) return { kind: "unavailable", reason };
  if (params.want.kind !== "range") throw new Error("expected a range read");
  const { offset, length } = params.want;
  const all = bytesOf(params.sha256);
  return {
    kind: "bytes",
    bytesBase64: btoa(
      String.fromCharCode(...all.slice(offset, offset + length)),
    ),
    offset,
    totalBytes: all.length,
    mediaType: "text/html",
  };
});

const SCOPE = { ...scopeWithClient(chatClient), epicId: EPIC_ID };
/** The scope a mounted row reads, which a test can swap before it shows the row again. */
const scopeInUse = { current: SCOPE };

/** The turn's stamp, for the artifact the lane holds as `page`. */
const PAGE_STAMP: ToolCallArtifactStamp = {
  ...STAMP,
  artifactId: "page",
  title: "Report",
};

/** A stamp that also names a second file the chat host can lose. */
const TWO_FILE_STAMP: ToolCallArtifactStamp = {
  ...PAGE_STAMP,
  manifest: {
    ...PAGE_STAMP.manifest,
    files: {
      ...PAGE_STAMP.manifest.files,
      "app.js": {
        sha256: SIBLING_SHA,
        byteLength: 20,
        mediaType: "text/javascript",
      },
    },
  },
};

const PAGE_AT_REPORT: PlacedFields = {
  id: "page",
  kind: "html",
  folderName: "report",
  layout: "folder",
  relativePath: null,
  parentId: null,
};

const PLANS_PARENT: PlacedFields = {
  id: "plans",
  kind: "spec",
  folderName: "plans",
  layout: "folder",
  relativePath: null,
  parentId: null,
};

const GUIDE_FILE: PlacedFields = {
  id: "page",
  kind: "html",
  folderName: "guide",
  layout: "file",
  relativePath: "docs/guide.html",
  parentId: "plans",
};

/** A file-layout page now at `plans/guide.html`, which a capture keyed `docs/guide.html` no longer meets. */
const MOVED_GUIDE_FILE: PlacedFields = {
  ...GUIDE_FILE,
  relativePath: "guide.html",
};

const HEAD = confirmedHead({ "index.html": HEAD_SHA }, 2_000);

function pageEntry(
  content: EpicIndexContentRefs | null,
  fields: Partial<PlacedFields>,
): FakeIndexEntry {
  return placed({ ...PAGE_AT_REPORT, ...fields }, content);
}

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

interface ChatParts {
  readonly row: boolean;
  readonly card: boolean;
}

/** One chat's turn: the inline row and a plain card, either of which a test can show or not. */
function mountChat(
  stamp: ToolCallArtifactStamp,
  taskView: boolean,
  initial: ChatParts,
): { readonly show: (parts: ChatParts) => void } {
  const tree = (parts: ChatParts) => (
    <rig.Wrapper>
      <WhenSessionOpen>
        <TooltipProvider>
          <ChatFindForceTileInstanceIdContext value="chat-tile">
            <EpicViewTabContext value={taskView ? TAB_ID : null}>
              <TabHostContext.Provider value="host-1">
                <DetachableIndex>
                  <ChatAttachmentScopeContext.Provider
                    value={scopeInUse.current}
                  >
                    {parts.row ? (
                      <ArtifactRow
                        toolCallId="tool-call-1"
                        artifact={stamp}
                        fallback={<div data-testid="fallback" />}
                      />
                    ) : null}
                    {parts.card ? (
                      <ArtifactCardSegment
                        findUnitId={null}
                        operation="update"
                        artifactKind="spec"
                        artifactId="plain"
                        title="Plain card"
                        change={null}
                      />
                    ) : null}
                  </ChatAttachmentScopeContext.Provider>
                </DetachableIndex>
              </TabHostContext.Provider>
            </EpicViewTabContext>
          </ChatFindForceTileInstanceIdContext>
        </TooltipProvider>
      </WhenSessionOpen>
    </rig.Wrapper>
  );
  const view = render(tree(initial));
  return { show: (parts) => view.rerender(tree(parts)) };
}

function mountRow(stamp: ToolCallArtifactStamp, taskView: boolean): void {
  mountChat(stamp, taskView, { row: true, card: false });
}

type ArtifactSource = Extract<SandboxSource, { kind: "artifact" }>;

function latestSource(): ArtifactSource {
  const source = mocks.sandboxProps.at(-1)?.source;
  if (source?.kind !== "artifact")
    throw new Error("Expected an artifact source.");
  return source;
}

function shaOf(source: ArtifactSource, path: string): string | undefined {
  return source.manifest.files[path]?.sha256;
}

/** Mounts the row and waits for its first frame. */
async function mountToFrame(
  stamp: ToolCallArtifactStamp,
  taskView: boolean,
): Promise<ArtifactSource> {
  mountRow(stamp, taskView);
  await screen.findByTestId("sandbox-frame");
  return latestSource();
}

function readOf(
  source: ArtifactSource,
  sha256: string,
): Promise<ArtifactReadSpanResult> {
  return source.readSpan(sha256, 0, 8, new AbortController().signal);
}

const FIRST_PAGE_BYTES = Array.from(PAGE_BYTES.slice(0, 8));
/** Bytes that tell the capture's object from the head's where a case serves both. */
const CAPTURE_BYTES = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const HEAD_BYTES = Uint8Array.from({ length: 32 }, (_, i) => 101 + i);

/** The bytes a read delivered; a read that delivered none is an error. */
function deliveredBytes(result: ArtifactReadSpanResult): number[] {
  if (!("bytes" in result)) throw new Error(`read ${result.unavailable}`);
  return Array.from(result.bytes);
}

/** Whether a read ended with bytes, a read that was dropped or aborted having none. */
function deliversBytes(
  read: Promise<ArtifactReadSpanResult>,
): Promise<boolean> {
  return read.then(
    (result) => "bytes" in result,
    () => false,
  );
}

/** The transport recovers and the index confirms; the re-pin answer waits for `flush()`. */
function holdPinPending(): void {
  rig.lane.mode = "queued";
  act(() => {
    rig.lane.session.drop();
    rig.lane.session.connect();
  });
}

function flushPin(): void {
  act(() => {
    rig.lane.flush();
  });
}

/** Reads the stamped file through the chat host, which has lost it; the card shows Latest. */
async function loseCapture(
  source: ArtifactSource,
  sha256: string,
): Promise<void> {
  chat.refused.set(sha256, "missing");
  const result = await act(() => readOf(source, sha256));
  expect(result).toEqual({ unavailable: "missing" });
}

function resolveOutside(source: ArtifactSource) {
  return source.resolveOutsideReference(
    OUTSIDE_PATH,
    new AbortController().signal,
  );
}

function pickedPins(): Array<{ artifactId: string; grade: string }> {
  return rig.lane.session
    .sentOfKind("pin")
    .flatMap((frame) => frame.pins)
    .map((pin) => ({ artifactId: pin.artifactId, grade: pin.grade }));
}

function gradesOf(artifactId: string): string[] {
  return [
    ...new Set(
      pickedPins()
        .filter((pin) => pin.artifactId === artifactId)
        .map((pin) => pin.grade),
    ),
  ];
}

const V1 = savedVersion(1, STAMP_SHA, 100, 1_000);
const V2 = savedVersion(2, OTHER_SHA, 20, 1_500);

function historyWithHead(): EpicListHtmlArtifactVersionsResponse {
  const current = savedVersion(3, HEAD_SHA, bytesOf(HEAD_SHA).length, 2_000);
  return {
    versions: [current, V2, V1],
    nextCursor: null,
    currentVersionNumber: 3,
  };
}

/** `base` with its one file keyed `key`, which is also its entry. */
function versionKeyed(
  base: HtmlArtifactVersion,
  key: string,
): HtmlArtifactVersion {
  return {
    ...base,
    entryPath: key,
    manifest: {
      ...base.manifest,
      files: { [key]: base.manifest.files["index.html"] },
    },
  };
}

/** The stamp with its manifest naming `files` instead. */
function stampWith(
  files: ToolCallArtifactStamp["manifest"]["files"],
): ToolCallArtifactStamp {
  return { ...PAGE_STAMP, manifest: { ...PAGE_STAMP.manifest, files } };
}

const STAMPED_FILE = PAGE_STAMP.manifest.files["index.html"];

async function pickFromVersionMenu(row: RegExp): Promise<void> {
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: /HTML version history/ }),
  );
  await user.click(screen.getByRole("menuitemradio", { name: row }));
}

function versionButtonLabel(): string | null {
  return screen
    .getByRole("button", { name: /HTML version history/ })
    .getAttribute("aria-label");
}

/** A card in a task view takes comments only while raised. */
async function raiseCard(): Promise<HTMLElement> {
  await userEvent.setup().click(screen.getByRole("button", { name: "Expand" }));
  return screen.getByRole("dialog", { name: "Report" });
}

function commentsDisabled(raised: HTMLElement): boolean {
  return within(raised)
    .getByRole("button", { name: "Comments" })
    .hasAttribute("disabled");
}

async function openedTileNode(): Promise<object> {
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Open in panel" }));
  const intent = mocks.openTile.mock.calls.at(-1)?.[0];
  if (intent === undefined) throw new Error("No tile was opened.");
  return intent.node;
}

describe("<ArtifactRow /> on a task read through the index lane", () => {
  beforeEach(() => {
    mocks.frameMounts = 0;
    mocks.sandboxProps = [];
    mocks.history = null;
    mocks.openPageLink = null;
    mocks.toast.mockClear();
    mocks.openTile.mockClear();
    scopeInUse.current = SCOPE;
    chat.reads = [];
    chat.refused.clear();
    chat.gates.clear();
    resetSessionReads();
    payloads.set(OTHER_SHA, new Uint8Array(20).fill(66));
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

  describe("deletion with no tab open", () => {
    it("shows the capture, then the deleted notice once the lane removes the artifact", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const source = await mountToFrame(PAGE_STAMP, false);
      expect(shaOf(source, "index.html")).toBe(STAMP_SHA);

      act(() => {
        rig.lane.remove([markerOf("page")]);
      });

      expect(
        await screen.findByText("This artifact was deleted."),
      ).toBeTruthy();
      expect(screen.queryByTestId("sandbox-frame")).toBeNull();
    });

    it("still says it was deleted while a new lane has yet to answer", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      await mountToFrame(PAGE_STAMP, false);
      act(() => {
        rig.lane.remove([markerOf("page")]);
      });
      await screen.findByText("This artifact was deleted.");

      rig.lane.mode = "queued";
      await act(async () => {
        rig.lane.changeAuthorityEpoch("authority-2");
        rig.serveCurrentEpoch();
        await Promise.resolve();
      });

      expect(screen.getByText("This artifact was deleted.")).toBeTruthy();
      expect(screen.queryByText("Loading artifact")).toBeNull();
    });

    it("shows the unavailable notice for an id the lane forgot", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      await mountToFrame(PAGE_STAMP, false);

      act(() => {
        rig.lane.forget(["page"]);
      });

      expect(await screen.findByText("Artifact unavailable.")).toBeTruthy();
      expect(screen.queryByText("This artifact was deleted.")).toBeNull();
      expect(screen.queryByTestId("sandbox-frame")).toBeNull();
    });
  });

  describe("waiting for the pin's answer", () => {
    it("shows Loading artifact, then the capture, and does not remount after later answers", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const tree = mountChat(PAGE_STAMP, false, { row: false, card: false });
      await waitFor(() => {
        expect(
          getEpicSessionController().readArtifactIndexSession(EPIC_ID),
        ).not.toBeNull();
      });
      rig.lane.mode = "queued";
      tree.show({ row: true, card: false });
      expect(await screen.findByText("Loading artifact")).toBeTruthy();
      expect(screen.queryByTestId("sandbox-frame")).toBeNull();

      flushPin();
      await screen.findByTestId("sandbox-frame");
      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
      expect(screen.queryByText("Loading artifact")).toBeNull();
      act(() => {
        rig.lane.upsert([
          pageEntry(confirmedHead({ "index.html": HEAD_SHA }, 3_000), {}),
        ]);
      });
      flushPin();

      expect(mocks.frameMounts).toBe(1);
    });
  });

  describe("the capture by default", () => {
    it("mounts the stamp's manifest under the row's ancestors and reads it through the chat client", async () => {
      rig.lane.upsert([
        placed(PLANS_PARENT, null),
        pageEntry(HEAD, { parentId: "plans" }),
      ]);

      const source = await mountToFrame(PAGE_STAMP, false);

      expect(source.manifest.files).toEqual(PAGE_STAMP.manifest.files);
      expect([source.treePath, source.entryPath]).toEqual([
        "plans/report",
        "index.html",
      ]);
      expect(deliveredBytes(await readOf(source, STAMP_SHA))).toEqual(
        FIRST_PAGE_BYTES,
      );
      expect(chat.reads).toEqual([STAMP_SHA]);
      expect(sessionReads).toEqual([]);
    });

    it("looks nowhere outside the artifact", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const source = await mountToFrame(PAGE_STAMP, false);

      expect(await resolveOutside(source)).toBeNull();
      expect(rig.questions.requests("resolvePaths")).toEqual([]);
    });

    it("keeps the capture on show when the answer's head is another version", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);

      const source = await mountToFrame(PAGE_STAMP, false);

      expect(shaOf(source, "index.html")).toBe(STAMP_SHA);
      expect(screen.queryByText("Showing latest")).toBeNull();
    });
  });

  describe("an unavailable pin", () => {
    it("keeps the capture on show with no caption, and does not count a missing file later", async () => {
      rig.lane.upsert([pageEntry(null, {})]);

      const source = await mountToFrame(PAGE_STAMP, false);

      expect(shaOf(source, "index.html")).toBe(STAMP_SHA);
      expect(screen.queryByText("Showing latest")).toBeNull();
      expect(screen.queryByText("Artifact unavailable.")).toBeNull();
      act(() => {
        rig.lane.upsert([pageEntry(HEAD, {})]);
      });
      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
      expect(screen.queryByText("Showing latest")).toBeNull();
    });
  });

  describe("a missing capture", () => {
    it("shows Latest, read through the pin's reader, once the chat host has lost a stamped file", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const capture = await mountToFrame(PAGE_STAMP, false);

      await loseCapture(capture, STAMP_SHA);

      expect(await screen.findByText("Showing latest")).toBeTruthy();
      const latest = latestSource();
      expect(shaOf(latest, "index.html")).toBe(HEAD_SHA);
      expect(deliveredBytes(await readOf(latest, HEAD_SHA))).toEqual(
        FIRST_PAGE_BYTES,
      );
      expect(sessionReads.map((read) => read.sha256)).toEqual([HEAD_SHA]);
      expect(chat.reads).toEqual([STAMP_SHA]);
    });

    it("keeps the capture with no caption while the pin waits for its answer", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const capture = await mountToFrame(PAGE_STAMP, false);
      holdPinPending();

      await loseCapture(capture, STAMP_SHA);

      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
      expect(screen.queryByText("Showing latest")).toBeNull();
    });

    it("keeps the capture with no caption while the pin has no content", async () => {
      rig.lane.upsert([pageEntry(null, {})]);
      const capture = await mountToFrame(PAGE_STAMP, false);

      await loseCapture(capture, STAMP_SHA);

      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
      expect(screen.queryByText("Showing latest")).toBeNull();
    });

    it("shows the capture again when the next computer comes, whatever the last one said meanwhile", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const tree = mountChat(PAGE_STAMP, false, { row: true, card: false });
      await screen.findByTestId("sandbox-frame");
      const next = { ...SCOPE, hostId: "host-2" };
      scopeInUse.current = { ...next, client: null };
      tree.show({ row: true, card: false });
      await loseCapture(latestSource(), STAMP_SHA);
      expect(await screen.findByText("Showing latest")).toBeTruthy();

      scopeInUse.current = {
        ...next,
        client: makeArtifactReadClient(() => new Promise(() => undefined)),
      };
      tree.show({ row: true, card: false });

      await waitFor(() => {
        expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
      });
      expect(screen.queryByText("Showing latest")).toBeNull();
    });

    it("ignores a missing file the stamp does not name", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const capture = await mountToFrame(PAGE_STAMP, false);

      await loseCapture(capture, SIBLING_SHA);

      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
      expect(screen.queryByText("Showing latest")).toBeNull();
    });
  });

  describe("picks in a task view", () => {
    beforeEach(() => {
      mocks.history = historyWithHead();
    });

    it("shows Latest through the pin's reader, with outside lookup live", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      await mountToFrame(PAGE_STAMP, true);

      await pickFromVersionMenu(/Latest/);

      const latest = latestSource();
      expect(shaOf(latest, "index.html")).toBe(HEAD_SHA);
      expect(deliveredBytes(await readOf(latest, HEAD_SHA))).toEqual(
        FIRST_PAGE_BYTES,
      );
      expect(chat.reads).toEqual([]);
      const controller = new AbortController();
      void Promise.resolve(
        latest.resolveOutsideReference(OUTSIDE_PATH, controller.signal),
      ).catch(() => undefined);
      await waitFor(() => {
        expect(rig.questions.requests("resolvePaths")).toEqual([
          { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
        ]);
      });
      controller.abort();
    });

    it("shows an older version with its own files through the chat client, looking nowhere outside", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      await mountToFrame(PAGE_STAMP, true);

      await pickFromVersionMenu(/Version 2/);

      const older = latestSource();
      expect(older.manifest.files).toEqual(V2.manifest.files);
      expect([older.treePath, older.entryPath]).toEqual([
        "report",
        "index.html",
      ]);
      expect(deliveredBytes(await readOf(older, OTHER_SHA))).toEqual(
        Array.from(bytesOf(OTHER_SHA).slice(0, 8)),
      );
      expect(chat.reads).toEqual([OTHER_SHA]);
      expect(sessionReads).toEqual([]);
      expect(await resolveOutside(older)).toBeNull();
      expect(rig.questions.requests("resolvePaths")).toEqual([]);
    });

    it("shows Latest, through the pin's reader, for a chosen version the head becomes", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      await mountToFrame(PAGE_STAMP, true);
      await pickFromVersionMenu(/Version 2/);
      const older = latestSource();

      act(() => {
        rig.lane.upsert([
          pageEntry(confirmedHead({ "index.html": OTHER_SHA }, 1_500), {}),
        ]);
      });

      await waitFor(() => {
        expect(latestSource().readSpan).not.toBe(older.readSpan);
      });
      const current = latestSource();
      expect(deliveredBytes(await readOf(current, OTHER_SHA))).toEqual(
        Array.from(bytesOf(OTHER_SHA).slice(0, 8)),
      );
      expect(sessionReads.map((read) => read.sha256)).toEqual([OTHER_SHA]);
      expect(chat.reads).toEqual([]);
    });
  });

  describe("reconnect", () => {
    it("keeps the capture's source, with no remount and no new read, through a drop and reconnect", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const first = await mountToFrame(PAGE_STAMP, false);
      expect(deliveredBytes(await readOf(first, STAMP_SHA))).toEqual(
        FIRST_PAGE_BYTES,
      );

      holdPinPending();
      expect(latestSource()).toBe(first);
      flushPin();

      expect(latestSource()).toBe(first);
      expect(mocks.frameMounts).toBe(1);
      expect(chat.reads).toEqual([STAMP_SHA]);
    });

    it("keeps Latest's source through the gap, looks outside only once the pin answers again", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const capture = await mountToFrame(PAGE_STAMP, false);
      await loseCapture(capture, STAMP_SHA);
      await screen.findByText("Showing latest");
      const latest = latestSource();
      const mounts = mocks.frameMounts;

      holdPinPending();

      expect(latestSource()).toBe(latest);
      expect(await resolveOutside(latest)).toBe("unavailable");
      expect(rig.questions.requests("resolvePaths")).toEqual([]);
      flushPin();
      expect(latestSource()).toBe(latest);
      expect(mocks.frameMounts).toBe(mounts);
      const controller = new AbortController();
      void Promise.resolve(
        latest.resolveOutsideReference(OUTSIDE_PATH, controller.signal),
      ).catch(() => undefined);
      await waitFor(() => {
        expect(rig.questions.requests("resolvePaths")).toEqual([
          { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
        ]);
      });
      controller.abort();
    });
  });

  describe("a session that comes back before its pin has answered", () => {
    it("keeps a card on Latest on the same frame", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const capture = await mountToFrame(PAGE_STAMP, false);
      await loseCapture(capture, STAMP_SHA);
      await screen.findByText("Showing latest");
      const frame = screen.getByTestId("sandbox-frame");
      act(() => detachIndex(true));

      holdPinPending();
      act(() => detachIndex(false));

      expect(screen.getByTestId("sandbox-frame")).toBe(frame);
      expect(screen.getByText("Showing latest")).toBeTruthy();
      expect(shaOf(latestSource(), "index.html")).toBe(HEAD_SHA);
    });
  });

  describe("late data after a source switch", () => {
    it("drops a read held on the old reader when the authority changes, and reads through the new one", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const capture = await mountToFrame(PAGE_STAMP, false);
      await loseCapture(capture, STAMP_SHA);
      await screen.findByText("Showing latest");
      const latest = latestSource();
      const held = holdReadsOf(HEAD_SHA);
      const delivered = deliversBytes(readOf(latest, HEAD_SHA));
      await held.received;

      // The reopened records lane is served a microtask later.
      await act(async () => {
        rig.lane.changeAuthorityEpoch("authority-2");
        rig.serveCurrentEpoch();
        await Promise.resolve();
      });
      held.open();

      expect(await delivered).toBe(false);
      await waitFor(() => {
        expect(latestSource().readSpan).not.toBe(latest.readSpan);
      });
      expect(shaOf(latestSource(), "index.html")).toBe(HEAD_SHA);
      expect(deliveredBytes(await readOf(latestSource(), HEAD_SHA))).toEqual(
        FIRST_PAGE_BYTES,
      );
      expect(sessionReads.map((read) => read.sha256)).toEqual([
        HEAD_SHA,
        HEAD_SHA,
      ]);
    });

    it("does not serve a live read released after a pick back to the capture to the capture's frame, which reads through the chat's host", async () => {
      payloads.set(STAMP_SHA, CAPTURE_BYTES);
      payloads.set(HEAD_SHA, HEAD_BYTES);
      mocks.history = historyWithHead();
      rig.lane.upsert([pageEntry(HEAD, {})]);
      await mountToFrame(PAGE_STAMP, true);
      await pickFromVersionMenu(/Latest/);
      const latest = latestSource();
      const held = holdReadsOf(HEAD_SHA);
      const delivered = deliversBytes(readOf(latest, HEAD_SHA));
      await held.received;

      await pickFromVersionMenu(/Version 1/);
      const capture = latestSource();
      held.open();
      await delivered;

      expect(latestSource()).toBe(capture);
      expect(shaOf(capture, "index.html")).toBe(STAMP_SHA);
      expect(deliveredBytes(await readOf(capture, STAMP_SHA))).toEqual(
        Array.from(CAPTURE_BYTES.slice(0, 8)),
      );
      expect(chat.reads).toEqual([STAMP_SHA]);
      expect(sessionReads.map((read) => read.sha256)).toEqual([HEAD_SHA]);
    });

    it("does not serve a capture read released after the switch to Latest to Latest's frame, which reads through the pin's reader", async () => {
      payloads.set(STAMP_SHA, CAPTURE_BYTES);
      payloads.set(HEAD_SHA, HEAD_BYTES);
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const capture = await mountToFrame(TWO_FILE_STAMP, false);
      const held = holdChatReads(STAMP_SHA);
      const delivered = deliversBytes(readOf(capture, STAMP_SHA));
      await held.received;

      await loseCapture(capture, SIBLING_SHA);
      expect(await screen.findByText("Showing latest")).toBeTruthy();
      const latest = latestSource();
      const chatReadsBefore = chat.reads.length;
      held.open();
      await delivered;

      expect(latestSource()).toBe(latest);
      expect(shaOf(latest, "index.html")).toBe(HEAD_SHA);
      expect(deliveredBytes(await readOf(latest, HEAD_SHA))).toEqual(
        Array.from(HEAD_BYTES.slice(0, 8)),
      );
      expect(sessionReads.map((read) => read.sha256)).toEqual([HEAD_SHA]);
      expect(chat.reads).toHaveLength(chatReadsBefore);
    });
  });

  describe("a nested file-layout artifact", () => {
    it("mounts a capture keyed under the outer folder at that folder, with its keyed entry", async () => {
      rig.lane.upsert([placed(PLANS_PARENT, null), placed(GUIDE_FILE, HEAD)]);
      const stamp: ToolCallArtifactStamp = {
        ...PAGE_STAMP,
        manifest: {
          ...PAGE_STAMP.manifest,
          files: { "docs/guide.html": PAGE_STAMP.manifest.files["index.html"] },
        },
      };

      const source = await mountToFrame(stamp, false);

      expect([source.treePath, source.entryPath]).toEqual([
        "plans",
        "docs/guide.html",
      ]);
    });

    it("mounts a head keyed by the file name at the folder chain ending in its plain folder", async () => {
      rig.lane.upsert([
        placed(PLANS_PARENT, null),
        placed(GUIDE_FILE, confirmedHead({ "guide.html": HEAD_SHA }, 2_000)),
      ]);
      const stamp: ToolCallArtifactStamp = {
        ...PAGE_STAMP,
        manifest: {
          ...PAGE_STAMP.manifest,
          files: { "docs/guide.html": PAGE_STAMP.manifest.files["index.html"] },
        },
      };
      const capture = await mountToFrame(stamp, false);

      await loseCapture(capture, STAMP_SHA);

      expect(await screen.findByText("Showing latest")).toBeTruthy();
      const latest = latestSource();
      expect([latest.treePath, latest.entryPath]).toEqual([
        "plans/docs",
        "guide.html",
      ]);
      expect(shaOf(latest, "guide.html")).toBe(HEAD_SHA);
    });
  });

  describe("a move during a gap", () => {
    it("keeps the capture mounted at its old place, and mounts it at the new place on the next answer", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const first = await mountToFrame(PAGE_STAMP, false);
      expect(first.treePath).toBe("report");
      holdPinPending();

      act(() => {
        rig.lane.upsert([pageEntry(HEAD, { folderName: "moved" })]);
      });
      expect(latestSource().treePath).toBe("report");
      flushPin();

      await waitFor(() => {
        expect(latestSource().treePath).toBe("moved");
      });
      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
    });
  });

  describe("a move answered without content", () => {
    it("mounts the capture at the row's new place, though the content it keeps was placed by the earlier row", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const first = await mountToFrame(PAGE_STAMP, false);
      expect(first.treePath).toBe("report");

      act(() => {
        rig.lane.upsert([pageEntry(null, { folderName: "moved" })]);
      });

      await waitFor(() => {
        expect(latestSource().treePath).toBe("moved");
      });
      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
    });
  });

  describe("another kind under the id", () => {
    it("shows the unavailable notice for a row answered as a canvas", async () => {
      rig.lane.upsert([pageEntry(HEAD, { kind: "canvas" })]);

      mountRow(PAGE_STAMP, false);

      expect(await screen.findByText("Artifact unavailable.")).toBeTruthy();
      expect(screen.queryByTestId("sandbox-frame")).toBeNull();
    });
  });

  describe("a renamed capture", () => {
    const RENAMED: Partial<PlacedFields> = {
      ...GUIDE_FILE,
      relativePath: "docs/guide-2.html",
    };
    const RENAMED_HEAD = confirmedHead({ "guide-2.html": HEAD_SHA }, 2_000);

    function renamedHistory(): EpicListHtmlArtifactVersionsResponse {
      return {
        versions: [
          versionKeyed(
            savedVersion(2, HEAD_SHA, bytesOf(HEAD_SHA).length, 2_000),
            "guide-2.html",
          ),
          versionKeyed(
            savedVersion(1, STAMP_SHA, 100, 1_000),
            "docs/guide.html",
          ),
        ],
        nextCursor: null,
        currentVersionNumber: 2,
      };
    }

    beforeEach(() => {
      mocks.history = renamedHistory();
      rig.lane.upsert([
        placed(PLANS_PARENT, null),
        placed({ ...GUIDE_FILE, ...RENAMED }, RENAMED_HEAD),
      ]);
    });

    it("mounts at the outer folder its key names, reads through the chat client, and keeps the picker", async () => {
      const source = await mountToFrame(
        stampWith({ "docs/guide.html": STAMPED_FILE }),
        true,
      );

      expect([source.treePath, source.entryPath]).toEqual([
        "plans",
        "docs/guide.html",
      ]);
      expect(deliveredBytes(await readOf(source, STAMP_SHA))).toEqual(
        FIRST_PAGE_BYTES,
      );
      expect(chat.reads).toEqual([STAMP_SHA]);
      expect(sessionReads).toEqual([]);
      expect(
        screen.getByRole("button", { name: /HTML version history/ }),
      ).toBeTruthy();
    });

    it("mounts the same way when the reader picks the original version", async () => {
      await mountToFrame(stampWith({ "docs/guide.html": STAMPED_FILE }), true);
      await pickFromVersionMenu(/Latest/);
      expect(shaOf(latestSource(), "guide-2.html")).toBe(HEAD_SHA);

      await pickFromVersionMenu(/Version 1/);

      const original = latestSource();
      expect([original.treePath, original.entryPath]).toEqual([
        "plans",
        "docs/guide.html",
      ]);
      expect(shaOf(original, "docs/guide.html")).toBe(STAMP_SHA);
    });
  });

  describe("a capture that cannot mount", () => {
    beforeEach(() => {
      mocks.history = historyWithHead();
    });

    it("shows Latest as the stand-in, with the picker, for a folder-layout stamp with no index.html", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);

      const source = await mountToFrame(
        stampWith({ "other.html": STAMPED_FILE }),
        true,
      );

      expect(shaOf(source, "index.html")).toBe(HEAD_SHA);
      expect(screen.getByText("Showing latest")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: /HTML version history/ }),
      ).toBeTruthy();
    });

    it("shows Latest as the stand-in for a file-layout stamp of two keys, neither of which is the file", async () => {
      rig.lane.upsert([
        placed(PLANS_PARENT, null),
        placed(GUIDE_FILE, confirmedHead({ "guide.html": HEAD_SHA }, 2_000)),
      ]);

      const source = await mountToFrame(
        stampWith({ "a.html": STAMPED_FILE, "b.html": STAMPED_FILE }),
        true,
      );

      expect([source.treePath, source.entryPath]).toEqual([
        "plans/docs",
        "guide.html",
      ]);
      expect(screen.getByText("Showing latest")).toBeTruthy();
    });

    it("keeps loading until the live head lists an entry page", async () => {
      rig.lane.upsert([
        pageEntry(confirmedHead({ "style.js": HEAD_SHA }, 1_000), {}),
      ]);
      mountRow(stampWith({ "other.html": STAMPED_FILE }), true);
      expect(await screen.findByText("Loading artifact")).toBeTruthy();
      expect(screen.queryByText("Artifact unavailable.")).toBeNull();
      act(() => {
        rig.lane.upsert([pageEntry(HEAD, {})]);
      });
      expect(await screen.findByText("Showing latest")).toBeTruthy();
    });

    it("shows the unavailable notice when no head has answered", async () => {
      rig.lane.upsert([pageEntry(null, {})]);

      mountRow(stampWith({ "other.html": STAMPED_FILE }), true);

      expect(await screen.findByText("Artifact unavailable.")).toBeTruthy();
      expect(screen.queryByTestId("sandbox-frame")).toBeNull();
    });
  });

  describe("an answer without content that keeps what the pin held", () => {
    it("keeps Latest, on the paired row's place and reader, with outside lookup paused, until the next answer with content", async () => {
      mocks.history = historyWithHead();
      rig.lane.upsert([pageEntry(HEAD, {})]);
      await mountToFrame(PAGE_STAMP, true);
      await pickFromVersionMenu(/Latest/);
      const latest = latestSource();
      expect(shaOf(latest, "index.html")).toBe(HEAD_SHA);

      act(() => {
        rig.lane.upsert([pageEntry(null, { folderName: "moved" })]);
      });

      expect(latestSource()).toBe(latest);
      expect(latest.treePath).toBe("report");
      expect(await resolveOutside(latest)).toBe("unavailable");
      expect(rig.questions.requests("resolvePaths")).toEqual([]);
      expect(chat.reads).toEqual([]);
      act(() => {
        rig.lane.upsert([pageEntry(HEAD, { folderName: "moved" })]);
      });
      await waitFor(() => {
        expect(latestSource().treePath).toBe("moved");
      });
      const controller = new AbortController();
      void Promise.resolve(
        latestSource().resolveOutsideReference(OUTSIDE_PATH, controller.signal),
      ).catch(() => undefined);
      await waitFor(() => {
        expect(rig.questions.requests("resolvePaths")).toEqual([
          { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
        ]);
      });
      controller.abort();
    });

    it("keeps Latest standing in for a missing capture, and reads the stamp no more", async () => {
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const capture = await mountToFrame(PAGE_STAMP, false);
      await loseCapture(capture, STAMP_SHA);
      await screen.findByText("Showing latest");
      const latest = latestSource();

      act(() => {
        rig.lane.upsert([pageEntry(null, { folderName: "moved" })]);
      });

      expect(latestSource()).toBe(latest);
      expect(screen.getByText("Showing latest")).toBeTruthy();
      expect(chat.reads).toEqual([STAMP_SHA]);
    });
  });

  describe("late data through a real mount across a version switch", () => {
    it("serves the capture's own bytes from the chat client to the new mount, and never the old mount's held response", async () => {
      const capturePage = new TextEncoder().encode(
        "<html><body>capture-marker</body></html>".padEnd(100, " "),
      );
      payloads.set(STAMP_SHA, capturePage);
      mocks.history = historyWithHead();
      rig.lane.upsert([pageEntry(HEAD, {})]);
      await mountToFrame(PAGE_STAMP, true);
      await pickFromVersionMenu(/Latest/);
      const oldSource = latestSource();
      const serverOf = (source: ArtifactSource) =>
        new ArtifactServer({
          treePath: source.treePath,
          manifest: source.manifest,
          readSpan: source.readSpan,
          document: DOCUMENT_OPTIONS,
          resolveOutsideReference: source.resolveOutsideReference,
        });
      const entryOf = (source: ArtifactSource) => ({
        path: `${source.treePath}/${source.entryPath}`,
        offset: 0,
        length: 1024 * 1024,
        signal: new AbortController().signal,
      });
      const oldServer = serverOf(oldSource);
      const held = holdReadsOf(HEAD_SHA);
      const oldServe = oldServer.serve(entryOf(oldSource));
      await held.received;

      await pickFromVersionMenu(/Version 1/);
      const captureSource = latestSource();
      expect(captureSource).not.toBe(oldSource);
      const newServer = serverOf(captureSource);
      oldServer.dispose();
      held.open();
      const [oldOutcome] = await Promise.allSettled([oldServe]);

      expect(
        oldOutcome.status === "fulfilled" && oldOutcome.value.kind === "bytes",
      ).toBe(false);
      const served = await newServer.serve(entryOf(captureSource));
      const text =
        served.kind === "bytes" ? new TextDecoder().decode(served.bytes) : "";
      expect(text).toContain("capture-marker");
      expect(text).not.toContain(PAGE_MARKER);
      expect(chat.reads.every((sha) => sha === STAMP_SHA)).toBe(true);
      expect(chat.reads.length).toBeGreaterThan(0);
      expect(sessionReads.map((read) => read.sha256)).toEqual([HEAD_SHA]);
    });
  });

  describe("a page whose folders no longer meet the artifact's", () => {
    const MOVED_LINK = {
      pagePath: "plans/docs/guide.html",
      pageUrl: "traycer-artifact://artifact-page--m1/plans/docs/guide.html",
    };

    async function mountMovedGuide(): Promise<ArtifactSource> {
      mocks.history = historyWithHead();
      rig.lane.upsert([
        placed(PLANS_PARENT, null),
        placed(
          MOVED_GUIDE_FILE,
          confirmedHead({ "guide.html": HEAD_SHA }, 2_000),
        ),
      ]);
      return mountToFrame(stampWith({ "docs/guide.html": STAMPED_FILE }), true);
    }

    function openLink(href: string): void {
      if (mocks.openPageLink === null) throw new Error("no link opener");
      mocks.openPageLink({ href, ...MOVED_LINK }, new AbortController().signal);
    }

    it("serves the captured bytes but refuses its relative links, which would name the wrong place", async () => {
      const source = await mountMovedGuide();

      expect([source.treePath, source.entryPath]).toEqual([
        "plans",
        "docs/guide.html",
      ]);
      expect(deliveredBytes(await readOf(source, STAMP_SHA))).toEqual(
        FIRST_PAGE_BYTES,
      );
      openLink("notes.md");
      expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
      expect(rig.questions.requests("resolvePaths")).toEqual([]);
    });

    it("opens a rooted link from that page, which names the same place from any folder", async () => {
      await mountMovedGuide();
      rig.questions.answer("resolvePaths", (request) => ({
        kind: "answer",
        paths: request.paths.map((path) => ({
          path,
          resolved: {
            result: "artifact",
            artifactId: "top-html",
            artifactKind: "html",
            title: "Top",
            naming: "confirmed",
            object: { coverage: "unavailable" },
          },
        })),
      }));

      openLink("/research/top/");

      await waitFor(() => {
        expect(mocks.openTile).toHaveBeenCalledTimes(1);
      });
      expect(mocks.openTile.mock.calls[0][0].node).toMatchObject({
        id: "top-html",
      });
      expect(rig.questions.requests("resolvePaths")).toEqual([
        { epicId: EPIC_ID, paths: ["research/top"] },
      ]);
      expect(mocks.toast).not.toHaveBeenCalled();
    });
  });

  describe("a local head with no capture time", () => {
    beforeEach(() => {
      mocks.history = historyWithHead();
      rig.lane.upsert([pageEntry(null, {})]);
      rig.lane.setLocalContent("page", localHead({ "index.html": HEAD_SHA }));
    });

    it("shows the head's page when the reader picks Latest, mounted at the row's folder and read through the pin's reader, with live outside lookup", async () => {
      await mountToFrame(PAGE_STAMP, true);

      await pickFromVersionMenu(/Latest/);

      const latest = latestSource();
      expect(shaOf(latest, "index.html")).toBe(HEAD_SHA);
      expect([latest.treePath, latest.entryPath]).toEqual([
        "report",
        "index.html",
      ]);
      expect(deliveredBytes(await readOf(latest, HEAD_SHA))).toEqual(
        FIRST_PAGE_BYTES,
      );
      expect(sessionReads.map((read) => read.sha256)).toEqual([HEAD_SHA]);
      expect(chat.reads).toEqual([]);
      const controller = new AbortController();
      void Promise.resolve(
        latest.resolveOutsideReference(OUTSIDE_PATH, controller.signal),
      ).catch(() => undefined);
      await waitFor(() => {
        expect(rig.questions.requests("resolvePaths")).toEqual([
          { epicId: EPIC_ID, paths: [OUTSIDE_PATH] },
        ]);
      });
      controller.abort();
    });

    it("stands in for a capture whose file is gone, with Showing latest and the picker", async () => {
      const capture = await mountToFrame(PAGE_STAMP, true);

      await loseCapture(capture, STAMP_SHA);

      expect(await screen.findByText("Showing latest")).toBeTruthy();
      expect(shaOf(latestSource(), "index.html")).toBe(HEAD_SHA);
      expect(
        screen.getByRole("button", { name: /HTML version history/ }),
      ).toBeTruthy();
    });
  });

  describe("a chosen version that cannot mount", () => {
    it("says so beside the picker, and Latest comes back from the picker", async () => {
      const unmountable = `${"b".repeat(1_100)}.html`;
      const current = savedVersion(
        3,
        HEAD_SHA,
        bytesOf(HEAD_SHA).length,
        2_000,
      );
      mocks.history = {
        versions: [
          current,
          versionKeyed(savedVersion(1, STAMP_SHA, 100, 1_000), unmountable),
        ],
        nextCursor: null,
        currentVersionNumber: 3,
      };
      rig.lane.upsert([pageEntry(HEAD, {})]);
      await mountToFrame(PAGE_STAMP, true);

      await pickFromVersionMenu(/Version 1/);

      expect(
        await screen.findByText("This version can't be shown here."),
      ).toBeTruthy();
      expect(screen.queryByTestId("sandbox-frame")).toBeNull();
      await pickFromVersionMenu(/Latest/);
      expect(shaOf(latestSource(), "index.html")).toBe(HEAD_SHA);
      expect(
        screen.queryByText("This version can't be shown here."),
      ).toBeNull();
    });
  });

  describe("a Latest decided while the card says Loading", () => {
    it("is not kept as shown once the pin answers without content and the chat client arrives", async () => {
      mocks.history = historyWithHead();
      scopeInUse.current = { ...SCOPE, client: null };
      rig.lane.upsert([pageEntry(HEAD, {})]);
      const tree = mountChat(stampWith({ "other.html": STAMPED_FILE }), true, {
        row: true,
        card: false,
      });
      expect(await screen.findByText("Loading artifact")).toBeTruthy();
      act(() => {
        rig.lane.upsert([pageEntry(null, {})]);
      });

      scopeInUse.current = SCOPE;
      tree.show({ row: true, card: false });

      expect(await screen.findByText("Artifact unavailable.")).toBeTruthy();
      expect(screen.queryByTestId("sandbox-frame")).toBeNull();
      act(() => {
        rig.lane.upsert([pageEntry(HEAD, {})]);
      });
      expect(await screen.findByText("Showing latest")).toBeTruthy();
    });
  });

  describe("a capture against the version the artifact serves now", () => {
    /** The history of a page saved once, under the stamp's own instant. */
    const ONLY_V1: EpicListHtmlArtifactVersionsResponse = {
      versions: [V1],
      nextCursor: null,
      currentVersionNumber: 1,
    };

    beforeEach(() => {
      // A head's object is as long as its payload; the stamp says 100 bytes.
      payloads.set(STAMP_SHA, new Uint8Array(100).fill(65));
    });

    it.each([
      {
        head: "timed differently",
        serve: () => {
          rig.lane.upsert([
            pageEntry(confirmedHead({ "index.html": STAMP_SHA }, 2_000), {}),
          ]);
        },
      },
      {
        head: "local with no capture time",
        serve: () => {
          rig.lane.upsert([pageEntry(null, {})]);
          rig.lane.setLocalContent(
            "page",
            localHead({ "index.html": STAMP_SHA }),
          );
        },
      },
    ])(
      "is Latest when the head has its files and entry, $head",
      async ({ serve }) => {
        mocks.history = ONLY_V1;
        serve();
        await mountToFrame(PAGE_STAMP, true);

        await waitFor(() => {
          expect(versionButtonLabel()).toBe("HTML version history: Latest");
        });
        const user = userEvent.setup();
        await user.click(
          screen.getByRole("button", { name: /HTML version history/ }),
        );
        const rows = screen.getAllByRole("menuitemradio");
        expect(rows).toHaveLength(1);
        expect(rows[0].getAttribute("aria-checked")).toBe("true");
        expect(rows[0].textContent).toContain("Version 1 · Latest");
        await user.keyboard("{Escape}");

        expect(await openedTileNode()).not.toHaveProperty("htmlVersion");
        const raised = await raiseCard();
        expect(commentsDisabled(raised)).toBe(false);
      },
    );

    it("is historical, taking no comments, when the head has other files", async () => {
      mocks.history = historyWithHead();
      rig.lane.upsert([pageEntry(HEAD, {})]);
      await mountToFrame(PAGE_STAMP, true);

      expect(versionButtonLabel()).toBe("HTML version history: v1 of 3");
      const raised = await raiseCard();
      expect(commentsDisabled(raised)).toBe(true);
    });

    it("keeps a picked older version historical though a later save brought its files back", async () => {
      mocks.history = {
        versions: [
          { ...savedVersion(3, STAMP_SHA, 100, 2_000), id: "3".repeat(64) },
          V2,
          V1,
        ],
        nextCursor: null,
        currentVersionNumber: 3,
      };
      rig.lane.upsert([
        pageEntry(confirmedHead({ "index.html": STAMP_SHA }, 2_000), {}),
      ]);
      await mountToFrame(PAGE_STAMP, true);
      await waitFor(() => {
        expect(versionButtonLabel()).toBe("HTML version history: Latest");
      });

      await pickFromVersionMenu(/Version 1/);

      expect(versionButtonLabel()).toBe("HTML version history: v1 of 3");
      expect(await openedTileNode()).toMatchObject({
        htmlVersion: { manifest: { capturedAt: 1_000 } },
      });
      const raised = await raiseCard();
      expect(commentsDisabled(raised)).toBe(true);
    });

    it("shows the current page for a version picked before the pin answered, once the head has its files", async () => {
      mocks.history = ONLY_V1;
      rig.lane.upsert([pageEntry(null, {})]);
      await mountToFrame(PAGE_STAMP, true);
      await pickFromVersionMenu(/Version 1/);
      const picked = latestSource();

      act(() => {
        rig.lane.upsert([
          pageEntry(confirmedHead({ "index.html": STAMP_SHA }, 2_000), {}),
        ]);
      });

      await waitFor(() => {
        expect(versionButtonLabel()).toBe("HTML version history: Latest");
      });
      const current = latestSource();
      expect(current.readSpan).not.toBe(picked.readSpan);
      await readOf(current, STAMP_SHA);
      expect(sessionReads.map((read) => read.sha256)).toEqual([STAMP_SHA]);
      expect(chat.reads).toEqual([]);
      expect(await openedTileNode()).not.toHaveProperty("htmlVersion");
      expect(commentsDisabled(await raiseCard())).toBe(false);
    });

    it("still offers the history while the pin has no content to compare", async () => {
      mocks.history = historyWithHead();
      rig.lane.upsert([pageEntry(null, {})]);
      await mountToFrame(PAGE_STAMP, true);

      await pickFromVersionMenu(/Version 2/);

      expect(shaOf(latestSource(), "index.html")).toBe(OTHER_SHA);
      expect(versionButtonLabel()).toBe("HTML version history: v2");
    });

    it("claims no version and takes no comments until the pin answers, then is Latest", async () => {
      mocks.history = ONLY_V1;
      rig.lane.upsert([pageEntry(null, {})]);
      await mountToFrame(PAGE_STAMP, true);
      const undecided = screen.getByRole("button", {
        name: "HTML version history: Saved version",
      });
      expect(undecided.getAttribute("data-variant")).toBe("ghost");
      const raised = await raiseCard();
      expect(commentsDisabled(raised)).toBe(true);

      act(() => {
        rig.lane.upsert([
          pageEntry(confirmedHead({ "index.html": STAMP_SHA }, 2_000), {}),
        ]);
      });

      await waitFor(() => {
        expect(commentsDisabled(raised)).toBe(false);
      });
      expect(versionButtonLabel()).toBe("HTML version history: Latest");
    });
  });

  describe("a comment on the current version", () => {
    const PAGE = "<html><body><p>Ferry times</p></body></html>";
    const MARKED = PAGE.replace(
      "<p>",
      '<p data-tid="0f6c1b2e-8a44-4d19-9c3e-5b7a0d21f8ac">',
    );
    const MARKED_SHA = "f".repeat(64);
    const CAPTURED = savedVersion(1, STAMP_SHA, PAGE.length, 1_000);
    const COMMENTED_STAMP = stampWith(CAPTURED.manifest.files);

    function serve(sha256: string): void {
      rig.lane.upsert([
        pageEntry(confirmedHead({ "index.html": sha256 }, 2_000), {}),
      ]);
    }

    /** The page as `text` replaces it, once the history lists that save too. */
    function saveLive(text: string): void {
      payloads.set(MARKED_SHA, new TextEncoder().encode(text));
      mocks.history = {
        versions: [savedVersion(2, MARKED_SHA, text.length, 2_000), CAPTURED],
        nextCursor: null,
        currentVersionNumber: 2,
      };
      act(() => serve(MARKED_SHA));
    }

    beforeEach(() => {
      payloads.set(STAMP_SHA, new TextEncoder().encode(PAGE));
      mocks.history = {
        versions: [CAPTURED],
        nextCursor: null,
        currentVersionNumber: 1,
      };
    });

    async function mountLatest(): Promise<HTMLElement> {
      serve(STAMP_SHA);
      await mountToFrame(COMMENTED_STAMP, true);
      await waitFor(() => {
        expect(versionButtonLabel()).toBe("HTML version history: Latest");
      });
      return raiseCard();
    }

    it("keeps the card Latest while its page is compared and after, and shows the page with the marker", async () => {
      const raised = await mountLatest();
      const mounts = mocks.frameMounts;
      const live = holdChatReads(MARKED_SHA);

      saveLive(MARKED);
      await live.received;

      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      expect(commentsDisabled(raised)).toBe(false);
      live.open();
      await waitFor(() => {
        expect(shaOf(latestSource(), "index.html")).toBe(MARKED_SHA);
      });
      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      expect(commentsDisabled(raised)).toBe(false);
      expect(mocks.frameMounts).toBe(mounts);
      expect(await openedTileNode()).not.toHaveProperty("htmlVersion");
    });

    it("opens a card on Latest when comments marked its page before it was shown", async () => {
      serve(STAMP_SHA);
      saveLive(MARKED);
      await mountToFrame(COMMENTED_STAMP, true);

      await waitFor(() => {
        expect(versionButtonLabel()).toBe("HTML version history: Latest");
      });
      expect(shaOf(latestSource(), "index.html")).toBe(MARKED_SHA);
      expect(commentsDisabled(await raiseCard())).toBe(false);
    });

    it("decides nothing while the live page cannot be read, and asks again", async () => {
      const raised = await mountLatest();
      chat.refused.set(MARKED_SHA, "missing");
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      });
      try {
        saveLive(MARKED);
        await act(() => vi.advanceTimersByTimeAsync(4_000));

        expect(chat.reads).toContain(MARKED_SHA);
        expect(versionButtonLabel()).toBe("HTML version history: Latest");
        expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
        expect(commentsDisabled(raised)).toBe(false);
        chat.refused.clear();
        await act(() => vi.advanceTimersByTimeAsync(10_000));
      } finally {
        vi.useRealTimers();
      }

      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      expect(shaOf(latestSource(), "index.html")).toBe(MARKED_SHA);
    });

    it.each([
      {
        change: "its words changed too",
        page: MARKED.replace("Ferry", "Train"),
      },
      {
        change: "the words added read like a marker",
        page: PAGE.replace(
          "Ferry",
          'Ferry data-tid="0f6c1b2e-8a44-4d19-9c3e-5b7a0d21f8ac"',
        ),
      },
    ])("makes the card old when $change", async ({ page }) => {
      const raised = await mountLatest();
      const live = holdChatReads(MARKED_SHA);

      saveLive(page);
      await live.received;

      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
      live.open();
      await waitFor(() => {
        expect(versionButtonLabel()).toBe("HTML version history: v1 of 2");
      });
      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
      expect(commentsDisabled(raised)).toBe(true);
    });

    it("keeps an older version picked from the menu historical, though only markers were added since", async () => {
      const raised = await mountLatest();
      saveLive(MARKED);
      await waitFor(() => {
        expect(shaOf(latestSource(), "index.html")).toBe(MARKED_SHA);
      });

      await pickFromVersionMenu(/Version 1/);

      expect(versionButtonLabel()).toBe("HTML version history: v1 of 2");
      expect(shaOf(latestSource(), "index.html")).toBe(STAMP_SHA);
      expect(commentsDisabled(raised)).toBe(true);
    });

    it("stays Latest on a card nobody touched while the pin waits for its next answer", async () => {
      const raised = await mountLatest();
      const source = latestSource();

      holdPinPending();

      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      expect(commentsDisabled(raised)).toBe(false);
      flushPin();
      expect(versionButtonLabel()).toBe("HTML version history: Latest");
      expect(latestSource()).toBe(source);
    });
  });

  describe("Latest across a new lane", () => {
    /** Every capture-sha source drawn from the `from`th render on. */
    function capturesDrawnSince(from: number): SandboxSource[] {
      return mocks.sandboxProps
        .slice(from)
        .map((props) => props.source)
        .filter(
          (source) =>
            source.kind === "artifact" &&
            shaOf(source, "index.html") === STAMP_SHA,
        );
    }

    it.each([
      {
        first: "answers live with no content",
        leave: () => {
          rig.lane.upsert([pageEntry(null, {})]);
        },
        recover: () => {
          rig.lane.upsert([pageEntry(HEAD, {})]);
        },
      },
      {
        first: "answers unconfirmed",
        leave: () => {
          rig.lane.setIndexConfirmed(false);
        },
        recover: () => {
          rig.lane.setIndexConfirmed(true);
        },
      },
    ])(
      "never draws the capture again after Latest, when the new lane first $first",
      async ({ leave, recover }) => {
        mocks.history = historyWithHead();
        rig.lane.upsert([pageEntry(HEAD, {})]);
        await mountToFrame(PAGE_STAMP, true);
        await pickFromVersionMenu(/Latest/);
        const latest = latestSource();
        const frame = screen.getByTestId("sandbox-frame");
        const drawn = mocks.sandboxProps.length;

        act(() => {
          leave();
        });
        await act(async () => {
          rig.lane.changeAuthorityEpoch("authority-2");
          rig.serveCurrentEpoch();
          await Promise.resolve();
        });
        act(() => {
          recover();
        });

        await waitFor(() => {
          expect(latestSource().readSpan).not.toBe(latest.readSpan);
        });
        expect(shaOf(latestSource(), "index.html")).toBe(HEAD_SHA);
        expect(capturesDrawnSince(drawn)).toEqual([]);
        expect(screen.getByTestId("sandbox-frame")).toBe(frame);
      },
    );

    it.each([false, true])(
      "keeps the same frame on a Showing latest card whose scope client changes (held: %s)",
      async (held) => {
        rig.lane.upsert([pageEntry(HEAD, {})]);
        const tree = mountChat(PAGE_STAMP, false, { row: true, card: false });
        await screen.findByTestId("sandbox-frame");
        await loseCapture(latestSource(), STAMP_SHA);
        await screen.findByText("Showing latest");
        const frame = screen.getByTestId("sandbox-frame");
        if (held) holdPinPending();

        scopeInUse.current = { ...SCOPE, client: null };
        tree.show({ row: true, card: false });

        expect(screen.getByTestId("sandbox-frame")).toBe(frame);

        scopeInUse.current = {
          ...SCOPE,
          client: makeArtifactReadClient(() =>
            Promise.resolve({ kind: "unavailable", reason: "missing" }),
          ),
        };
        tree.show({ row: true, card: false });
        if (held) flushPin();

        expect(screen.getByTestId("sandbox-frame")).toBe(frame);
        expect(screen.getByText("Showing latest")).toBeTruthy();
      },
    );
  });

  describe("pin grades", () => {
    it("pins plain cards at row grade alone, and the inline row at content grade", async () => {
      rig.lane.upsert([
        pageEntry(HEAD, {}),
        placed({ ...PAGE_AT_REPORT, id: "plain", folderName: "plain" }, null),
      ]);
      const tree = mountChat(PAGE_STAMP, false, { row: false, card: true });
      await waitFor(() => {
        expect(gradesOf("plain")).toEqual(["row"]);
      });
      expect(pickedPins().map((pin) => pin.grade)).not.toContain("content");

      tree.show({ row: true, card: true });
      await screen.findByTestId("sandbox-frame");

      expect(gradesOf("page")).toContain("content");
      expect(gradesOf("plain")).toEqual(["row"]);
    });
  });
});
