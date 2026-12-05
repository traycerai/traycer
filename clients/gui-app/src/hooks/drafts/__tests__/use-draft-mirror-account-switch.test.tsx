import "fake-indexeddb/auto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  draftsUpsertRequestSchema,
  hostRpcRegistry,
  type DraftDocument,
} from "@traycer/protocol/host";
import type { DraftHeadReaderRecord } from "@traycer/protocol/persistence/draft/schemas";
import { DRAFT_HEAD_DIALECT } from "@traycer/protocol/persistence/draft/version";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type {
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import { RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS } from "@/lib/drafts/draft-capability";
import { remoteAwareOwnerIdentity } from "@/lib/host/transport-key";

const host = mockLocalHostEntry;
const separateHost = { ...host, hostId: "incoming-account-host" };
const previous = "account-before";
const incoming = "account-after";

function content(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function hostDraft(id: string): Extract<DraftDocument, { kind: "landing" }> {
  return {
    draftId: id,
    kind: "landing",
    target: { epicId: null, chatId: null, blockId: null },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: host.hostId,
    origin: "own",
    adoption: { state: "adopted", hostId: host.hostId },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: content(id),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function savedDraft(id: string, mirrored: boolean, edited: boolean) {
  return {
    id,
    content: content(id),
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    workspace: null,
    closed: false,
    ...(mirrored ? { mirrorHostId: host.hostId } : {}),
    ...(edited ? { localContentEdit: true as const } : {}),
  };
}

const saved = [
  savedDraft("outgoing-clean", true, false),
  savedDraft("outgoing-dirty", true, true),
  savedDraft("device-draft", false, false),
];

const closeWindows: Array<() => void> = [];
let windowFileDirectory: string | null = null;

afterEach(async () => {
  for (const close of closeWindows.splice(0)) close();
  vi.doUnmock("@/hooks/host/use-host-client-for-host-id");
  vi.doUnmock("@/hooks/host/use-host-stream-client-for");
  vi.doUnmock("@/hooks/host/use-host-supports-method");
  vi.doUnmock("@/hooks/host/use-reactive-host-readiness");
  vi.doUnmock("@/lib/host/stream-auth-revalidator");
  vi.doUnmock("@/hooks/drafts/use-cloud-drafts-directory");
  vi.doUnmock("@/lib/drafts/cloud-draft-reader");
  window.localStorage.clear();
  vi.resetModules();
  if (windowFileDirectory !== null) {
    await rm(windowFileDirectory, { recursive: true, force: true });
    windowFileDirectory = null;
  }
});

async function savedWindowFile() {
  const { DesktopStateStore } =
    await import("../../../../../desktop/src/electron-main/windows/desktop-state-store");
  const { PerWindowState } =
    await import("../../../../../desktop/src/electron-main/windows/per-window-state");
  windowFileDirectory = await mkdtemp(join(tmpdir(), "traycer-mirror-switch-"));
  const filePath = join(windowFileDirectory, "desktop-windows.json");
  const logger = { warn: vi.fn(), error: vi.fn() };
  const readWindows = async () => {
    const disk = new DesktopStateStore({ filePath, logger });
    await disk.load();
    return new PerWindowState(disk);
  };
  const windows = await readWindows();
  for (const id of ["first", "second"]) {
    await windows.update(id, {
      landingDraftEdits: saved.map((draft) => ({
        kind: "create",
        draft,
        clearRevision: 0,
      })),
    });
  }
  return { windows, readWindows };
}

const savedProjection = {
  landingDrafts: saved,
  activeLandingDraftId: null,
  epicTabs: [],
  activeTabId: null,
  canvasByTabId: {},
};

function distinctListing(owner: string | null): DraftDocument[] {
  return [hostDraft(owner === previous ? "outgoing-clean" : "incoming-clean")];
}

const acknowledgedProjection = { update: () => Promise.resolve(true) };

async function openWindow(
  accountId: string,
  projection: DesktopPerWindowSnapshot,
  listing: (
    account: string | null,
  ) => DraftDocument[] | Promise<DraftDocument[]>,
  projectionTarget: {
    update: (patch: DesktopPerWindowStatePatch) => Promise<unknown>;
  } | null,
) {
  // Each desktop renderer has its own store and session registry. Drive only
  // the transport selection seam, where a committed render can still receive
  // its prior binding even after the unary context has moved.
  vi.resetModules();
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {},
  });
  let selectedHost = host;
  const rerenderCloud: Array<() => void> = [];
  const spine = new HostClient({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) =>
      [host, separateHost].find((entry) => entry.hostId === id) ?? null,
    messenger,
  });
  const client = spine.createRequester(host);
  const separateClient = spine.createRequester(separateHost);
  const selectedClient = () =>
    selectedHost === host ? client : separateClient;
  const { callerVersion } = RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS;
  messenger.setHandlerAtVersion("drafts.list", callerVersion, async () => ({
    drafts: await listing(client.getRequestContextUserId()),
    tombstones: [],
    snapshotSeq: 1,
  }));
  const oldWrite = Promise.withResolvers<void>();
  messenger.setHandlerAtVersion(
    "drafts.upsert",
    callerVersion,
    async ({ draft }) => {
      const owner = client.getRequestContextUserId();
      if (owner === previous) await oldWrite.promise;
      if (draft.kind !== "landing") throw new Error("Expected a landing draft");
      return {
        draft: {
          ...hostDraft(draft.draftId),
          ...draft,
          revision: owner === previous ? 90 : 2,
        },
      };
    },
  );

  let binding: HostStreamClientBinding;
  const selectTransport = (owner: string) => {
    const transport = new FakeStreamClient(true);
    binding = {
      client: transport,
      transportKey: remoteAwareOwnerIdentity(selectedHost, owner),
      pin: () => undefined,
      unpin: () => undefined,
    };
    return transport;
  };
  const transport = selectTransport(accountId);
  const selectAccount = (owner: string) => {
    spine.setRequestContext(
      createRequestContextFixture({
        identity: { userId: owner, username: owner, providerHandle: null },
        origin: "renderer",
      }),
    );
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: owner, username: owner },
    });
  };
  selectAccount(accountId);
  vi.doMock("@/hooks/host/use-host-client-for-host-id", () => ({
    useHostClientForHostId: selectedClient,
    useHostDirectoryEntryForHostId: () => selectedHost,
  }));
  vi.doMock("@/hooks/host/use-host-stream-client-for", () => ({
    useHostStreamClientBindingFor: () => binding,
  }));
  vi.doMock("@/hooks/host/use-host-supports-method", () => ({
    useHostMethodSupport: () => true,
  }));
  vi.doMock("@/hooks/host/use-reactive-host-readiness", () => ({
    useReactiveHostReadiness: () => ({ isReady: true }),
  }));
  vi.doMock("@/lib/host/stream-auth-revalidator", () => ({
    useStreamAuthRevalidator: () => null,
  }));
  const { useDraftMirrorForHost } =
    await import("@/hooks/drafts/use-draft-mirror-for-host");
  const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
  const {
    LANDING_DRAFT_PERSIST_KEY,
    applyLandingDraftDesktopProjection,
    resetLandingDraftsForTests,
    setLandingDraftDesktopProjectionBridge,
    useLandingDraftStore,
  } = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const { draftRuntimeRegistry } =
    await import("@/stores/home/draft-runtime-registry");
  resetLandingDraftsForTests();
  const bridge =
    projectionTarget === null
      ? null
      : createDesktopPerWindowProjectionBridge(projectionTarget);
  setLandingDraftDesktopProjectionBridge(bridge);
  applyLandingDraftDesktopProjection(projection);
  mirror.bindLandingAdoptionHost(host.hostId);
  const view = renderHook(() => {
    useDraftMirrorForHost(selectedHost.hostId);
    useDraftMirrorForHost(selectedHost.hostId);
  });
  const attachTransport = (account: string) => {
    const next = selectTransport(account);
    view.rerender();
    for (const rerender of rerenderCloud) rerender();
    return next;
  };
  closeWindows.push(() => {
    oldWrite.resolve();
    view.unmount();
    draftRuntimeRegistry.resetForTesting();
    bridge?.dispose();
    mirror.resetDraftMirrorCoordinatorForTests();
    spine.dispose();
  });
  const writes = () =>
    messenger.calls
      .filter(({ method }) => method === "drafts.upsert")
      .map(({ params, authority }) => ({
        draft: draftsUpsertRequestSchema.parse(params).draft,
        owner: authority.bearer.identity.userId,
      }));
  const rows = () =>
    useLandingDraftStore
      .getState()
      .drafts.map(({ id, content: body, hostRevision }) => ({
        id,
        body,
        hostRevision,
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
  const roundTripAccount = () => {
    selectAccount(incoming);
    selectAccount(previous);
  };
  return {
    oldWrite,
    rows,
    writes,
    transport,
    flushProjection: () => bridge?.flush() ?? Promise.resolve(),
    authorDraft: (id: string, text: string) => {
      const drafts = useLandingDraftStore.getState();
      drafts.createDraftWithId(id, null);
      drafts.setDraftContent(id, content(text), null);
    },
    activateDraft: (id: string) =>
      useLandingDraftStore.getState().setActiveDraft(id),
    storedBrowserDrafts: () =>
      window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY),
    moveCaret: () =>
      useLandingDraftStore
        .getState()
        .setDraftSelection("outgoing-clean", { from: 2, to: 2 }),
    forkReplica: () =>
      useLandingDraftStore.getState().forkDraft("outgoing-clean", "local-fork"),
    queueForkEdit: () => {
      const runtime = draftRuntimeRegistry.getOrHydrate("local-fork");
      if (runtime === null) throw new Error("The fork has no editor runtime");
      runtime.setSnapshot(content("my edit"), { from: 2, to: 2 });
    },
    switchAccount: () => act(() => selectAccount(incoming)),
    switchBack: () => act(() => selectAccount(previous)),
    mountCloudIngest: async (
      summary: CloudChatSummary,
      read: () => Promise<{ kind: "ok"; record: DraftHeadReaderRecord }>,
      incomingSummary: CloudChatSummary | null,
      throughPreviousHost: boolean,
    ) => {
      const viewerDirectory = {
        visible: true,
        settled: true,
        scopeId: summary.identity.taskId,
        chats: [summary],
        snapshotIngestSeq: () => mirror.cloudDraftIngestSeq(),
      };
      let otherDirectory = {
        ...viewerDirectory,
        settled: !throughPreviousHost,
        chats: incomingSummary === null ? [] : [incomingSummary],
      };
      vi.doMock("@/hooks/drafts/use-cloud-drafts-directory", () => ({
        useCloudDraftsDirectory: () =>
          useAuthStore((state) => state.contextMetadata?.userId) === previous
            ? viewerDirectory
            : otherDirectory,
      }));
      vi.doMock("@/lib/drafts/cloud-draft-reader", () => ({
        readCloudDraft: read,
      }));
      const { useCloudDraftsIngest } =
        await import("@/hooks/drafts/use-cloud-drafts-ingest");
      const cloud = renderHook(() =>
        useCloudDraftsIngest(
          throughPreviousHost ? client : selectedClient(),
          throughPreviousHost ? host.hostId : selectedHost.hostId,
        ),
      );
      rerenderCloud.push(() => cloud.rerender());
      closeWindows.unshift(() => cloud.unmount());
      return () => {
        otherDirectory = { ...otherDirectory, settled: true };
        cloud.rerender();
      };
    },
    readyIncomingPeer: async (scopeId: string) => {
      const peerMessenger = new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => crypto.randomUUID(),
        handlers: {},
      });
      const peer = new HostClient({
        registry: hostRpcRegistry,
        invalidator: { invalidateHostScope: () => undefined },
        findHostById: (id) => (id === host.hostId ? host : null),
        messenger: peerMessenger,
      });
      peer.setRequestContext(
        createRequestContextFixture({
          identity: {
            userId: incoming,
            username: incoming,
            providerHandle: null,
          },
          origin: "renderer",
        }),
      );
      peerMessenger.setHandlerAtVersion("drafts.list", callerVersion, () => ({
        drafts: [],
        tombstones: [],
        snapshotSeq: 1,
        scopeId,
      }));
      const streamClient = new FakeStreamClient(true);
      const release = mirror.holdDraftMirrorSession({
        client: peer.createRequester(host),
        streamClient,
        hostId: host.hostId,
        timing: undefined,
      });
      closeWindows.unshift(() => {
        release();
        peer.dispose();
      });
      await waitFor(() => expect(streamClient.sessions).toHaveLength(1));
      expect(mirror.draftsCloudScopeId(host.hostId)).toBe(scopeId);
    },
    cloudHeadReading: mirror.cloudDraftHeadReading,
    roundTripAccount: () => act(roundTripAccount),
    finishOldFrameAfterRoundTrip: () =>
      act(async () => {
        transport.sessions[0]?.emit(
          {
            kind: "upsert",
            hasBinaryPayload: false,
            storeSeq: 2,
            draftId: "stale-frame",
            revision: 1,
            draft: hostDraft("stale-frame"),
          },
          null,
        );
        await Promise.resolve();
        const queued = mirror.settleLandingAppliesForTests();
        roundTripAccount();
        await queued;
      }),
    finishAbandonedCloudHead: (
      summary: CloudChatSummary,
      document: DraftDocument,
    ) =>
      act(async () => {
        const readIsCurrent = mirror.captureDraftMirrorApplyLifetime();
        mirror.beginCloudDraftHeadRead(summary);
        const install = mirror.ingestCloudDraftSummary({
          hostId: host.hostId,
          summary,
          document,
          readIsCurrent,
        });
        await Promise.resolve();
        selectAccount(incoming);
        mirror.abandonCloudDraftHeadRead(summary, "released");
        selectAccount(previous);
        await install;
        expect(mirror.cloudDraftHeadSettled(summary)).toBe(false);
      }),
    mountInventory: async () => {
      const { useDraftInventory } =
        await import("@/hooks/drafts/use-draft-inventory");
      const inventory = renderHook(() =>
        useDraftInventory({ surface: "landing", activeDraftId: null }, "all"),
      );
      closeWindows.unshift(() => inventory.unmount());
      return () =>
        inventory.result.current.flatMap((row) =>
          row.kind === "landing" ? [row.id] : [],
        );
    },
    attachTransport,
    attachSeparateHost: () => {
      selectedHost = separateHost;
      mirror.bindLandingAdoptionHost(separateHost.hostId);
      return attachTransport(incoming);
    },
    destructiveCalls: () =>
      messenger.calls.filter(
        ({ method }) =>
          method === "drafts.delete" || method === "drafts.retract",
      ),
    listedAccounts: () =>
      messenger.calls
        .filter(({ method }) => method === "drafts.list")
        .map(({ authority }) => authority.bearer.identity.userId),
  };
}

