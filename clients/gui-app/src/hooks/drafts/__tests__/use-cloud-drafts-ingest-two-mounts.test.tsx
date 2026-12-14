import { v4 as uuidv4 } from "uuid";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { hostRpcRegistry } from "@traycer/protocol/host";
import * as coordinator from "@/lib/drafts/draft-mirror-coordinator";
import { wholeDraftCard } from "@/lib/drafts/__tests__/whole-draft-card";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  draftComposerHeadSchemaV11,
  type DraftComposerHeadV11,
  type DraftHeadReaderRecord,
} from "@traycer/protocol/persistence/draft/schemas";
import {
  DRAFT_HEAD_DIALECT,
  DRAFT_HEAD_SCHEMA_VERSION_V11,
} from "@traycer/protocol/persistence/draft/version";
import type { CloudDraftReadOutcome } from "@/lib/drafts/cloud-draft-reader";
import {
  CLOUD_DRAFT_READ_ADMISSION_LIMIT,
  claimCloudDraftTurn,
} from "@/lib/drafts/cloud-draft-read-admission";
import {
  cloudDraftHeadReading,
  cloudDraftHeadSettled,
  LANDING_APPLY_WINDOW_MS,
  resetDraftMirrorCoordinatorForTests,
  settleLandingAppliesForTests,
  sweepAbsentCloudDraftMirrors,
} from "@/lib/drafts/draft-mirror-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { appLogger } from "@/lib/logger";
import {
  emptyLandingDraftWorkspaceSnapshot,
  freshLandingMirrorState,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";

// The real coordinator, the real hook, the real landing store. Only the read
// side is faked: the directory the hook walks, the host read port, and the
// head read itself, whose promise each test settles by hand.
const directoryMock = vi.hoisted(() => ({
  chats: [] as ReadonlyArray<CloudChatSummary>,
  // The directory snapshot's dispatch position the hook stamps its sweep
  // fences at.
  fenceSeq: 0,
}));
const readMock = vi.hoisted(() => ({
  pending: [] as Array<{
    chatId: string;
    // The host client the read went out on: each mount's port wraps its own,
    // so a test can say WHICH mount issued a read.
    client: object;
    signal: AbortSignal | undefined;
    settled: boolean;
    resolve: (outcome: CloudDraftReadOutcome) => void;
    reject: (error: Error) => void;
  }>,
  // Unresolved `readCloudDraft` calls. The head RPC is the first await inside
  // that read, so this is the in-flight `epic.resolveCloudChatHead` count.
  // `maxOpen` records a fifth call even if it settles before the next expect.
  open: 0,
  maxOpen: 0,
}));

vi.mock("@/hooks/drafts/use-cloud-drafts-directory", () => ({
  useCloudDraftsDirectory: () => ({
    visible: true,
    settled: true,
    scopeId: "scp_1",
    chats: directoryMock.chats,
    snapshotIngestSeq: (): number => directoryMock.fenceSeq,
  }),
}));
vi.mock("@/lib/chats/cloud-chat-read-port", () => ({
  createHostCloudChatReadPort: (
    client: object,
    _mayReadCloud: unknown,
    signal: AbortSignal | undefined,
  ): { client: object; signal: AbortSignal | undefined } => ({
    client,
    signal,
  }),
}));
vi.mock("@/lib/drafts/cloud-draft-reader", () => ({
  readCloudDraft: (options: {
    identity: { chatId: string };
    port: { client: object; signal: AbortSignal | undefined };
  }): Promise<CloudDraftReadOutcome> =>
    new Promise((resolve, reject) => {
      const { signal } = options.port;
      const finish = (): void => {
        if (pending.settled) return;
        pending.settled = true;
        signal?.removeEventListener("abort", onAbort);
        readMock.open -= 1;
      };
      const onAbort = (): void => {
        pending.reject(new DOMException("Aborted", "AbortError"));
      };
      readMock.open += 1;
      if (readMock.open > readMock.maxOpen) readMock.maxOpen = readMock.open;
      const pending = {
        chatId: options.identity.chatId,
        client: options.port.client,
        signal,
        settled: false,
        resolve: (outcome: CloudDraftReadOutcome) => {
          finish();
          resolve(outcome);
        },
        reject: (error: Error) => {
          finish();
          reject(error);
        },
      };
      readMock.pending.push(pending);
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
}));

const { useCloudDraftsIngest } =
  await import("@/hooks/drafts/use-cloud-drafts-ingest");

const HOST_ID = "host-a";
const SECOND_HOST_ID = "host-c";
const OWNER_HOST_ID = "host-b";
const HEAD_SHA = "a".repeat(64);
// Mirrors the retry constants in use-cloud-drafts-ingest.ts, which are not
// exported: keep in sync if the production values change.
const HEAD_READ_RETRY_BASE_MS = 2_000;

const HEAD: DraftHeadReaderRecord = {
  dialect: DRAFT_HEAD_DIALECT,
  schemaVersion: { major: 1, minor: 0 },
  kind: "draft",
  surfaceKind: "landing",
  lastTouchedAt: 1,
  target: { epicId: null, chatId: null, blockId: null },
  hostLocal: { hostId: OWNER_HOST_ID, workspace: null },
  portable: {
    content: { type: "doc", content: [{ type: "paragraph" }] },
    selection: null,
    runSettings: null,
    composerMode: "chat",
    blobHashes: [],
    closed: false,
  },
};

// The hook only needs a non-null client: the read port and the reader are
// mocked above.
const CLIENT = { request: () => Promise.reject(new Error("unused")) };
// A second mount bound to another host reads through its own client.
const SECOND_CLIENT = { request: () => Promise.reject(new Error("unused")) };

function row(chatId: string): CloudChatSummary {
  return rowAt(chatId, HEAD_SHA, 1);
}

function rowAt(
  chatId: string,
  headSha256: string,
  publishedAt: number,
): CloudChatSummary {
  return {
    identity: { taskId: "scp_1", chatId, ownerUserId: "user-1" },
    ownerHostId: OWNER_HOST_ID,
    createdAt: 1,
    visibility: "private",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256,
    publishedAt,
    throughRecordSeq: 1,
    isOwnedByViewer: true,
  };
}

interface MountedHook {
  readonly unmount: () => void;
  /** One more directory delivery to this mount: the effect runs again. */
  readonly rerender: () => void;
}

function mount(): MountedHook {
  return renderHook(() => useCloudDraftsIngest(CLIENT as never, HOST_ID));
}

/** A mount bound to another host than `mount()`'s, with its own client. */
function mountOnSecondHost(): MountedHook {
  return renderHook(() =>
    useCloudDraftsIngest(SECOND_CLIENT as never, SECOND_HOST_ID),
  );
}

/** A clean replica of a cloud row the directory lists under `OWNER_HOST_ID`. */
function replicaMirror(id: string): LandingDraftTab {
  return {
    id,
    content: EMPTY_LANDING_DRAFT_CONTENT,
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    ...freshLandingMirrorState(),
    adoption: { state: "adopted", hostId: OWNER_HOST_ID },
    ownerHostId: OWNER_HOST_ID,
    origin: "replica",
    hostRevision: 1,
    publication: {
      status: "current",
      lastPublishedAt: 1,
      publishedRevision: 1,
      halted: null,
    },
  };
}

function landingIds(): readonly string[] {
  return useLandingDraftStore
    .getState()
    .drafts.map((draft) => draft.id)
    .toSorted();
}

function resolveAll(outcome: CloudDraftReadOutcome): void {
  for (const pending of readMock.pending) pending.resolve(outcome);
}

/** The reads issued for one draft so far, in the order they were issued. */
function readsFor(
  chatId: string,
): readonly (typeof readMock.pending)[number][] {
  return readMock.pending.filter((read) => read.chatId === chatId);
}

/** The reads one mount's client issued for one draft so far. */
function readsOn(
  client: object,
  chatId: string,
): readonly (typeof readMock.pending)[number][] {
  return readMock.pending.filter(
    (read) => read.client === client && read.chatId === chatId,
  );
}

/**
 * How many head-read give-ups the logger recorded. Counted by message: the
 * landing image GC logs its own startup warning through the same logger, at a
 * time no test here controls.
 */
function headReadFailures(warnSpy: {
  readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> };
}): number {
  return warnSpy.mock.calls.filter(
    ([message]) => message === "[cloud-drafts] head read failed",
  ).length;
}

async function nextTick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Lets every read that resolved reach the landing store, if it is going to:
 * an install waits on the coordinator's landing apply turn.
 */
async function afterInstalls(): Promise<void> {
  await nextTick();
  await settleLandingAppliesForTests();
}

/**
 * Lets the microtasks an abandon queued run: a surviving mount's wake is
 * deferred one microtask past the commit that abandoned the head.
 */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function typedContent(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function wholeHead(
  text: string,
  lastTouchedAt: number,
  card: CanvasAnnotationRecord,
): DraftComposerHeadV11 {
  return draftComposerHeadSchemaV11.parse({
    ...HEAD,
    schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
    lastTouchedAt,
    hostLocal: { hostId: POOL_HOST_ID, workspace: null },
    portable: {
      ...HEAD.portable,
      content: typedContent(text),
      annotations: [card],
      blobHashes: card.imageHash === null ? [] : [card.imageHash],
      closed: true,
    },
  });
}

/**
 * A whole draft the pool mount installed from a head saved at time 1, and the
 * phone's later head with an image, whose reads the test releases by hand.
 */
async function poolWholeDraftAtOne() {
  installFreshIndexedDb();
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7]);
  const hash = await sha256Hex(bytes);
  const blobReads: Array<() => void> = [];
  const client = {
    request: () => Promise.reject(new Error("unused")),
    requestWithOptions: (method: string) => {
      if (method !== "drafts.readBlob")
        return Promise.reject(new Error("unused"));
      return new Promise((resolve) => {
        blobReads.push(() =>
          resolve({ ok: true, bytesBase64: bytesToBase64(bytes) }),
        );
      });
    },
  };
  const first = { ...row(uuidv4()), ownerHostId: POOL_HOST_ID };
  const draftId = first.identity.chatId;
  const owner = first.identity.ownerUserId;
  const previousAuth = useAuthStore.getState();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: owner, username: owner },
  });
  onTestFinished(() => useAuthStore.setState(previousAuth, true));
  const draft = () =>
    useLandingDraftStore
      .getState()
      .drafts.find((candidate) => candidate.id === draftId);
  directoryMock.chats = [first];
  const mounted = renderHook(() =>
    useCloudDraftsIngest(client as never, POOL_HOST_ID),
  );
  await vi.waitFor(() => expect(readsFor(draftId)).toHaveLength(1));
  readsFor(draftId)[0].resolve({
    kind: "whole",
    record: wholeHead("Older text", 1, wholeDraftCard(null)),
  });
  await vi.waitFor(() => expect(draft()).toBeDefined());
  let reads = 1;
  /** The next head read, once it starts, answers `outcome`. */
  const answer = async (outcome: CloudDraftReadOutcome): Promise<void> => {
    reads += 1;
    await vi.waitFor(() => expect(readsFor(draftId)).toHaveLength(reads));
    readsFor(draftId)[reads - 1].resolve(outcome);
  };
  /** One more listing of `summary`, whose head read answers `outcome`. */
  const list = async (
    summary: CloudChatSummary,
    outcome: CloudDraftReadOutcome,
  ): Promise<void> => {
    directoryMock.chats = [summary];
    mounted.rerender();
    await answer(outcome);
  };
  const deliver = (
    summary: CloudChatSummary,
    record: DraftComposerHeadV11,
  ): Promise<void> => list(summary, { kind: "whole", record });
  const phone = { ...first, publishedAt: 2, headSha256: "c".repeat(64) };
  const phoneCard = wholeDraftCard(hash);
  const phoneHead = wholeHead("Newer text from the phone", 2, phoneCard);
  /** The phone's head is in the store after its `imageRead`th image read. */
  const expectPhoneInstalled = async (imageRead: number): Promise<void> => {
    await vi.waitFor(() => expect(blobReads).toHaveLength(imageRead));
    blobReads[imageRead - 1]();
    await vi.waitFor(() =>
      expect(draft()?.wholeDraftAnnotations).toEqual([phoneCard]),
    );
    expect(draft()?.content).toEqual(phoneHead.portable.content);
    expect(cloudDraftHeadSettled(phone)).toBe(true);
  };
  return {
    draftId,
    draft,
    mounted,
    answer,
    list,
    deliver,
    blobReads,
    phone,
    phoneCard,
    phoneHead,
    expectPhoneInstalled,
  };
}

