/**
 * A ticket image that reads "Image is unavailable" on its own computer never
 * recovers until a reload. This suite mounts the REAL tile - the real store
 * pipeline, `CollabTileBody`, the real Tiptap editor and the image node view
 * down to `useAttachmentBlobSrc` - and fakes only the host client at its edge:
 * `epic.fetchArtifactAttachment` answers `missing` until the test lets the
 * image land. The tile's lane frames (seed, retrying, body update) are the
 * real ones, delivered through the same rig `collab-tile-body-reconnect` uses.
 *
 * Timers are faked and advanced explicitly; nothing waits on real time.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type {
  ArtifactStreamClientFactory,
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type {
  EpicStateSnapshotFrame,
  EpicStateStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import {
  artifactSubscribeServerFrameSchemaV10,
  artifactSubscribeServerFrameSchemaV12,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type { ArtifactAttachmentReadClient } from "@/lib/attachments/artifact-attachment-scope-context";
import { imageBlobCache } from "@/lib/attachments/image-blob-cache";
import {
  resetArtifactAttachmentHostSupport,
  resetEpicImageFetcherArmAbort,
} from "@/lib/attachments/use-attachment-blob-src";
import { IMAGE_UNAVAILABLE_GRACE_MS } from "@/lib/attachments/use-image-blob-url";
import {
  FOUND_ANSWER,
  MISSING_ANSWER,
} from "@/lib/attachments/__tests__/artifact-attachment-fixtures";
import { CollabTileBody } from "../collab-tile-body";

/** What the tile reads of its session's host client. */
interface TileHostClient extends ArtifactAttachmentReadClient {
  readonly getActiveHostId: () => string;
}

const { hostClientRef } = vi.hoisted(() => ({
  hostClientRef: { current: null as TileHostClient | null },
}));

const TEST_ID = "collab-tile";
const EPIC_ID = "epic-collab-tile-reconnect";
const EPOCH = "epoch-1";
const IMAGE_HASH = "a".repeat(64);

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return {
    ...actual,
    // The four body selectors (`useEpicArtifactFragment`,
    // `useEpicArtifactBodyAwareness`, `useEpicArtifactBodyAvailability`,
    // `useEpicArtifactBodySubscribeAnswered`) are LEFT REAL - see the header.
    // Only selectors that would need unrelated store content stay overridden:
    // a full state-lane snapshot for `snapshotLoaded`, and comment-room
    // durability, which this suite never seeds and never asserts on.
    useEpicSnapshotLoaded: () => true,
    useEpicCommentsHaveNoUsableRoom: () => false,
  };
});

vi.mock("@/components/comments", () => ({
  FloatingDraftPopover: () => null,
  ThreadAnchorHoverPopover: () => null,
}));
vi.mock("@/editor-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/editor-core")>();
  return {
    ...actual,
    // The toolbar and link popover are not under test and need their own
    // providers; the extensions, the schema and the image node view are real.
    ArtifactLinkPopover: () => null,
    ArtifactToolbar: () => null,
    updateArtifactToolbarPosition: () => undefined,
  };
});
vi.mock("@/hooks/comments/use-activate-comment-thread", () => ({
  useActivateCommentThread: () => () => undefined,
}));
vi.mock("@/hooks/comments/use-epic-comment-threads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/comments/use-epic-comment-threads")
    >();
  return {
    ...actual,
    useEpicCommentThreadsForClient: () => ({
      data: undefined,
      dataUpdatedAt: 0,
    }),
  };
});
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({ threads: null }),
  useEpicLaneCommentThreads: () => null,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