it("lists the incoming account in both windows and converges to its relaunch view", async () => {
  const { windows: savedWindows, readWindows } = await savedWindowFile();
  const restarted = await readWindows();
  const relaunch = await openWindow(
    incoming,
    restarted.landingProjection("first"),
    distinctListing,
    acknowledgedProjection,
  );
  await waitFor(() =>
    expect(relaunch.rows()).toEqual([
      { id: "device-draft", body: content("device-draft"), hostRevision: 0 },
      {
        id: "incoming-clean",
        body: content("incoming-clean"),
        hostRevision: 1,
      },
      {
        id: "outgoing-dirty",
        body: content("outgoing-dirty"),
        hostRevision: 2,
      },
    ]),
  );
  const expected = relaunch.rows();

  const first = await openWindow(
    previous,
    savedWindows.landingProjection("first"),
    distinctListing,
    acknowledgedProjection,
  );
  const second = await openWindow(
    previous,
    savedWindows.landingProjection("second"),
    distinctListing,
    acknowledgedProjection,
  );
  const windows = [first, second];
  for (const renderer of windows) {
    await waitFor(() => expect(renderer.writes()).toHaveLength(1));
    expect(renderer.listedAccounts()).toEqual([previous]);
    expect(renderer.transport.sessions).toHaveLength(1);
  }

  for (const renderer of windows) renderer.switchAccount();
  for (const renderer of windows) {
    expect(renderer.transport.isClosed()).toBe(false);
    expect(renderer.transport.sessions.map(({ closed }) => closed)).toEqual([
      true,
    ]);
    expect(renderer.listedAccounts()).toEqual([previous]);
    const incomingTransport = renderer.attachTransport(incoming);
    await waitFor(() => expect(incomingTransport.sessions).toHaveLength(1));
    await waitFor(() => expect(renderer.rows()).toEqual(expected));
    expect(renderer.listedAccounts()).toEqual([previous, incoming]);
    await act(() => {
      renderer.oldWrite.resolve();
      return renderer.oldWrite.promise;
    });
    expect(renderer.rows()).toEqual(expected);
  }
});