afterEach(() => {
  // Unmount first: teardown releases the claims it still holds.
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  readMock.pending.length = 0;
  readMock.open = 0;
  readMock.maxOpen = 0;
  directoryMock.chats = [];
  directoryMock.fenceSeq = 0;
  resetDraftMirrorCoordinatorForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useAuthStore.setState({ contextMetadata: null });
  resetLandingDraftRetirementsForTests();
});

describe("useCloudDraftsIngest across mounts, on the real coordinator", () => {
  it("installs the pool's own whole row without a computer and skips live computer mirrors", async () => {
    const client = new HostClient({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: () => null,
      messenger: new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => uuidv4(),
        handlers: {},
      }),
    });
    vi.spyOn(coordinator, "hasDraftMirrorSession").mockImplementation(
      (id) => id === HOST_ID,
    );
    const pool = { ...row(uuidv4()), ownerHostId: POOL_HOST_ID };
    const live = { ...row(uuidv4()), ownerHostId: HOST_ID };
    const offline = row(uuidv4());
    directoryMock.chats = [pool, live, offline];
    const owner = pool.identity.ownerUserId;
    const previousAuth = useAuthStore.getState();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: owner, username: owner },
    });
    try {
      const mounted = renderHook(() =>
        useCloudDraftsIngest(client, POOL_HOST_ID),
      );
      await vi.waitFor(() => expect(readMock.pending).toHaveLength(2));
      expect(readsFor(live.identity.chatId)).toHaveLength(0);
      readsFor(offline.identity.chatId)[0].resolve({ kind: "unpublished" });
      const card = wholeDraftCard(null);
      readsFor(pool.identity.chatId)[0].resolve({
        kind: "whole",
        record: draftComposerHeadSchemaV11.parse({
          ...HEAD,
          schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
          hostLocal: { hostId: POOL_HOST_ID, workspace: null },
          portable: { ...HEAD.portable, annotations: [card], closed: true },
        }),
      });
      await vi.waitFor(() =>
        expect(useLandingDraftStore.getState().drafts).toMatchObject([
          {
            id: pool.identity.chatId,
            wholeDraftAnnotations: [card],
            closed: true,
          },
        ]),
      );
      expect(cloudDraftHeadSettled(pool)).toBe(true);
      expect(cloudDraftHeadReading(pool)).toBe(false);
      directoryMock.chats = [{ ...pool, publishedAt: 2 }, live, offline];
      mounted.rerender();
      renderHook(() => useCloudDraftsIngest(client, POOL_HOST_ID));
      expect(readsFor(pool.identity.chatId)).toHaveLength(1);
      const next = { ...pool, publishedAt: 3, headSha256: "b".repeat(64) };
      directoryMock.chats = [next, live, offline];
      mounted.rerender();
      await vi.waitFor(() =>
        expect(readsFor(pool.identity.chatId)).toHaveLength(2),
      );
      readsFor(pool.identity.chatId)[1].resolve({ kind: "ok", record: HEAD });
      await vi.waitFor(() => expect(cloudDraftHeadReading(next)).toBe(false));
      expect(cloudDraftHeadSettled(next)).toBe(true);
      expect(
        useLandingDraftStore.getState().drafts[0].wholeDraftAnnotations,
      ).toEqual([card]);
      directoryMock.chats = [{ ...next, publishedAt: 4 }, live, offline];
      mounted.rerender();
      expect(readsFor(pool.identity.chatId)).toHaveLength(2);
    } finally {
      useAuthStore.setState(previousAuth, true);
    }
  });

  it("reads the phone's newer head again after a caret move during its image read, and keeps refusing an older one", async () => {
    const whole = await poolWholeDraftAtOne();
    await whole.deliver(whole.phone, whole.phoneHead);
    await vi.waitFor(() => expect(whole.blobReads).toHaveLength(1));
    const beforeCaret = whole.draft();
    useLandingDraftStore
      .getState()
      .setDraftSelection(whole.draftId, { from: 1, to: 1 });
    expect(whole.draft()).not.toBe(beforeCaret);
    whole.blobReads[0]();
    await vi.waitFor(() =>
      expect(cloudDraftHeadReading(whole.phone)).toBe(false),
    );
    expect(cloudDraftHeadSettled(whole.phone)).toBe(false);
    expect(whole.draft()?.wholeDraftAnnotations).not.toEqual([whole.phoneCard]);

    await whole.deliver(whole.phone, whole.phoneHead);
    await whole.expectPhoneInstalled(2);

    // A head older than the local copy is final for its digest.
    const older = {
      ...whole.phone,
      publishedAt: 3,
      headSha256: "d".repeat(64),
    };
    await whole.deliver(
      older,
      wholeHead("Older text", 1, wholeDraftCard(null)),
    );
    await vi.waitFor(() => expect(cloudDraftHeadReading(older)).toBe(false));
    expect(cloudDraftHeadSettled(older)).toBe(true);
    whole.mounted.rerender();
    expect(readsFor(whole.draftId)).toHaveLength(4);
    expect(whole.draft()?.wholeDraftAnnotations).toEqual([whole.phoneCard]);
  });

  it("installs the phone's head over a local copy typed in and undone before it was saved", async () => {
    const whole = await poolWholeDraftAtOne();
    const installed = whole.draft();
    if (installed === undefined) throw new Error("Missing whole draft");
    const store = useLandingDraftStore.getState();
    store.setDraftContent(whole.draftId, typedContent("Not kept"), null);
    store.setDraftContent(
      whole.draftId,
      installed.content,
      installed.selection,
    );
    expect(whole.draft()?.lastTouchedAt).toBeGreaterThan(
      whole.phoneHead.lastTouchedAt,
    );

    await whole.deliver(whole.phone, whole.phoneHead);
    await whole.expectPhoneInstalled(1);
  });

  it("keeps a local edit made after the copy was saved and settles the phone's head", async () => {
    const whole = await poolWholeDraftAtOne();
    useLandingDraftStore
      .getState()
      .setDraftContent(whole.draftId, typedContent("Kept edit"), null);

    await whole.deliver(whole.phone, whole.phoneHead);
    await vi.waitFor(() =>
      expect(cloudDraftHeadReading(whole.phone)).toBe(false),
    );
    expect(cloudDraftHeadSettled(whole.phone)).toBe(true);
    expect(whole.blobReads).toHaveLength(0);
    expect(whole.draft()?.content).toEqual(typedContent("Kept edit"));
  });

  it("installs the phone's head held by unsaved local changes once they are undone", async () => {
    const whole = await poolWholeDraftAtOne();
    const installed = whole.draft();
    if (installed === undefined) throw new Error("Missing whole draft");
    const store = useLandingDraftStore.getState();
    store.setDraftContent(whole.draftId, typedContent("Not kept"), null);

    await whole.deliver(whole.phone, whole.phoneHead);
    await vi.waitFor(() =>
      expect(cloudDraftHeadReading(whole.phone)).toBe(false),
    );
    expect(whole.blobReads).toHaveLength(0);
    expect(whole.draft()?.content).toEqual(typedContent("Not kept"));

    store.setDraftContent(
      whole.draftId,
      installed.content,
      installed.selection,
    );
    await whole.answer({ kind: "whole", record: whole.phoneHead });
    await whole.expectPhoneInstalled(1);
  });

  it("reads a pool head again when bytes it found unpublished are published again", async () => {
    const whole = await poolWholeDraftAtOne();
    await whole.list(whole.phone, { kind: "unpublished" });
    await vi.waitFor(() =>
      expect(cloudDraftHeadSettled(whole.phone)).toBe(true),
    );

    await whole.list(
      { ...whole.phone, publishedAt: 5 },
      { kind: "whole", record: whole.phoneHead },
    );
    await whole.expectPhoneInstalled(1);
  });

  it("reads each head once for two simultaneous mounts, installs the mirrors, and reads nothing for a mount rendered afterwards", async () => {
    directoryMock.chats = [row("draft-1"), row("draft-2"), row("draft-3")];

    mount();
    mount();

    await vi.waitFor(() => {
      expect(readMock.pending).toHaveLength(3);
    });
    // The second mount found every head claimed and read none of them.
    await nextTick();
    expect(readMock.pending.map((read) => read.chatId).toSorted()).toEqual([
      "draft-1",
      "draft-2",
      "draft-3",
    ]);
    for (const chat of directoryMock.chats) {
      expect(cloudDraftHeadReading(chat)).toBe(true);
    }

    resolveAll({ kind: "ok", record: HEAD });
    await vi.waitFor(() => {
      expect(landingIds()).toEqual(["draft-1", "draft-2", "draft-3"]);
    });
    for (const chat of directoryMock.chats) {
      expect(cloudDraftHeadSettled(chat)).toBe(true);
      expect(cloudDraftHeadReading(chat)).toBe(false);
    }

    // A third mount, after the mirrors are installed: the coordinator's
    // settled record answers, and that record is the only memory there is.
    mount();
    await nextTick();
    expect(readMock.pending).toHaveLength(3);
  });

  it("aborts only the desktop mount's in-flight transport and hands its queued heads to a surviving mount", async () => {
    setLandingDraftDesktopProjectionBridge({
      update: () => Promise.resolve(),
      flush: () => Promise.resolve(),
      dispose: () => undefined,
    });
    const heads = Array.from({ length: 12 }, (_, index) =>
      row(`desktop-abort-${index}`),
    );
    directoryMock.chats = heads;
    try {
      const first = mount();
      const second = mountOnSecondHost();
      const limit = CLOUD_DRAFT_READ_ADMISSION_LIMIT;
      await vi.waitFor(() => expect(readMock.pending).toHaveLength(limit));
      const abandoned = readMock.pending.slice();
      expect(
        abandoned.every(
          ({ client, signal }) =>
            client === CLIENT && signal?.aborted === false,
        ),
      ).toBe(true);

      first.unmount();
      await vi.waitFor(() => expect(readMock.pending).toHaveLength(limit * 2));
      expect(
        abandoned.every(
          ({ signal, settled }) => signal?.aborted === true && settled,
        ),
      ).toBe(true);
      expect(
        readMock.pending
          .slice(limit)
          .every(
            ({ client, signal }) =>
              client === SECOND_CLIENT && signal?.aborted === false,
          ),
      ).toBe(true);
      expect(readMock.maxOpen).toBe(limit);
      for (let index = 0; index < heads.length; index += 1) {
        await vi.waitFor(() => {
          expect(readMock.pending[limit + index]).toBeDefined();
        });
        readMock.pending[limit + index].resolve({ kind: "unpublished" });
      }
      await vi.waitFor(() =>
        expect(heads.every((head) => cloudDraftHeadSettled(head))).toBe(true),
      );
      second.unmount();
    } finally {
      cleanup();
      setLandingDraftDesktopProjectionBridge(null);
    }
  });

  it("settles heads that answer a terminal refusal, so a later mount reads nothing", async () => {
    directoryMock.chats = [row("draft-1"), row("draft-2"), row("draft-3")];

    mount();
    mount();
    await vi.waitFor(() => {
      expect(readMock.pending).toHaveLength(3);
    });

    resolveAll({ kind: "unpublished" });
    await vi.waitFor(() => {
      for (const chat of directoryMock.chats) {
        expect(cloudDraftHeadReading(chat)).toBe(false);
        expect(cloudDraftHeadSettled(chat)).toBe(true);
      }
    });
    expect(landingIds()).toEqual([]);

    mount();
    await nextTick();
    expect(readMock.pending).toHaveLength(3);
  });

  it("fences a head another mount is reading, and abandons the claim when the reading mount unmounts with nobody left to wake", async () => {
    const pendingRow = row("draft-4");
    directoryMock.chats = [pendingRow];

    const reader = mount();
    await vi.waitFor(() => {
      expect(readMock.pending).toHaveLength(1);
    });
    expect(cloudDraftHeadReading(pendingRow)).toBe(true);

    // A second mount skips the claimed head but still reserves its SWEEP
    // fence, at ITS directory's dispatch position (9, past the reader's 5):
    // no second read is issued, and a replica mirror of the row survives a
    // sweep of a snapshot dispatched before that position and is dropped by
    // one dispatched at it.
    directoryMock.fenceSeq = 5;
    const reserved = mount();
    await nextTick();
    reserved.unmount();
    directoryMock.fenceSeq = 9;
    const bystander = mount();
    await nextTick();
    expect(readMock.pending).toHaveLength(1);
    useLandingDraftStore.setState({
      drafts: [replicaMirror("draft-4")],
      activeDraftId: null,
    });
    expect(sweepAbsentCloudDraftMirrors(HOST_ID, new Map(), 8)).toEqual([]);
    expect(landingIds()).toEqual(["draft-4"]);
    expect(sweepAbsentCloudDraftMirrors(HOST_ID, new Map(), 9)).toEqual([
      "draft-4",
    ]);
    expect(landingIds()).toEqual([]);

    // The bystander never owned the claim, so it does not release it.
    bystander.unmount();
    expect(cloudDraftHeadReading(pendingRow)).toBe(true);

    reader.unmount();
    expect(cloudDraftHeadReading(pendingRow)).toBe(false);
    expect(cloudDraftHeadSettled(pendingRow)).toBe(false);
    // Nobody was listening, so nothing read it in the meantime.
    expect(readMock.pending).toHaveLength(1);

    // A read that lands after its mount went away installs nothing.
    resolveAll({ kind: "ok", record: HEAD });
    await afterInstalls();
    expect(landingIds()).toEqual([]);
    expect(cloudDraftHeadSettled(pendingRow)).toBe(false);

    // The released head is read again by the next mount.
    mount();
    await vi.waitFor(() => {
      expect(readMock.pending).toHaveLength(2);
    });
  });

  it("hands a head to the surviving mount when the mount reading it unmounts: one read from it, its claim standing, and the abandoned read installing nothing", async () => {
    const pendingRow = row("draft-5");
    directoryMock.chats = [pendingRow];

    const reader = mount();
    await vi.waitFor(() => {
      expect(readsFor("draft-5")).toHaveLength(1);
    });
    const abandonedRead = readsFor("draft-5")[0];
    mount();
    await nextTick();
    // The second mount skipped the head the first one holds.
    expect(readsFor("draft-5")).toHaveLength(1);
    expect(cloudDraftHeadReading(pendingRow)).toBe(true);

    reader.unmount();
    await flushMicrotasks();

    // The survivor read it at once, not at its next directory delivery: two
    // reads over the head's lifetime, and the claim is the survivor's.
    expect(readsFor("draft-5")).toHaveLength(2);
    expect(cloudDraftHeadReading(pendingRow)).toBe(true);
    await nextTick();
    expect(readsFor("draft-5")).toHaveLength(2);

    // The abandoned continuation resolves with a good head: it installs
    // nothing and does not disturb the survivor's claim.
    abandonedRead.resolve({ kind: "ok", record: HEAD });
    await afterInstalls();
    expect(landingIds()).toEqual([]);
    expect(cloudDraftHeadReading(pendingRow)).toBe(true);
    expect(cloudDraftHeadSettled(pendingRow)).toBe(true);

    // The survivor's own read decides the head.
    readsFor("draft-5")[1].resolve({ kind: "ok", record: HEAD });
    await vi.waitFor(() => {
      expect(landingIds()).toEqual(["draft-5"]);
    });
    expect(cloudDraftHeadReading(pendingRow)).toBe(false);
    expect(cloudDraftHeadSettled(pendingRow)).toBe(true);
    expect(readsFor("draft-5")).toHaveLength(2);
  });

  it("wakes every surviving mount that skipped the head but only one of them reads it", async () => {
    const pendingRow = row("draft-6");
    directoryMock.chats = [pendingRow];

    const reader = mount();
    await vi.waitFor(() => {
      expect(readsFor("draft-6")).toHaveLength(1);
    });
    mount();
    mount();
    await nextTick();
    expect(readsFor("draft-6")).toHaveLength(1);

    reader.unmount();
    await flushMicrotasks();

    // The first survivor claims the head; the second asks the guard again and
    // finds it held.
    expect(readsFor("draft-6")).toHaveLength(2);
    await nextTick();
    expect(readsFor("draft-6")).toHaveLength(2);
    expect(cloudDraftHeadReading(pendingRow)).toBe(true);
  });

  it("does not wake a surviving mount for a head the reading mount decided before it unmounted", async () => {
    const decidedRow = row("draft-7");
    directoryMock.chats = [decidedRow];

    const reader = mount();
    await vi.waitFor(() => {
      expect(readsFor("draft-7")).toHaveLength(1);
    });
    mount();
    await nextTick();
    readsFor("draft-7")[0].resolve({ kind: "unpublished" });
    await vi.waitFor(() => {
      expect(cloudDraftHeadSettled(decidedRow)).toBe(true);
    });

    reader.unmount();
    await nextTick();

    expect(readsFor("draft-7")).toHaveLength(1);
    expect(cloudDraftHeadSettled(decidedRow)).toBe(true);
  });

  it("hands a head to the surviving mount, bound to another host, when the reading mount gives up after every attempt: one read from the survivor through its own client, none more from the exhausted mount", async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    const failingRow = row("draft-8");
    directoryMock.chats = [failingRow];

    mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(readsOn(CLIENT, "draft-8")).toHaveLength(1);
    mountOnSecondHost();
    await vi.advanceTimersByTimeAsync(0);
    // The second mount skipped the head, and is still mounted throughout.
    expect(readsFor("draft-8")).toHaveLength(1);
    expect(readsOn(SECOND_CLIENT, "draft-8")).toHaveLength(0);

    // Attempt 0 fails; the retry is the reading mount's, at 2 s.
    readsFor("draft-8")[0].reject(new Error("read failed"));
    await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS);
    expect(readsOn(CLIENT, "draft-8")).toHaveLength(2);
    expect(readsOn(SECOND_CLIENT, "draft-8")).toHaveLength(0);
    expect(cloudDraftHeadReading(failingRow)).toBe(true);

    // Attempt 1 fails; the retry is at 4 s.
    readsFor("draft-8")[1].reject(new Error("read failed"));
    await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS * 2);
    expect(readsOn(CLIENT, "draft-8")).toHaveLength(3);
    expect(readsOn(SECOND_CLIENT, "draft-8")).toHaveLength(0);

    // Attempt 2 is the last: the mount gives up and abandons the claim, which
    // wakes the second mount. It reads the head now, through its own pipe; the
    // exhausted mount ignores its own wake and starts no fourth read.
    readsOn(CLIENT, "draft-8")[2].reject(new Error("read failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(headReadFailures(warnSpy)).toBe(1);
    expect(readsOn(SECOND_CLIENT, "draft-8")).toHaveLength(1);
    expect(readsOn(CLIENT, "draft-8")).toHaveLength(3);
    expect(cloudDraftHeadReading(failingRow)).toBe(true);
    await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS * 100);
    expect(readsOn(SECOND_CLIENT, "draft-8")).toHaveLength(1);
    expect(readsOn(CLIENT, "draft-8")).toHaveLength(3);

    // The survivor's read decides the head.
    readsOn(SECOND_CLIENT, "draft-8")[0].resolve({ kind: "ok", record: HEAD });
    await vi.waitFor(() => {
      expect(landingIds()).toEqual(["draft-8"]);
      expect(cloudDraftHeadReading(failingRow)).toBe(false);
      expect(cloudDraftHeadSettled(failingRow)).toBe(true);
    });
    expect(readsFor("draft-8")).toHaveLength(4);
  });

  it("gives the head back to nobody when the only mount gives up after every attempt: released, not settled, and a later mount asks again", async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    const failingRow = row("draft-9");
    directoryMock.chats = [failingRow];

    mount();
    await vi.advanceTimersByTimeAsync(0);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      readsFor("draft-9")[attempt].reject(new Error("read failed"));
      await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS * 2 ** attempt);
    }
    expect(readsFor("draft-9")).toHaveLength(3);

    readsFor("draft-9")[2].reject(new Error("read failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(cloudDraftHeadReading(failingRow)).toBe(false);
    expect(cloudDraftHeadSettled(failingRow)).toBe(false);
    expect(headReadFailures(warnSpy)).toBe(1);
    // Nobody else was listening, and the exhausted mount ignored its own wake.
    await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS * 100);
    expect(readsFor("draft-9")).toHaveLength(3);

    // Released, not settled: a later mount asks again.
    mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(readsFor("draft-9")).toHaveLength(4);
  });

  it("an ambiguous identity on mount A wakes nobody: B reads nothing now, and both mounts ask again at their next delivery", async () => {
    const ambiguousRow = row("draft-13");
    directoryMock.chats = [ambiguousRow];

    const a = mount();
    await vi.waitFor(() => {
      expect(readsOn(CLIENT, "draft-13")).toHaveLength(1);
    });
    const b = mountOnSecondHost();
    await nextTick();
    // B skipped the head A holds.
    expect(readsOn(SECOND_CLIENT, "draft-13")).toHaveLength(0);
    expect(cloudDraftHeadReading(ambiguousRow)).toBe(true);

    // A meets an ambiguous identity: the claim is given back silently, not
    // settled and not abandoned, so B is not woken into a read of the same
    // answer.
    readsOn(CLIENT, "draft-13")[0].resolve({
      kind: "ambiguous-identity",
      resolvedOwnerUserId: null,
    });
    await vi.waitFor(() => {
      expect(cloudDraftHeadReading(ambiguousRow)).toBe(false);
    });
    await flushMicrotasks();
    await nextTick();
    expect(cloudDraftHeadSettled(ambiguousRow)).toBe(false);
    expect(readsOn(SECOND_CLIENT, "draft-13")).toHaveLength(0);
    expect(readsOn(CLIENT, "draft-13")).toHaveLength(1);
    expect(readsFor("draft-13")).toHaveLength(1);
    expect(landingIds()).toEqual([]);

    // The next directory delivery re-runs both mounts. A's key went with the
    // claim, and B never held one, so each asks: the coordinator admits the
    // first to walk (A) and the other (B) finds the head claimed and skips.
    a.rerender();
    await vi.waitFor(() => {
      expect(readsOn(CLIENT, "draft-13")).toHaveLength(2);
    });
    b.rerender();
    await nextTick();
    expect(readsOn(SECOND_CLIENT, "draft-13")).toHaveLength(0);
    expect(cloudDraftHeadReading(ambiguousRow)).toBe(true);

    // The same answer again, and the following delivery reaches B first: B
    // reads and A, which reads the head again only when it is free, skips.
    readsOn(CLIENT, "draft-13")[1].resolve({
      kind: "ambiguous-identity",
      resolvedOwnerUserId: null,
    });
    await vi.waitFor(() => {
      expect(cloudDraftHeadReading(ambiguousRow)).toBe(false);
    });
    await flushMicrotasks();
    expect(readsFor("draft-13")).toHaveLength(2);
    b.rerender();
    await vi.waitFor(() => {
      expect(readsOn(SECOND_CLIENT, "draft-13")).toHaveLength(1);
    });
    a.rerender();
    await nextTick();
    expect(readsOn(CLIENT, "draft-13")).toHaveLength(2);
    expect(readsFor("draft-13")).toHaveLength(3);
    // B's read is the one in flight; given back like A's, never settled.
    expect(cloudDraftHeadReading(ambiguousRow)).toBe(true);
    readsOn(SECOND_CLIENT, "draft-13")[0].resolve({
      kind: "ambiguous-identity",
      resolvedOwnerUserId: null,
    });
    await vi.waitFor(() => {
      expect(cloudDraftHeadReading(ambiguousRow)).toBe(false);
    });
    await flushMicrotasks();
    await nextTick();
    expect(readsFor("draft-13")).toHaveLength(3);
    expect(cloudDraftHeadSettled(ambiguousRow)).toBe(false);
    expect(landingIds()).toEqual([]);
  });

  it("a mount that exhausted a head takes it back when the mount that took it over is torn down", async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    const contestedRow = row("draft-15");
    directoryMock.chats = [contestedRow];

    mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(readsOn(CLIENT, "draft-15")).toHaveLength(1);
    const takeover = mountOnSecondHost();
    await vi.advanceTimersByTimeAsync(0);
    expect(readsOn(SECOND_CLIENT, "draft-15")).toHaveLength(0);

    // A's three attempts all fail.
    readsOn(CLIENT, "draft-15")[0].reject(new Error("read failed"));
    await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS);
    readsOn(CLIENT, "draft-15")[1].reject(new Error("read failed"));
    await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS * 2);
    expect(readsOn(CLIENT, "draft-15")).toHaveLength(3);
    readsOn(CLIENT, "draft-15")[2].reject(new Error("read failed"));
    await vi.advanceTimersByTimeAsync(0);

    // A abandoned with `exhausted`: B takes the head over, its read held
    // pending, and A ignores its own wake.
    expect(headReadFailures(warnSpy)).toBe(1);
    expect(readsOn(SECOND_CLIENT, "draft-15")).toHaveLength(1);
    expect(readsOn(CLIENT, "draft-15")).toHaveLength(3);
    expect(cloudDraftHeadReading(contestedRow)).toBe(true);

    // B is torn down with its read undecided: its teardown abandons with
    // `released`, which A takes. Exactly one new read, on A's own client.
    takeover.unmount();
    await vi.advanceTimersByTimeAsync(0);
    expect(readsOn(CLIENT, "draft-15")).toHaveLength(4);
    expect(readsOn(SECOND_CLIENT, "draft-15")).toHaveLength(1);
    expect(cloudDraftHeadReading(contestedRow)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(readsOn(CLIENT, "draft-15")).toHaveLength(4);

    // A's reads fail again: it exhausts again, and nobody is left to wake into
    // a read (B is gone; A ignores its own exhaustion).
    readsOn(CLIENT, "draft-15")[3].reject(new Error("read failed"));
    await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS);
    readsOn(CLIENT, "draft-15")[4].reject(new Error("read failed"));
    await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS * 2);
    expect(readsOn(CLIENT, "draft-15")).toHaveLength(6);
    readsOn(CLIENT, "draft-15")[5].reject(new Error("read failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(headReadFailures(warnSpy)).toBe(2);
    expect(cloudDraftHeadReading(contestedRow)).toBe(false);
    expect(cloudDraftHeadSettled(contestedRow)).toBe(false);
    await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS * 100);
    expect(readsOn(CLIENT, "draft-15")).toHaveLength(6);
    expect(readsOn(SECOND_CLIENT, "draft-15")).toHaveLength(1);
    expect(landingIds()).toEqual([]);
  });

  it("two mounts re-run by one delivery with reads in flight resolve each head once, not once per mount", async () => {
    const heads = [row("draft-10"), row("draft-11"), row("draft-12")];
    directoryMock.chats = heads;

    // Two mounts of one host in ONE component, so one directory delivery
    // re-runs both in a single React commit: every cleanup runs before any
    // setup, which is the order a refetch that moves the fence sequence gives
    // every mounted tab.
    const view = renderHook(() => {
      useCloudDraftsIngest(CLIENT as never, HOST_ID);
      useCloudDraftsIngest(CLIENT as never, HOST_ID);
    });
    await vi.waitFor(() => {
      expect(readMock.pending).toHaveLength(heads.length);
    });
    await nextTick();
    // The first mount read every head; the second found each one claimed. None
    // of the reads has been answered.
    expect(readMock.pending).toHaveLength(heads.length);
    for (const head of heads) {
      expect(readsFor(head.identity.chatId)).toHaveLength(1);
      expect(cloudDraftHeadReading(head)).toBe(true);
    }

    // One delivery: a new array with the same rows, both mounts re-run in one
    // commit.
    directoryMock.chats = [...heads];
    act(() => {
      view.rerender();
    });
    await flushMicrotasks();
    await nextTick();

    // The torn-down reads are still on the wire, so they keep their
    // admission slots. A fresh read starts only in a slot those leave.
    const freshWhileAbandoned = Math.max(
      0,
      CLOUD_DRAFT_READ_ADMISSION_LIMIT - heads.length,
    );
    expect(readMock.pending).toHaveLength(heads.length + freshWhileAbandoned);

    // Settling the abandoned reads installs nothing and frees the slots.
    // Each head is then read once more, never once more per mount.
    for (const head of heads) {
      readsFor(head.identity.chatId)[0].resolve({ kind: "ok", record: HEAD });
    }
    await flushMicrotasks();
    await nextTick();
    for (const head of heads) {
      expect(readsFor(head.identity.chatId)).toHaveLength(2);
      expect(cloudDraftHeadReading(head)).toBe(true);
    }

    // The fresh reads decide the heads; the abandoned ones install nothing
    // and add no read.
    await afterInstalls();
    expect(landingIds()).toEqual([]);
    for (const head of heads) {
      readsFor(head.identity.chatId)[1].resolve({ kind: "ok", record: HEAD });
    }
    await vi.waitFor(() => {
      expect(landingIds()).toEqual(["draft-10", "draft-11", "draft-12"]);
    });
    expect(readMock.pending).toHaveLength(heads.length * 2);
  });

  it("the mount that ingested a head reads it again when its mirror leaves the store outside the sweep, and restores the mirror", async () => {
    const listed = row("draft-20");
    directoryMock.chats = [listed];

    // ONE long-lived mount: it reads the head itself, so it is the mount
    // that once held the head, not one that skipped a head another mount
    // settled.
    const view = mount();
    await vi.waitFor(() => {
      expect(readsFor("draft-20")).toHaveLength(1);
    });
    readsFor("draft-20")[0].resolve({ kind: "ok", record: HEAD });
    await vi.waitFor(() => {
      expect(landingIds()).toEqual(["draft-20"]);
    });
    expect(cloudDraftHeadSettled(listed)).toBe(true);

    // The mirror leaves the store outside the absence sweep, as a delete
    // route removes it. The coordinator notices the absence and forgets the
    // head.
    useLandingDraftStore.setState({
      drafts: useLandingDraftStore
        .getState()
        .drafts.filter((draft) => draft.id !== "draft-20"),
    });
    expect(landingIds()).toEqual([]);

    // A new delivery of the SAME row at the same publication time.
    directoryMock.chats = [row("draft-20")];
    view.rerender();

    // The mount reads the head again: its own earlier read is no vote.
    await vi.waitFor(() => {
      expect(readsFor("draft-20")).toHaveLength(2);
    });
    expect(landingIds()).toEqual([]);
    readsFor("draft-20")[1].resolve({ kind: "ok", record: HEAD });
    await vi.waitFor(() => {
      expect(landingIds()).toEqual(["draft-20"]);
    });
    expect(cloudDraftHeadSettled(directoryMock.chats[0])).toBe(true);
  });

  it("admits at most four head reads across two mounts for 400 heads, including retries, and settles every head", async () => {
    vi.useFakeTimers();
    const heads = Array.from({ length: 400 }, (_, index) =>
      row(`draft-${String(index)}`),
    );
    directoryMock.chats = heads;
    // One component, two mounts. A later delivery re-runs both: the first
    // mount's in-flight reads are abandoned but stay on the wire.
    const view = renderHook(() => {
      useCloudDraftsIngest(CLIENT as never, HOST_ID);
      useCloudDraftsIngest(SECOND_CLIENT as never, SECOND_HOST_ID);
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(readMock.open).toBe(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    expect(readMock.pending).toHaveLength(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    const abandoned = readMock.pending.slice();

    // The abandoned reads still hold their slots, so the remount's walk
    // cannot start a fifth resolve.
    directoryMock.chats = heads.map((head) => ({ ...head }));
    act(() => {
      view.rerender();
    });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(0);
    expect(readMock.open).toBe(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    expect(readMock.pending).toHaveLength(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    expect(readMock.maxOpen).toBeLessThanOrEqual(
      CLOUD_DRAFT_READ_ADMISSION_LIMIT,
    );

    for (const read of abandoned) {
      read.resolve({ kind: "ok", record: HEAD });
    }
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(0);
    expect(readMock.open).toBeLessThanOrEqual(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    expect(landingIds()).toEqual([]);

    // The slot is released when the read settles, then the retry waits 2s
    // without one. Other heads take the freed slots; the retry does not
    // start a fifth call while those are in flight.
    const failed = readMock.pending.filter((read) => !abandoned.includes(read));
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.length).toBeLessThanOrEqual(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    const failedIds = new Set(failed.map((read) => read.chatId));
    // The abandoned wave already read these same heads, so the count here is
    // that read plus the one just admitted. A retry must not add another
    // during the 2s wait, and it must not hold a slot while it waits.
    const readsAtFailure = new Map(
      [...failedIds].map(
        (chatId) => [chatId, readsFor(chatId).length] as const,
      ),
    );
    for (const read of failed) read.reject(new Error("read failed"));
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(0);
    expect(readMock.open).toBeLessThanOrEqual(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    for (const [chatId, count] of readsAtFailure) {
      expect(readsFor(chatId)).toHaveLength(count);
    }
    await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS - 1);
    for (const [chatId, count] of readsAtFailure) {
      expect(readsFor(chatId)).toHaveLength(count);
    }
    expect(readMock.open).toBeLessThanOrEqual(CLOUD_DRAFT_READ_ADMISSION_LIMIT);

    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(readMock.open).toBeLessThanOrEqual(CLOUD_DRAFT_READ_ADMISSION_LIMIT);

    for (
      let step = 0;
      step < 900 && landingIds().length < heads.length;
      step += 1
    ) {
      expect(readMock.open).toBeLessThanOrEqual(
        CLOUD_DRAFT_READ_ADMISSION_LIMIT,
      );
      const wave = readMock.pending.filter((read) => !read.settled);
      if (wave.length === 0) {
        // Nothing is on the wire. A retry, if one is due, starts when its
        // wait ends and a slot is free. Advancing the backoff also fires a
        // landing-apply window that was already scheduled.
        await vi.advanceTimersByTimeAsync(HEAD_READ_RETRY_BASE_MS);
        continue;
      }
      for (const read of wave) read.resolve({ kind: "ok", record: HEAD });
      // The install waits one 16ms landing-apply window. Advancing that
      // window runs it; awaiting the apply promise first would deadlock
      // under fake timers, because that promise is the window's timer.
      await vi.advanceTimersByTimeAsync(LANDING_APPLY_WINDOW_MS);
    }

    expect(readMock.maxOpen).toBeLessThanOrEqual(
      CLOUD_DRAFT_READ_ADMISSION_LIMIT,
    );
    expect(new Set(landingIds()).size).toBe(heads.length);
    for (const head of heads) {
      expect(cloudDraftHeadSettled(head)).toBe(true);
    }
  }, 60_000);

  it("never reads a head superseded while it was queued, and drops a queued read when the account scope ends", async () => {
    const fillers = ["draft-s0", "draft-s1", "draft-s2", "draft-s3"].map(
      (chatId) => row(chatId),
    );
    const queuedId = "draft-queued";
    const oldHead = "c".repeat(64);
    const newHead = "d".repeat(64);
    const queued = rowAt(queuedId, oldHead, 1);
    directoryMock.chats = [...fillers, queued];

    mount();
    await vi.waitFor(() => {
      expect(readMock.open).toBe(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    });
    expect(readsFor(queuedId)).toHaveLength(0);
    expect(cloudDraftHeadReading(queued)).toBe(true);

    // A second mount lists a newer head of the same row. Claiming that head
    // cancels the queued read of the older one, which never reaches the wire.
    const newer = rowAt(queuedId, newHead, 2);
    directoryMock.chats = [...fillers, newer];
    mountOnSecondHost();
    await flushMicrotasks();
    await nextTick();
    expect(readsOn(CLIENT, queuedId)).toHaveLength(0);
    expect(readsFor(queuedId)).toHaveLength(0);
    expect(cloudDraftHeadReading(queued)).toBe(false);
    expect(cloudDraftHeadReading(newer)).toBe(true);

    const released = readMock.pending[0];
    released.resolve({ kind: "ok", record: HEAD });
    await flushMicrotasks();
    await nextTick();
    expect(readsOn(CLIENT, queuedId)).toHaveLength(0);
    expect(readsOn(SECOND_CLIENT, queuedId)).toHaveLength(1);
    expect(readMock.open).toBeLessThanOrEqual(CLOUD_DRAFT_READ_ADMISSION_LIMIT);

    cleanup();
    readMock.pending.length = 0;
    readMock.open = 0;
    resetDraftMirrorCoordinatorForTests();
    directoryMock.chats = [];

    // Phone path: no desktop projection, so the account subscriber drops the
    // queue directly. The mount is still current, and the claim it still owns
    // is abandoned rather than left "reading".
    useAuthStore.setState({
      contextMetadata: { userId: "user-a", username: "a" },
    });
    const accountFillers = ["draft-a0", "draft-a1", "draft-a2", "draft-a3"].map(
      (chatId) => row(chatId),
    );
    const accountQueued = row("draft-account-queued");
    directoryMock.chats = [...accountFillers, accountQueued];
    mount();
    await vi.waitFor(() => {
      expect(readMock.open).toBe(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    });
    expect(readsFor(accountQueued.identity.chatId)).toHaveLength(0);
    expect(cloudDraftHeadReading(accountQueued)).toBe(true);

    useAuthStore.setState({
      contextMetadata: { userId: "user-b", username: "b" },
    });
    await flushMicrotasks();
    await nextTick();

    // The cancel continuation abandons the claim. This mount is still
    // current (a phone account change does not abort the effect), and it
    // must not claim the head again. The queued read never starts, and the
    // row does not stay "reading".
    expect(readsFor(accountQueued.identity.chatId)).toHaveLength(0);
    expect(cloudDraftHeadReading(accountQueued)).toBe(false);
    expect(readMock.open).toBe(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    for (const filler of accountFillers) {
      expect(cloudDraftHeadReading(filler)).toBe(true);
    }
  });

  it("does not dispatch a phone read granted just before its mount unmounts", async () => {
    const held = Array.from(
      { length: CLOUD_DRAFT_READ_ADMISSION_LIMIT },
      (_, index) => {
        const turn = claimCloudDraftTurn({
          chatId: `held-${index}`,
          identityKey: `held-${index}`,
          headSha256: "head",
          isFocused: undefined,
          isCurrent: () => true,
        });
        if (turn === null || turn.status !== "go") {
          throw new Error("missing slot");
        }
        return turn;
      },
    );
    directoryMock.chats = [row("stale-after-grant")];
    const stale = mount();
    expect(cloudDraftHeadReading(row("stale-after-grant"))).toBe(true);
    directoryMock.chats = [row("current-after-grant")];
    mountOnSecondHost();
    const firstTurn = held.at(0);
    if (firstTurn === undefined) throw new Error("missing first slot");
    act(() => {
      firstTurn.release();
      stale.unmount();
    });
    await vi.waitFor(() => {
      expect(readsOn(SECOND_CLIENT, "current-after-grant")).toHaveLength(1);
    });
    expect(readsFor("stale-after-grant")).toHaveLength(0);
    expect(readMock.open).toBe(1);
    for (const turn of held) turn.release();
  });

  it("uses current focus when admitting queued reads without preempting in-flight work", async () => {
    const heads = Array.from({ length: 404 }, (_, index) =>
      row(`draft-fg-${String(index)}`),
    );
    directoryMock.chats = heads;
    useLandingDraftStore.setState({ activeDraftId: "draft-fg-50" });
    mount();
    await vi.waitFor(() => {
      expect(readMock.open).toBe(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    });
    const inFlight = readMock.pending.slice();
    expect(inFlight.map((read) => read.chatId)).toEqual([
      "draft-fg-0",
      "draft-fg-1",
      "draft-fg-2",
      "draft-fg-3",
    ]);
    expect(readsFor("draft-fg-50")).toHaveLength(0);
    expect(readsFor("draft-fg-80")).toHaveLength(0);

    useLandingDraftStore.setState({ activeDraftId: "draft-fg-80" });
    await nextTick();
    // The four calls already on the wire stay there.
    expect(readMock.pending.slice(0, 4)).toEqual(inFlight);
    expect(readMock.open).toBe(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
    expect(readsFor("draft-fg-50")).toHaveLength(0);

    inFlight[0].resolve({ kind: "ok", record: HEAD });
    await flushMicrotasks();
    await nextTick();
    expect(readsFor("draft-fg-80")).toHaveLength(1);
    expect(readsFor("draft-fg-50")).toHaveLength(0);
    expect(readsFor("draft-fg-4")).toHaveLength(0);
    expect(readMock.pending[1]).toBe(inFlight[1]);
    expect(readMock.pending[2]).toBe(inFlight[2]);
    expect(readMock.pending[3]).toBe(inFlight[3]);
    expect(readMock.open).toBe(CLOUD_DRAFT_READ_ADMISSION_LIMIT);

    // Once focus leaves, older queued background work gets its turn.
    useLandingDraftStore.setState({ activeDraftId: null });
    inFlight[1].resolve({ kind: "ok", record: HEAD });
    await flushMicrotasks();
    await nextTick();
    expect(readsFor("draft-fg-4")).toHaveLength(1);
    expect(readsFor("draft-fg-50")).toHaveLength(0);
    expect(readMock.pending[2]).toBe(inFlight[2]);
    expect(readMock.pending[3]).toBe(inFlight[3]);
    expect(readMock.open).toBeLessThanOrEqual(CLOUD_DRAFT_READ_ADMISSION_LIMIT);
  });
});