// The host client is the boundary: the tile builds its own attachment scope
// from it, the epic and the node it shows.
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => hostClientRef.current,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => hostClientRef.current,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-1",
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/hooks/scroll/use-native-div-scroll-restoration", () => ({
  useNativeDivScrollRestoration: () => ({
    scrollContainerRef: () => undefined,
    onScroll: () => undefined,
  }),
}));
vi.mock("@/lib/comments/comment-editor-registry", () => ({
  registerCommentEditor: () => () => undefined,
}));
vi.mock("@/lib/comments/start-comment-draft", () => ({
  startCommentDraft: () => ({ started: false }),
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: () => undefined,
}));
vi.mock("../use-artifact-doc-title-follow", () => ({
  useArtifactDocTitleFollow: () => undefined,
}));
vi.mock("../use-artifact-link-opener", () => ({
  useArtifactLinkOpener: () => ({ openLink: () => undefined }),
}));
vi.mock("../artifact-quote/artifact-quote-popover", () => ({
  ArtifactQuotePopover: () => null,
}));
vi.mock("../artifact-quote/use-artifact-quote-surface", () => ({
  useArtifactQuoteSurface: () => ({
    isOpen: false,
    snapshot: null,
    action: null,
    actions: { quoteToChat: () => undefined, quoteToNewChat: () => undefined },
    dismiss: () => undefined,
  }),
}));
vi.mock("@/hooks/artifacts/use-artifact-image-paste", () => ({
  useArtifactImagePaste: () => ({ supported: false, paste: {} }),
}));

const donors = new Map<string, Y.Doc>();

/** The host's copy of the body: a title and the pasted image. */
function donorOf(artifactId: string): Y.Doc {
  const known = donors.get(artifactId);
  if (known !== undefined) return known;
  const donor = new Y.Doc();
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", "1");
  heading.insert(0, [new Y.XmlText("Ticket")]);
  const image = new Y.XmlElement("image");
  image.setAttribute("src", `images/${IMAGE_HASH}.png`);
  image.setAttribute("alt", "pasted");
  image.setAttribute("attachmentHash", IMAGE_HASH);
  image.setAttribute("mediaType", "image/png");
  donor
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .push([heading, image]);
  donors.set(artifactId, donor);
  return donor;
}

/** The worker's flush waits on a timer, which the fake clock holds until it is moved. */
async function flushUnderFakeTimers(handle: OpenedStoreForTest): Promise<void> {
  const flushed = handle.flush();
  await vi.advanceTimersByTimeAsync(0);
  await flushed;
}

function statusSnapshot(
  authorityEpoch: string,
  securityEpoch: number,
): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    securityEpoch,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a snapshot frame, got ${parsed.kind}`);
  }
  return parsed;
}

/** The records lane's report that the authority moved to `authorityEpoch`. */
function stateEpochChangedSnapshot(
  authorityEpoch: string,
): EpicStateSnapshotFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    authorityEpoch,
    position: 0,
    basis: "authorityEpochChanged",
    reconciledWithCloud: false,
    epicMeta: { revision: 0, meta: { title: "Epic Title", updatedAt: 1000 } },
    artifactRecords: [],
    deletedArtifacts: [],
    roleClaims: { revision: 0, claims: [] },
    commentThreads: [],
    hasBinaryPayload: false,
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a snapshot frame, got ${parsed.kind}`);
  }
  return parsed;
}

interface BodyRig {
  readonly handle: OpenedStoreForTest;
  /** The status lane names the epoch bodies attach under. */
  announceEpoch(): Promise<void>;
  /** The status lane reports this epoch and security epoch. */
  statusReports(authorityEpoch: string, securityEpoch: number): Promise<void>;
  /** The records lane reports, first, that the authority moved to this epoch. */
  recordsReportAuthorityMoved(authorityEpoch: string): Promise<void>;
  /** The host reports `unavailable` with this wire code on the lane that is open. */
  deliverUnavailable(
    artifactId: string,
    terminal: boolean,
    code: "bodyUnavailable" | "bodyMoved",
  ): Promise<void>;
  /** The host serves this body on the lane that is open. */
  seedDoc(artifactId: string, docGuid: string): Promise<void>;
  /** How many adapters this body has opened, the replaced ones included. */
  adaptersOpened(artifactId: string): number;
  /** The host serves this body on the first adapter the body opened, which a later one replaced. */
  seedDocOnFirstAdapter(artifactId: string, docGuid: string): Promise<void>;
  /** The host sends one more edit of the body, which leaves the image node alone. */
  changeBody(artifactId: string, docGuid: string): Promise<void>;
  /** The body's stream reports its first connection. */
  bodyStreamOpened(artifactId: string): Promise<void>;
  /** The body's stream drops and reopens, with the body still bound and its nodes mounted. */
  bodyStreamReconnected(artifactId: string): Promise<void>;
}