it("applies the incoming account's lower revision of a listed draft in both windows", async () => {
  const { windows, readWindows } = await savedWindowFile();
  const listing = (owner: string | null): DraftDocument[] => {
    const row = hostDraft("outgoing-clean");
    return [
      {
        ...row,
        revision: owner === previous ? 8 : 2,
        portable: {
          ...row.portable,
          content: content(owner === previous ? "old text" : "new text"),
        },
      },
    ];
  };
  const freshWindows = await readWindows();
  const first = await openWindow(
    previous,
    windows.landingProjection("first"),
    listing,
    acknowledgedProjection,
  );
  const second = await openWindow(
    previous,
    windows.landingProjection("second"),
    listing,
    acknowledgedProjection,
  );
  for (const warm of [first, second]) {
    await waitFor(() => expect(warm.transport.sessions).toHaveLength(1));
    expect(warm.rows()).toContainEqual({
      id: "outgoing-clean",
      body: content("old text"),
      hostRevision: 8,
    });
    warm.switchAccount();
  }
  for (const [id, warm] of [
    ["first", first],
    ["second", second],
  ] as const) {
    const transport = warm.attachTransport(incoming);
    await waitFor(() => expect(transport.sessions).toHaveLength(1));
    const cold = await openWindow(
      incoming,
      freshWindows.landingProjection(id),
      listing,
      acknowledgedProjection,
    );
    await waitFor(() => expect(cold.transport.sessions).toHaveLength(1));
    expect(cold.rows()).toContainEqual({
      id: "outgoing-clean",
      body: content("new text"),
      hostRevision: 2,
    });
    await waitFor(() => expect(warm.rows()).toEqual(cold.rows()));
  }
});