function createBodyRig(): BodyRig {
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let stateCallbacks: EpicStateStreamCallbacks | null = null;
  // Every adapter a body opened, in order: a tile that switches artifacts
  // opens a SECOND lane for the new id, and a replaced adapter's callbacks
  // stay reachable, as the host's still-open stream is until its close lands.
  const adapters: Array<{
    readonly artifactId: string;
    readonly authorityEpoch: string;
    readonly callbacks: ArtifactStreamCallbacks;
  }> = [];

  const statusFactory: EpicStatusStreamClientFactory = (_epicId, callbacks) => {
    statusCallbacks = callbacks;
    return { close: () => undefined };
  };
  const stateFactory: EpicStateStreamClientFactory = (_epicId, callbacks) => {
    stateCallbacks = callbacks;
    return { close: () => undefined };
  };
  const artifactFactory: ArtifactStreamClientFactory = (request) => {
    adapters.push({
      artifactId: request.artifactId,
      authorityEpoch: request.authorityEpoch,
      callbacks: request.callbacks,
    });
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      close: () => undefined,
    };
  };

  const laneSelection: EpicLaneSelectionSources = {
    support: () => "unknown",
    subscribeSupport: () => () => {},
    unaries: absentLaneUnaries(),
    stateStreamClientFactory: stateFactory,
    statusStreamClientFactory: statusFactory,
    artifactStreamClientFactory: artifactFactory,
  };

  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: {
      streamClientFactory: () => {
        throw new Error("the legacy stream must not open on the lane arm");
      },
      laneSelection,
    },
    writeCommand: null,
  });

  function liveStatus(): EpicStatusStreamCallbacks {
    if (statusCallbacks === null) throw new Error("no status client");
    return statusCallbacks;
  }

  function adapterOf(artifactId: string, which: "first" | "latest") {
    const opened = adapters.filter(
      (adapter) => adapter.artifactId === artifactId,
    );
    const adapter = which === "first" ? opened.at(0) : opened.at(-1);
    if (adapter === undefined) {
      throw new Error(`no body lane was opened for ${artifactId}`);
    }
    return adapter;
  }

  function liveBody(artifactId: string): ArtifactStreamCallbacks {
    return adapterOf(artifactId, "latest").callbacks;
  }

  async function seedOn(
    which: "first" | "latest",
    artifactId: string,
    docGuid: string,
  ): Promise<void> {
    const adapter = adapterOf(artifactId, which);
    const donor = donorOf(artifactId);
    const parsed = artifactSubscribeServerFrameSchemaV10.parse({
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch: adapter.authorityEpoch,
      artifactId,
      docGuid,
      stateVectorBase64: encodeDocStateVectorBase64(donor),
    });
    if (parsed.kind !== "doc") {
      throw new Error(`expected a doc frame, got ${parsed.kind}`);
    }
    await act(async () => {
      adapter.callbacks.onDoc(parsed, Y.encodeStateAsUpdate(donor));
      await settle();
    });
  }

  // Two drains, for the same reason the lease-survival and refusal-recovery
  // suites name theirs: a delivery can cause another - the projection lands
  // on the first drain, and the re-materialize (or invalidate) it triggers is
  // queued behind it.
  async function settle(): Promise<void> {
    await flushUnderFakeTimers(handle);
    await flushUnderFakeTimers(handle);
  }

  return {
    handle,
    async announceEpoch(): Promise<void> {
      await act(async () => {
        liveStatus().onSnapshot(statusSnapshot(EPOCH, 1), true);
        await settle();
      });
    },
    async statusReports(
      authorityEpoch: string,
      securityEpoch: number,
    ): Promise<void> {
      await act(async () => {
        liveStatus().onSnapshot(
          statusSnapshot(authorityEpoch, securityEpoch),
          true,
        );
        await settle();
      });
    },
    async recordsReportAuthorityMoved(authorityEpoch: string): Promise<void> {
      await act(async () => {
        if (stateCallbacks === null) throw new Error("no state client");
        stateCallbacks.onSnapshot(stateEpochChangedSnapshot(authorityEpoch));
        await settle();
      });
    },
    async deliverUnavailable(
      artifactId: string,
      terminal: boolean,
      code: "bodyUnavailable" | "bodyMoved",
    ): Promise<void> {
      const parsed = artifactSubscribeServerFrameSchemaV12.parse({
        kind: "unavailable",
        hasBinaryPayload: false,
        authorityEpoch: adapterOf(artifactId, "latest").authorityEpoch,
        artifactId,
        code,
        reason: "test",
        terminal,
      });
      if (parsed.kind !== "unavailable") {
        throw new Error(`expected an unavailable frame, got ${parsed.kind}`);
      }
      await act(async () => {
        liveBody(artifactId).onUnavailable(parsed);
        await settle();
      });
    },
    async seedDoc(artifactId: string, docGuid: string): Promise<void> {
      await seedOn("latest", artifactId, docGuid);
    },
    adaptersOpened: (artifactId: string): number =>
      adapters.filter((adapter) => adapter.artifactId === artifactId).length,
    async seedDocOnFirstAdapter(
      artifactId: string,
      docGuid: string,
    ): Promise<void> {
      await seedOn("first", artifactId, docGuid);
    },
    async bodyStreamOpened(artifactId: string): Promise<void> {
      await act(async () => {
        liveBody(artifactId).onConnectionStatus("open", null, null, null);
        await settle();
      });
    },
    async bodyStreamReconnected(artifactId: string): Promise<void> {
      await act(async () => {
        liveBody(artifactId).onConnectionStatus(
          "reconnecting",
          null,
          null,
          null,
        );
        liveBody(artifactId).onConnectionStatus("open", null, null, null);
        await settle();
      });
    },
    /** The host sends one more edit of the body, which leaves the image node alone. */
    async changeBody(artifactId: string, docGuid: string): Promise<void> {
      const donor = donorOf(artifactId);
      const before = Y.encodeStateVector(donor);
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText("an edit under the image")]);
      donor
        .getXmlFragment(artifactBodyFragmentName(artifactId))
        .push([paragraph]);
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "docUpdate",
        hasBinaryPayload: true,
        authorityEpoch: adapterOf(artifactId, "latest").authorityEpoch,
        artifactId,
        docGuid,
      });
      if (parsed.kind !== "docUpdate") {
        throw new Error(`expected a docUpdate frame, got ${parsed.kind}`);
      }
      await act(async () => {
        liveBody(artifactId).onDocUpdate(
          parsed,
          Y.encodeStateAsUpdate(donor, before),
        );
        await settle();
      });
    },
  };
}

const NODE: EpicNodeRef = {
  id: "artifact-a",
  type: "workspace-file",
  name: "notes-a.md",
  instanceId: "instance-a",
  hostId: "host-1",
  workspacePath: "/workspace",
  filePath: "notes-a.md",
};

const queryClient = new QueryClient();

function tileElement(handle: OpenedStoreForTest): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <CollabTileBody
          node={NODE}
          viewTabId="view-1"
          tileId="tile-1"
          isActive
          testId={TEST_ID}
        />
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

/** What the person sees where the image node is. */
function imageState():
  | "waiting"
  | "unavailable"
  | "undecodable"
  | "shown"
  | "no image node" {
  if (screen.queryByText("Waiting for image sync") !== null) return "waiting";
  if (screen.queryByText("Image is unavailable") !== null) return "unavailable";
  if (screen.queryByText("Couldn't display this image.") !== null) {
    return "undecodable";
  }
  if (document.querySelector("img[alt='pasted']") !== null) return "shown";
  return "no image node";
}

/** The host client's one method for the image, answering `missing` until it lands. */
interface ImageHost {
  /** When each ask for the image was made. */
  readonly asks: number[];
  readonly requestWithSignal: ArtifactAttachmentReadClient["requestWithSignal"];
  /** From now on the host answers with the image. */
  readonly land: () => void;
}