it("discards a frame admitted before the mirror ended even when its account returns", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    acknowledgedProjection,
  );
  await waitFor(() => expect(renderer.transport.sessions).toHaveLength(1));
  await renderer.finishOldFrameAfterRoundTrip();
  expect(renderer.rows().map(({ id }) => id)).not.toContain("stale-frame");
});

it("starts a new mirror when React batches a switch away and back", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    acknowledgedProjection,
  );
  await waitFor(() => expect(renderer.transport.sessions).toHaveLength(1));
  renderer.roundTripAccount();
  await waitFor(() =>
    expect(renderer.transport.sessions.map(({ closed }) => closed)).toEqual([
      true,
      false,
    ]),
  );
  expect(renderer.listedAccounts()).toEqual([previous, previous]);
});

it("treats a saved caret move as clean when the incoming account lists drafts", async () => {
  const { windows, readWindows } = await savedWindowFile();
  const warm = await openWindow(
    previous,
    windows.landingProjection("first"),
    distinctListing,
    { update: (patch) => windows.update("first", patch) },
  );
  await waitFor(() => expect(warm.transport.sessions).toHaveLength(1));
  warm.moveCaret();
  await warm.flushProjection();
  const reopened = (await readWindows()).landingProjection("first");
  const savedRow = reopened.landingDrafts.find(
    ({ id }) => id === "outgoing-clean",
  );
  expect(savedRow?.selection).toEqual({ from: 2, to: 2 });
  expect(savedRow?.localContentEdit).toBeUndefined();
  const cold = await openWindow(
    incoming,
    reopened,
    distinctListing,
    acknowledgedProjection,
  );
  await waitFor(() => expect(cold.transport.sessions).toHaveLength(1));
  warm.switchAccount();
  const transport = warm.attachTransport(incoming);
  await waitFor(() => expect(transport.sessions).toHaveLength(1));
  expect(warm.rows().map(({ id }) => id)).toEqual(
    cold.rows().map(({ id }) => id),
  );
  expect(warm.writes().map(({ draft }) => draft.draftId)).not.toContain(
    "outgoing-clean",
  );
});