function createHost(landed: boolean): ImageHost {
  const asks: number[] = [];
  let hasLanded = landed;
  const requestWithSignal: ArtifactAttachmentReadClient["requestWithSignal"] =
    () => {
      asks.push(Date.now());
      return Promise.resolve(hasLanded ? FOUND_ANSWER : MISSING_ANSWER);
    };
  return {
    asks,
    requestWithSignal,
    land: () => {
      hasLanded = true;
    },
  };
}

interface HeldAskHost extends ImageHost {
  /** The first ask, still in flight, answers `missing` now. */
  readonly answerHeldAskMissing: () => void;
}

/** A host whose first ask for the image stays in flight until the test answers it. */
function createHostHoldingTheFirstAsk(): HeldAskHost {
  const asks: number[] = [];
  const held = Promise.withResolvers<typeof MISSING_ANSWER>();
  let hasLanded = false;
  const requestWithSignal: ArtifactAttachmentReadClient["requestWithSignal"] =
    () => {
      asks.push(Date.now());
      if (asks.length === 1) return held.promise;
      return Promise.resolve(hasLanded ? FOUND_ANSWER : MISSING_ANSWER);
    };
  return {
    asks,
    requestWithSignal,
    land: () => {
      hasLanded = true;
    },
    answerHeldAskMissing: () => {
      held.resolve(MISSING_ANSWER);
    },
  };
}

/** Every ask for an epic or artifact the mounted tile does not own. */
const foreignAsks: Array<{ epicId: string; artifactId: string }> = [];

/**
 * The host client the tile resolves, answering only for the epic and artifact
 * the tile owns: any other id is answered `missing` and recorded.
 */