const replicaOwner = "replica-owner";
function replicaListing(account: string | null): DraftDocument[] {
  return account === previous
    ? [
        {
          ...hostDraft("outgoing-clean"),
          ownerHostId: replicaOwner,
          origin: "replica",
        },
      ]
    : [];
}

it("keeps a saved replica whose owner is different from the host listing it", async () => {
  const { windows, readWindows } = await savedWindowFile();
  const warm = await openWindow(
    previous,
    windows.landingProjection("first"),
    replicaListing,
    { update: (patch) => windows.update("first", patch) },
  );
  await waitFor(() => expect(warm.transport.sessions).toHaveLength(1));
  await warm.flushProjection();
  const reopened = (await readWindows()).landingProjection("first");
  expect(reopened.landingDrafts).toContainEqual(
    expect.objectContaining({
      id: "outgoing-clean",
      mirrorHostId: replicaOwner,
    }),
  );
  const cold = await openWindow(
    incoming,
    reopened,
    replicaListing,
    acknowledgedProjection,
  );
  await waitFor(() => expect(cold.transport.sessions).toHaveLength(1));
  warm.switchAccount();
  const transport = warm.attachTransport(incoming);
  await waitFor(() => expect(transport.sessions).toHaveLength(1));
  expect(warm.rows()).toContainEqual(
    expect.objectContaining({ id: "outgoing-clean", hostRevision: 0 }),
  );
  expect(warm.rows().map(({ id }) => id)).toEqual(
    cold.rows().map(({ id }) => id),
  );
});

it("discards an abandoned cloud head after its account returns", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    acknowledgedProjection,
  );
  await waitFor(() => expect(renderer.transport.sessions).toHaveLength(1));
  const summary: CloudChatSummary = {
    identity: {
      taskId: "scp_TESTDRAFTSSCOPEID000001",
      chatId: "cloud-draft",
      ownerUserId: previous,
    },
    ownerHostId: replicaOwner,
    createdAt: 1,
    visibility: "private",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: "ab".repeat(32),
    publishedAt: 1,
    throughRecordSeq: 1,
    isOwnedByViewer: true,
  };
  await renderer.finishAbandonedCloudHead(summary, {
    ...hostDraft(summary.identity.chatId),
    ownerHostId: replicaOwner,
    origin: "replica",
  });
  expect(renderer.rows().map(({ id }) => id)).not.toContain(
    summary.identity.chatId,
  );
});

it("publishes the fork's last keystroke through the next account with no ancestor pointer", async () => {
  const { windows, readWindows } = await savedWindowFile();
  const warm = await openWindow(
    previous,
    windows.landingProjection("first"),
    replicaListing,
    { update: (patch) => windows.update("first", patch) },
  );
  await waitFor(() => expect(warm.transport.sessions).toHaveLength(1));
  expect(warm.forkReplica()).toBe(true);
  await warm.flushProjection();
  warm.queueForkEdit();
  warm.switchAccount();
  // Main had only the earlier fork at the switch. The runtime flush delivers
  // the pending text before the incoming mirror can list.
  await warm.flushProjection();
  const reopened = (await readWindows()).landingProjection("first");
  expect(reopened.landingDrafts).toContainEqual(
    expect.objectContaining({
      id: "local-fork",
      localContentEdit: true,
      content: content("my edit"),
    }),
  );
  const cold = await openWindow(
    incoming,
    reopened,
    replicaListing,
    acknowledgedProjection,
  );
  warm.attachTransport(incoming);
  for (const renderer of [cold, warm]) {
    await waitFor(() => {
      const publication = renderer
        .writes()
        .find(
          ({ owner, draft }) =>
            owner === incoming && draft.draftId === "local-fork",
        )?.draft;
      expect(publication?.kind).toBe("landing");
      expect(publication?.supersedes).toBeNull();
      expect(
        publication?.kind === "landing" && publication.portable.content,
      ).toEqual(content("my edit"));
    });
  }
});