function clientFor(host: ImageHost): TileHostClient {
  return {
    getActiveHostId: () => "host-1",
    requestWithSignal: (method, params, signal) => {
      if (params.epicId !== EPIC_ID || params.artifactId !== NODE.id) {
        foreignAsks.push({
          epicId: params.epicId,
          artifactId: params.artifactId,
        });
        return Promise.resolve(MISSING_ANSWER);
      }
      return host.requestWithSignal(method, params, signal);
    },
  };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("a ticket image on its own computer, through the real tile", () => {
  const opened: OpenedStoreForTest[] = [];
  const originalCreate = Object.getOwnPropertyDescriptor(
    URL,
    "createObjectURL",
  );
  const originalRevoke = Object.getOwnPropertyDescriptor(
    URL,
    "revokeObjectURL",
  );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    resetArtifactAttachmentHostSupport();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: () => "blob:ticket-image",
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: () => undefined,
    });
  });

  afterEach(() => {
    // A tile that asked for another task or artifact reads nothing: it fails.
    const asked = foreignAsks.splice(0);
    cleanup();
    for (const handle of opened.splice(0)) handle.dispose();
    donors.clear();
    hostClientRef.current = null;
    imageBlobCache.clear();
    resetEpicImageFetcherArmAbort();
    vi.useRealTimers();
    if (originalCreate === undefined) {
      Reflect.deleteProperty(URL, "createObjectURL");
    } else {
      Object.defineProperty(URL, "createObjectURL", originalCreate);
    }
    if (originalRevoke === undefined) {
      Reflect.deleteProperty(URL, "revokeObjectURL");
    } else {
      Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
    }
    expect(asked).toEqual([]);
  });

  /** The tile mounted over a seeded body whose one image the host answers for. */
  async function openTile(host: ImageHost): Promise<{
    readonly rig: BodyRig;
    readonly result: RenderResult;
  }> {
    hostClientRef.current = clientFor(host);
    const rig = createBodyRig();
    opened.push(rig.handle);
    await rig.announceEpoch();
    const result = render(tileElement(rig.handle));
    await act(async () => {
      await flushUnderFakeTimers(rig.handle);
      await flushUnderFakeTimers(rig.handle);
    });
    await rig.seedDoc(NODE.id, "guid-1");
    await advance(0);
    return { rig, result };
  }

  /** Steps the clock until the host has been asked once more, up to `limitMs`. */
  async function untilAsked(host: ImageHost, limitMs: number): Promise<void> {
    const before = host.asks.length;
    for (let waited = 0; waited < limitMs && host.asks.length === before;) {
      await advance(100);
      waited += 100;
    }
  }

  it("keeps asking while mounted, and shows the image with no reload once it lands", async () => {
    const host = createHost(false);
    await openTile(host);

    await advance(3 * 60_000);
    expect(host.asks.length).toBeGreaterThan(4);

    host.land();
    await advance(61_000);

    expect(imageState()).toBe("shown");
  });

  it("shows the waiting state until the 12 s grace, then unavailable, and still recovers", async () => {
    const host = createHost(false);
    await openTile(host);

    await advance(IMAGE_UNAVAILABLE_GRACE_MS - 1_000);
    expect(imageState()).toBe("waiting");

    await advance(2_000);
    expect(imageState()).toBe("unavailable");
    // Still asking behind the unavailable notice.
    const asked = host.asks.length;
    await advance(61_000);
    expect(host.asks.length).toBeGreaterThan(asked);

    host.land();
    await advance(61_000);
    expect(imageState()).toBe("shown");
  });

  it("slows its asking until the gap between asks is once a minute, and no slower", async () => {
    const host = createHost(false);
    await openTile(host);

    await advance(10 * 60_000);

    const gaps = host.asks
      .slice(1)
      .map((at, index) => at - (host.asks[index] ?? at));
    expect(gaps.slice(-5)).toEqual([60_000, 60_000, 60_000, 60_000, 60_000]);
    expect(gaps.every((gap, index) => gap >= (gaps[index - 1] ?? 0))).toBe(
      true,
    );
    expect(Math.max(...gaps)).toBe(60_000);
  });

  it("asks at once when the document's body changes under the node", async () => {
    const host = createHost(false);
    const { rig } = await openTile(host);
    await advance(3 * 60_000);
    // Just after an ask, so the next scheduled one is far off.
    await untilAsked(host, 2 * 60_000);
    const before = host.asks.length;

    await rig.changeBody(NODE.id, "guid-1");
    await advance(1_000);

    expect(host.asks.length).toBeGreaterThan(before);
  });

  it("asks at once when the tile's stream reconnects", async () => {
    const host = createHost(false);
    const { rig } = await openTile(host);
    await advance(3 * 60_000);
    await untilAsked(host, 2 * 60_000);
    const before = host.asks.length;

    await rig.deliverUnavailable(NODE.id, false, "bodyUnavailable");
    await rig.seedDoc(NODE.id, "guid-1");
    await advance(1_000);

    expect(host.asks.length).toBeGreaterThan(before);
  });

  it("recovers after a reconnect with no reload", async () => {
    const host = createHost(false);
    const { rig } = await openTile(host);
    await advance(3 * 60_000);
    await rig.deliverUnavailable(NODE.id, false, "bodyUnavailable");
    await rig.seedDoc(NODE.id, "guid-1");

    host.land();
    await advance(1_000);

    expect(imageState()).toBe("shown");
  });

  it("asks nothing once the node is gone from the screen", async () => {
    const host = createHost(false);
    const { result } = await openTile(host);
    await advance(2 * 60_000);
    result.unmount();
    const asked = host.asks.length;

    await advance(10 * 60_000);

    expect(host.asks).toHaveLength(asked);
  });

  it("asks again at once on a body change while the first ask is still held, and shows the image when the stale answer returns", async () => {
    const host = createHostHoldingTheFirstAsk();
    const { rig } = await openTile(host);
    expect(host.asks).toHaveLength(1);
    // The image is available by the time the body change reaches the node.
    host.land();

    await rig.changeBody(NODE.id, "guid-1");

    // The replacement ask started at the wake, with the first still unanswered.
    expect(host.asks.length).toBeGreaterThan(1);
    host.answerHeldAskMissing();
    // Under the 250 ms a retry after the stale answer would wait.
    await advance(100);
    expect(imageState()).toBe("shown");
  });

  it("asks again at once on a stream reconnect while the first ask is still held, and shows the image when the stale answer returns", async () => {
    const host = createHostHoldingTheFirstAsk();
    const { rig } = await openTile(host);
    expect(host.asks).toHaveLength(1);
    await rig.bodyStreamOpened(NODE.id);
    host.land();

    // The stream reopens while the body stays bound and the node stays mounted.
    await rig.bodyStreamReconnected(NODE.id);

    expect(host.asks.length).toBeGreaterThan(1);
    host.answerHeldAskMissing();
    await advance(100);
    expect(imageState()).toBe("shown");
  });

  it("asks at once when the body's adapter is replaced under a mounted image and the replacement's first open changes nothing", async () => {
    const host = createHost(false);
    const { rig } = await openTile(host);
    await advance(3 * 60_000);
    expect(imageState()).toBe("unavailable");
    // The records lane reports the new authority first: the bodies reset.
    await rig.recordsReportAuthorityMoved("epoch-2");
    // The first adapter, not yet replaced, reseeds the body: it binds again.
    await rig.seedDocOnFirstAdapter(NODE.id, "guid-1");
    // The image mounted again, and its asking has slowed once more.
    await advance(3 * 60_000);
    expect(imageState()).toBe("unavailable");
    host.land();

    // The status lane names the same epoch: its rebuild is already done, and
    // the body's adapter is replaced by one opened under the new epoch.
    await rig.statusReports("epoch-2", 1);
    expect(rig.adaptersOpened(NODE.id)).toBe(2);
    // The replacement's first open serves the same body: no edit, no new fragment.
    await rig.seedDoc(NODE.id, "guid-1");
    await rig.bodyStreamOpened(NODE.id);
    await advance(1_000);

    expect(imageState()).toBe("shown");
  });

  it("guard: a security-epoch reset rebinds the body, and the image asks at once", async () => {
    const host = createHost(false);
    const { rig } = await openTile(host);
    await advance(3 * 60_000);
    expect(imageState()).toBe("unavailable");
    host.land();

    await rig.statusReports(EPOCH, 2);
    await rig.seedDoc(NODE.id, "guid-1");
    await rig.bodyStreamOpened(NODE.id);
    await advance(1_000);

    expect(imageState()).toBe("shown");
  });

  it("guard: a body that moved is reattached and rebound, and the image asks at once", async () => {
    const host = createHost(false);
    const { rig } = await openTile(host);
    await advance(3 * 60_000);
    expect(imageState()).toBe("unavailable");
    host.land();

    await rig.deliverUnavailable(NODE.id, true, "bodyMoved");
    await rig.seedDoc(NODE.id, "guid-1");
    await rig.bodyStreamOpened(NODE.id);
    await advance(1_000);

    expect(imageState()).toBe("shown");
  });

  it("guard: an image the host answers at once is shown", async () => {
    const host = createHost(true);
    await openTile(host);

    await advance(1_000);

    expect(imageState()).toBe("shown");
  });

  it("guard: an image whose bytes do not decode shows the failure, not the waiting state", async () => {
    const host = createHost(true);
    await openTile(host);
    await advance(1_000);

    const image = document.querySelector("img[alt='pasted']");
    if (image === null) throw new Error("the image never rendered");
    fireEvent.error(image);

    expect(imageState()).toBe("undecodable");
  });
});