it("leaves browser-persisted mirror revisions in place across a switch", async () => {
  const browser = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    null,
  );
  await waitFor(() => expect(browser.transport.sessions).toHaveLength(1));
  const savedRows = browser.storedBrowserDrafts();
  expect(savedRows).toContain('"hostRevision":1');
  browser.switchAccount();
  expect(browser.storedBrowserDrafts()).toBe(savedRows);
});

const probeCloudDraftId = "cloud-probe";
const probeCloudSummary: CloudChatSummary = {
  identity: {
    taskId: "scp_TESTDRAFTSSCOPEID000001",
    chatId: probeCloudDraftId,
    ownerUserId: previous,
  },
  ownerHostId: replicaOwner,
  createdAt: 1,
  visibility: "private",
  title: null,
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 1,
  headSha256: "ab".repeat(32),
  publishedAt: 1,
  throughRecordSeq: 1,
  isOwnedByViewer: true,
};

const probeCloudHead: DraftHeadReaderRecord = {
  dialect: DRAFT_HEAD_DIALECT,
  schemaVersion: { major: 1, minor: 0 },
  kind: "draft",
  surfaceKind: "landing",
  lastTouchedAt: 1,
  target: { epicId: null, chatId: null, blockId: null },
  hostLocal: { hostId: replicaOwner, workspace: null },
  portable: {
    ...hostDraft(probeCloudDraftId).portable,
    content: content("account A cloud text"),
  },
};

it("completes a browser cloud head across a batched account round trip", async () => {
  const renderer = await openWindow(
    previous,
    savedProjection,
    distinctListing,
    null,
  );
  const read = Promise.withResolvers<{
    kind: "ok";
    record: DraftHeadReaderRecord;
  }>();
  await renderer.mountCloudIngest(
    probeCloudSummary,
    () => read.promise,
    null,
    false,
  );
  await waitFor(() =>
    expect(renderer.cloudHeadReading(probeCloudSummary)).toBe(true),
  );
  renderer.roundTripAccount();
  await act(() => {
    read.resolve({ kind: "ok", record: probeCloudHead });
    return read.promise;
  });
  await waitFor(() =>
    expect(renderer.rows()).toContainEqual(
      expect.objectContaining({
        id: probeCloudDraftId,
        body: content("account A cloud text"),
      }),
    ),
  );
  expect(renderer.cloudHeadReading(probeCloudSummary)).toBe(false);
});

it("rereads the returned account's cloud head when another account replaced the row", async () => {
  const { windows, readWindows } = await savedWindowFile();
  const listing = (owner: string | null): DraftDocument[] =>
    owner === incoming
      ? [
          {
            ...hostDraft(probeCloudDraftId),
            ownerHostId: replicaOwner,
            origin: "replica",
            portable: {
              ...hostDraft(probeCloudDraftId).portable,
              content: content("account B host text"),
            },
          },
        ]
      : [];
  const warm = await openWindow(
    previous,
    windows.landingProjection("first"),
    listing,
    { update: (patch) => windows.update("first", patch) },
  );
  const warmReads = vi.fn(() =>
    Promise.resolve({ kind: "ok" as const, record: probeCloudHead }),
  );
  await warm.mountCloudIngest(probeCloudSummary, warmReads, null, false);
  const body = (
    rows: ReadonlyArray<{ readonly id: string; readonly body: unknown }>,
  ) => rows.find(({ id }) => id === probeCloudDraftId)?.body;
  await waitFor(() =>
    expect(body(warm.rows())).toEqual(content("account A cloud text")),
  );
  await warm.flushProjection();
  warm.switchAccount();
  const b = warm.attachTransport(incoming);
  await waitFor(() => expect(b.sessions).toHaveLength(1));
  expect(body(warm.rows())).toEqual(content("account B host text"));
  await warm.flushProjection();
  const persisted = (await readWindows()).landingProjection("first");
  expect(persisted.landingDrafts).toContainEqual(
    expect.objectContaining({
      id: probeCloudDraftId,
      content: content("account B host text"),
    }),
  );

  const cold = await openWindow(
    previous,
    persisted,
    listing,
    acknowledgedProjection,
  );
  await cold.mountCloudIngest(
    probeCloudSummary,
    () => Promise.resolve({ kind: "ok", record: probeCloudHead }),
    null,
    false,
  );
  await waitFor(() =>
    expect(body(cold.rows())).toEqual(content("account A cloud text")),
  );

  warm.switchBack();
  const a = warm.attachTransport(previous);
  await waitFor(() => expect(a.sessions).toHaveLength(1));
  await waitFor(() => expect(warm.rows()).toEqual(cold.rows()));
  expect(warmReads).toHaveBeenCalledTimes(2);
});

it("drops a cloud-only draft that the incoming account's directory omits", async () => {
  const { windows, readWindows } = await savedWindowFile();
  const renderer = await openWindow(
    previous,
    windows.landingProjection("first"),
    distinctListing,
    { update: (patch) => windows.update("first", patch) },
  );
  const incomingCloudDraftId = "incoming-cloud";
  const incomingCloud: CloudChatSummary = {
    ...probeCloudSummary,
    identity: {
      ...probeCloudSummary.identity,
      chatId: incomingCloudDraftId,
      ownerUserId: incoming,
    },
  };
  await renderer.mountCloudIngest(
    probeCloudSummary,
    () => Promise.resolve({ kind: "ok", record: probeCloudHead }),
    incomingCloud,
    false,
  );
  const landingIds = await renderer.mountInventory();
  await waitFor(() => expect(landingIds()).toContain(probeCloudDraftId));
  await renderer.flushProjection();
  const savedCloud = (await readWindows())
    .landingProjection("first")
    .landingDrafts.find(({ id }) => id === probeCloudDraftId);
  expect(savedCloud?.mirrorHostId).toBe(replicaOwner);
  expect(savedCloud?.localContentEdit).toBeUndefined();

  renderer.switchAccount();
  const transport = renderer.attachTransport(incoming);
  await waitFor(() => expect(transport.sessions).toHaveLength(1));
  await waitFor(() => expect(landingIds()).toContain(incomingCloudDraftId));
  expect(landingIds()).not.toContain(probeCloudDraftId);
  expect(landingIds()).toContain("device-draft");
  expect(landingIds()).toContain("outgoing-dirty");
  expect(renderer.destructiveCalls()).toEqual([]);
});

it.each([false, true])(
  "drops an outgoing published draft on a different host (caret moved: %s)",
  async (moveCaret) => {
    const { windows, readWindows } = await savedWindowFile();
    const outgoing = hostDraft("outgoing-clean");
    const listing = (account: string | null): DraftDocument[] =>
      account === previous
        ? [
            {
              ...outgoing,
              publication: {
                ...outgoing.publication,
                status: "current",
                lastPublishedAt: 1,
                publishedRevision: 1,
              },
            },
          ]
        : [
            {
              ...hostDraft("incoming-clean"),
              ownerHostId: separateHost.hostId,
              adoption: { state: "adopted", hostId: separateHost.hostId },
            },
          ];
    const renderer = await openWindow(
      previous,
      windows.landingProjection("first"),
      listing,
      { update: (patch) => windows.update("first", patch) },
    );
    await waitFor(() => expect(renderer.transport.sessions).toHaveLength(1));
    const outgoingDirectoryRow: CloudChatSummary = {
      ...probeCloudSummary,
      identity: { ...probeCloudSummary.identity, chatId: outgoing.draftId },
      ownerHostId: host.hostId,
    };
    await renderer.mountCloudIngest(
      outgoingDirectoryRow,
      () => Promise.resolve({ kind: "ok", record: probeCloudHead }),
      null,
      false,
    );
    const landingIds = await renderer.mountInventory();
    if (moveCaret) renderer.moveCaret();
    await renderer.flushProjection();
    const savedOwn = (await readWindows())
      .landingProjection("first")
      .landingDrafts.find(({ id }) => id === outgoing.draftId);
    expect(savedOwn?.mirrorHostId).toBe(host.hostId);
    expect(savedOwn?.localContentEdit).toBeUndefined();
    if (moveCaret) expect(savedOwn?.selection).toEqual({ from: 2, to: 2 });
    expect(landingIds()).toContain(outgoing.draftId);

    renderer.switchAccount();
    const transport = renderer.attachSeparateHost();
    await waitFor(() => expect(transport.sessions).toHaveLength(1));
    expect(landingIds()).toContain("incoming-clean");
    expect(landingIds()).not.toContain(outgoing.draftId);
    expect(landingIds()).toContain("device-draft");
    expect(landingIds()).toContain("outgoing-dirty");
    expect(renderer.destructiveCalls()).toEqual([]);
    await renderer.flushProjection();
    const savedIds = (await readWindows())
      .landingProjection("first")
      .landingDrafts.map(({ id }) => id);
    expect(savedIds).not.toContain(outgoing.draftId);
    expect(savedIds).toContain("device-draft");
  },
);

it("keeps a device-authored draft on disk after its publish is acknowledged", async () => {
  const { windows, readWindows } = await savedWindowFile();
  const id = "locally-authored";
  const text = "authored here and saved to the account";
  const renderer = await openWindow(
    previous,
    windows.landingProjection("first"),
    distinctListing,
    { update: (patch) => windows.update("first", patch) },
  );
  await waitFor(() => expect(renderer.transport.sessions).toHaveLength(1));
  renderer.authorDraft(id, text);
  renderer.oldWrite.resolve();
  await waitFor(() =>
    expect(renderer.rows()).toContainEqual({
      id,
      body: content(text),
      hostRevision: 90,
    }),
  );
  const published = hostDraft(id);
  act(() => {
    renderer.transport.sessions[0]?.emit(
      {
        kind: "upsert",
        hasBinaryPayload: false,
        storeSeq: 2,
        draftId: id,
        revision: 91,
        draft: {
          ...published,
          revision: 91,
          portable: { ...published.portable, content: content(text) },
          publication: {
            status: "current",
            lastPublishedAt: 1,
            publishedRevision: 91,
            halted: null,
          },
        },
      },
      null,
    );
  });
  await waitFor(() =>
    expect(renderer.rows()).toContainEqual({
      id,
      body: content(text),
      hostRevision: 91,
    }),
  );
  const summary: CloudChatSummary = {
    ...probeCloudSummary,
    ownerHostId: host.hostId,
    identity: { ...probeCloudSummary.identity, chatId: id },
  };
  await renderer.mountCloudIngest(
    summary,
    () => Promise.resolve({ kind: "ok", record: probeCloudHead }),
    null,
    false,
  );
  const landingIds = await renderer.mountInventory();
  await renderer.flushProjection();
  const saved = async () =>
    (await readWindows())
      .landingProjection("first")
      .landingDrafts.find((draft) => draft.id === id);
  const before = await saved();
  expect(before?.localContentEditId).toBeDefined();
  expect(before?.localContentEdit).toBeUndefined();

  renderer.switchAccount();
  const transport = renderer.attachSeparateHost();
  await waitFor(() => expect(transport.sessions).toHaveLength(1));
  expect(landingIds()).toContain("incoming-clean");
  expect(landingIds()).toContain(id);
  await renderer.flushProjection();
  expect(await saved()).toMatchObject({
    content: content(text),
    localContentEditId: before?.localContentEditId,
  });
  expect(renderer.destructiveCalls()).toEqual([]);
});

it("keeps the active draft and its saved host choice while the incoming owner lists it", async () => {
  const { windows, readWindows } = await savedWindowFile();
  const id = "outgoing-clean";
  await windows.update("first", {
    landingDraftEdits: [
      {
        kind: "set",
        draftId: id,
        ownershipEpoch: null,
        clearRevision: 0,
        fields: { namedHostId: host.hostId },
      },
    ],
  });
  const replica = {
    ...hostDraft(id),
    ownerHostId: separateHost.hostId,
    origin: "replica" as const,
  };
  const owned: DraftDocument = {
    ...replica,
    origin: "own",
    adoption: { state: "adopted", hostId: separateHost.hostId },
    portable: {
      ...replica.portable,
      content: content("incoming owner's draft"),
    },
  };
  const reply = Promise.withResolvers<DraftDocument[]>();
  const started = Promise.withResolvers<void>();
  closeWindows.unshift(() => reply.resolve([owned]));
  const renderer = await openWindow(
    previous,
    windows.landingProjection("first"),
    (account) => {
      if (account === previous) return [replica];
      started.resolve();
      return reply.promise;
    },
    { update: (patch) => windows.update("first", patch) },
  );
  await waitFor(() => expect(renderer.transport.sessions).toHaveLength(1));
  renderer.activateDraft(id);
  const summary: CloudChatSummary = {
    ...probeCloudSummary,
    ownerHostId: replica.ownerHostId,
    identity: { ...probeCloudSummary.identity, chatId: id },
  };
  const completePeerDirectory = await renderer.mountCloudIngest(
    summary,
    () =>
      Promise.resolve({
        kind: "ok",
        record: {
          ...probeCloudHead,
          hostLocal: {
            ...probeCloudHead.hostLocal,
            hostId: replica.ownerHostId,
          },
        },
      }),
    null,
    true,
  );
  const landingIds = await renderer.mountInventory();
  await renderer.flushProjection();
  renderer.switchAccount();
  const incomingOwner = renderer.attachSeparateHost();
  await started.promise;
  await renderer.readyIncomingPeer(summary.identity.taskId);
  expect(incomingOwner.sessions).toHaveLength(0);

  completePeerDirectory();
  await renderer.flushProjection();
  const held = (await readWindows()).landingProjection("first");
  expect(held.activeLandingDraftId).toBe(id);
  expect(held.landingDrafts.find((draft) => draft.id === id)?.namedHostId).toBe(
    host.hostId,
  );
  expect(landingIds()).toContain(id);

  reply.resolve([owned]);
  await waitFor(() => expect(incomingOwner.sessions).toHaveLength(1));
  await renderer.flushProjection();
  const after = (await readWindows()).landingProjection("first");
  expect(after.activeLandingDraftId).toBe(id);
  expect(after.landingDrafts.find((draft) => draft.id === id)).toMatchObject({
    namedHostId: host.hostId,
    content: content("incoming owner's draft"),
  });
  expect(landingIds()).toContain(id);
  expect(renderer.destructiveCalls()).toEqual([]);
});
