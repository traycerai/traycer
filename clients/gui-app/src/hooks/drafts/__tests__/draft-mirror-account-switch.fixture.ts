import "fake-indexeddb/auto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type DraftDocument } from "@traycer/protocol/host";
import { draftsUpsertRequestSchemaV21 } from "@traycer/protocol/host/drafts/schemas";
import type { DraftHeadReaderRecord } from "@traycer/protocol/persistence/draft/schemas";
import { DRAFT_HEAD_DIALECT } from "@traycer/protocol/persistence/draft/version";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type {
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import { CHECKED_DRAFT_MANIFEST } from "@/lib/drafts/__tests__/listing-draft-host";
import { DRAFT_LIST_OPTIONS } from "@/lib/drafts/draft-capability";
import { remoteAwareOwnerIdentity } from "@/lib/host/transport-key";
import { landingDraftKey } from "@/lib/persist";

export const host = mockLocalHostEntry;
export const previous = "account-before";
export const incoming = "account-after";

export function content(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

export function hostDraft(
  id: string,
): Extract<DraftDocument, { kind: "landing" }> {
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
  { ...savedDraft("outgoing-clean", true, false), lastTouchedAt: 3 },
  savedDraft("outgoing-dirty", true, true),
  savedDraft("device-draft", false, false),
];

/** A clean mirror of account A's host that the one-draft rule closed here. */
export const flaggedDraftId = "flagged-clean";

export const flaggedProjection = {
  landingDrafts: [
    ...saved,
    {
      ...savedDraft(flaggedDraftId, true, false),
      // Older than the draft the person has open, as a closed one is.
      lastTouchedAt: 0,
      closedOnThisDevice: true as const,
    },
  ],
  activeLandingDraftId: null,
  epicTabs: [],
  activeTabId: null,
  canvasByTabId: {},
};

export function flaggedListing(owner: string | null): DraftDocument[] {
  return owner === previous
    ? [
        hostDraft("outgoing-clean"),
        { ...hostDraft(flaggedDraftId), lastTouchedAt: 0 },
      ]
    : [hostDraft("incoming-clean")];
}

const closeWindows: Array<() => void> = [];
let windowFileDirectory: string | null = null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  for (const close of closeWindows.splice(0)) close();
  vi.useRealTimers();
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

// DesktopStateStore batches writes for 100 ms before starting real disk I/O.
async function afterWindowWriteBatch(write: Promise<unknown>): Promise<void> {
  await Promise.all([write, vi.advanceTimersByTimeAsync(100)]);
}

export async function afterLandingApply(check: () => void): Promise<void> {
  const { LANDING_APPLY_WINDOW_MS } =
    await import("@/lib/drafts/draft-mirror-coordinator");
  await vi.advanceTimersByTimeAsync(LANDING_APPLY_WINDOW_MS);
  check();
}

export async function savedWindowFile() {
  const { DesktopStateStore } =
    await import("../../../../../desktop/src/electron-main/windows/desktop-state-store");
  const { PerWindowState } =
    await import("../../../../../desktop/src/electron-main/windows/per-window-state");
  windowFileDirectory = await mkdtemp(join(tmpdir(), "traycer-mirror-switch-"));
  const filePath = join(windowFileDirectory, "desktop-windows.json");
  const logger = { warn: vi.fn(), error: vi.fn() };
  const loadWindows = async () => {
    const disk = new DesktopStateStore({ filePath, logger });
    await disk.load();
    return { disk, windows: new PerWindowState(disk) };
  };
  const { disk, windows } = await loadWindows();
  for (const id of ["first", "second"]) {
    await afterWindowWriteBatch(
      windows.update(id, {
        landingDraftEdits: saved.map((draft) => ({
          kind: "create",
          draft,
          clearRevision: 0,
        })),
      }),
    );
  }
  return {
    windows,
    readWindows: async () => (await loadWindows()).windows,
    projectInto: (windowId: string) => ({
      update: (patch: DesktopPerWindowStatePatch) =>
        windows.update(windowId, patch),
      flushDisk: () => disk.flush(),
    }),
  };
}

export async function savedWindowFileWithAccountBindings() {
  const file = await savedWindowFile();
  const { DesktopAuthSession } =
    await import("../../../../../desktop/src/electron-main/auth/desktop-auth-session");
  const { DesktopStateAdmissions } =
    await import("../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions");
  const session = new DesktopAuthSession();
  const admissions = new DesktopStateAdmissions(session);

  const follow = (windows: typeof file.windows): void => {
    closeWindows.push(windows.followAccounts(admissions));
  };
  const admit = async (
    windows: typeof file.windows,
    accountId: string,
    windowIds: readonly string[],
  ): Promise<void> => {
    session.setVerified(
      {
        status: "signed-in",
        token: `synthetic-token-${accountId}`,
        profile: {
          userId: accountId,
          userName: `Account ${accountId}`,
          email: "synthetic test identity",
        },
        credentialVersion: 0,
      },
      session.beginSet(),
    );
    const admission = admissions.current();
    if (admission.accountId !== accountId) {
      throw new Error("test account did not reach main admission");
    }
    for (const windowId of windowIds) {
      if (
        !admissions.bind(
          windowId,
          admission.admissionId,
          accountId,
          admission.clearRevision ?? 0,
        )
      ) {
        throw new Error("test window did not bind to main admission");
      }
      if (
        !(await windows.bindLandingAccount(
          windowId,
          accountId,
          admission.admissionId,
        ))
      ) {
        throw new Error("test window landing account did not bind");
      }
    }
  };

  follow(file.windows);
  closeWindows.push(() => admissions.dispose());
  const signOut = (): void => {
    const snapshot = session.get();
    if (snapshot.status !== "signed-in" || snapshot.token === null) return;
    const accountId = snapshot.profile?.userId;
    if (accountId !== undefined)
      session.endRemovedToken(accountId, snapshot.token);
  };
  return {
    ...file,
    admissions,
    admit,
    follow,
    signOut,
    projectInto: (windowId: string) => {
      const projection = file.projectInto(windowId);
      return {
        ...projection,
        update: (patch: DesktopPerWindowStatePatch) => {
          const admission = admissions.current();
          return projection.update({
            ...patch,
            landingAdmissionId:
              patch.landingAdmissionId ??
              admission.writeAdmissionId ??
              admission.admissionId,
          });
        },
      };
    },
  };
}

export const savedProjection = {
  landingDrafts: saved,
  activeLandingDraftId: null,
  epicTabs: [],
  activeTabId: null,
  canvasByTabId: {},
};

export function distinctListing(owner: string | null): DraftDocument[] {
  return [hostDraft(owner === previous ? "outgoing-clean" : "incoming-clean")];
}

export const acknowledgedProjection = { update: () => Promise.resolve(true) };

// Every renderer and relaunch sees the same computer store.
const storeId = crypto.randomUUID();

type Listing = (account: string | null) => DraftDocument[];

export async function openWindow(
  accountId: string,
  projection: DesktopPerWindowSnapshot,
  source: Listing | { checked: Listing },
  projectionTarget: {
    update: (patch: DesktopPerWindowStatePatch) => Promise<unknown>;
    flushDisk?: () => Promise<void>;
  } | null,
) {
  // Each desktop renderer has its own store and session registry. Drive only
  // the transport selection seam, where a committed render can still receive
  // its prior binding even after the unary context has moved.
  const checked = typeof source !== "function";
  const listing = checked ? source.checked : source;
  vi.resetModules();
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const { draftQueryWrapper, registerPersonalDraftComputers } =
    await import("@/lib/drafts/__tests__/draft-computers");
  // The computer is the first account's own, so its drafts stay on it.
  registerPersonalDraftComputers(previous, [host.hostId]);
  const wrapper = draftQueryWrapper();
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {},
  });
  const { recordNegotiatedHostManifest } =
    await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
  if (checked)
    recordNegotiatedHostManifest(host.hostId, CHECKED_DRAFT_MANIFEST);
  const spine = new HostClient({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === host.hostId ? host : null),
    messenger,
  });
  const client = spine.createRequester(host);
  const successfulListings: Array<string | null> = [];
  const failedListings: Array<string | null> = [];
  messenger.setHandlerAtVersion(
    "drafts.list",
    DRAFT_LIST_OPTIONS.callerVersion,
    () => {
      const owner = client.getRequestContextUserId();
      try {
        const drafts = listing(owner);
        successfulListings.push(owner);
        return {
          drafts,
          tombstones: [],
          snapshotSeq: 1,
          ...(checked && { storeId }),
        };
      } catch (error) {
        failedListings.push(owner);
        throw error;
      }
    },
  );
  const oldWrite = Promise.withResolvers<void>();
  messenger.setHandlerAtVersion(
    "drafts.upsert",
    CHECKED_DRAFT_MANIFEST["drafts.upsert"],
    async ({ draft, expectedRevision, storeId: requestedStore }) => {
      const owner = client.getRequestContextUserId();
      if (requestedStore !== storeId) throw new Error("Expected checked store");
      const current = listing(owner).find(
        (row) => row.draftId === draft.draftId,
      );
      if (owner === previous) await oldWrite.promise;
      if (current && current.revision !== expectedRevision)
        return { outcome: "conflict" as const, draft: current };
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
      transportKey: remoteAwareOwnerIdentity(host, owner),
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
    useHostClientForHostId: () => client,
    useHostDirectoryEntryForHostId: () => host,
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
  const { tabSourceRefs } = await import("@/stores/tabs/source-refs");
  const {
    applyLandingDraftDesktopProjection,
    emptyLandingDraftWorkspaceSnapshot,
    resetLandingDraftsForTests,
    setLandingDraftDesktopProjectionBridge,
    useLandingDraftStore,
  } = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const { draftRuntimeRegistry } =
    await import("@/stores/home/draft-runtime-registry");
  const { useTabsStore } = await import("@/stores/tabs/store");
  const { __resetTabSyncCoordinatorForTesting, installTabSyncCoordinator } =
    await import("@/lib/tab-sync/tab-sync-coordinator");
  const { listDraftInventory } = await import("@/lib/drafts/draft-inventory");
  resetLandingDraftsForTests();
  const bridge =
    projectionTarget === null
      ? null
      : createDesktopPerWindowProjectionBridge(projectionTarget);
  setLandingDraftDesktopProjectionBridge(bridge);
  applyLandingDraftDesktopProjection(projection);
  mirror.bindLandingAdoptionHost(host.hostId);
  const view = renderHook(
    () => {
      useDraftMirrorForHost(host.hostId);
      useDraftMirrorForHost(host.hostId);
    },
    { wrapper },
  );
  closeWindows.push(() => {
    oldWrite.resolve();
    view.unmount();
    draftRuntimeRegistry.resetForTesting();
    __resetTabSyncCoordinatorForTesting();
    bridge?.dispose();
    mirror.resetDraftMirrorCoordinatorForTests();
    spine.dispose();
  });
  const writes = () =>
    messenger.calls
      .filter(({ method }) => method === "drafts.upsert")
      .map(({ params, authority }) => ({
        draft: draftsUpsertRequestSchemaV21.parse(params).draft,
        owner: authority.bearer.identity.userId,
      }));
  const hostCalls = () =>
    messenger.calls.map(({ method, params, authority }) => ({
      method,
      params,
      owner: authority.bearer.identity.userId,
    }));
  const row = (id: string) =>
    useLandingDraftStore.getState().drafts.find((draft) => draft.id === id);
  const strip = () =>
    tabSourceRefs()
      .filter((ref) => ref.kind === "draft")
      .map(({ id }) => id);
  const tabs = () =>
    useTabsStore
      .getState()
      .stripOrder.filter((ref) => ref.kind === "draft")
      .map(({ id }) => id);
  const installTabStrip = async (): Promise<void> => {
    __resetTabSyncCoordinatorForTesting();
    const readyPromise = Promise.resolve();
    installTabSyncCoordinator({ readyPromise });
    // The coordinator waits on the same promise and asked first, so it is
    // ready once this resolves.
    await readyPromise;
  };
  const chip = () =>
    listDraftInventory({
      scope: {
        surface: "landing",
        activeDraftId: useLandingDraftStore.getState().activeDraftId,
      },
      filter: "current",
      landing: useLandingDraftStore.getState().drafts,
      composer: {},
      newChat: {},
      openChatDraftKeys: new Set(),
      liveSessionHostIds: new Set(),
    }).map(({ id }) => id);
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
    row,
    strip,
    tabs,
    installTabStrip,
    chip,
    openDraft: (id: string) =>
      act(() => useLandingDraftStore.getState().openDraft(id)),
    hostCalls,
    writes,
    transport,
    flushProjection: async () => {
      // A disk checkpoint drains batches queued behind an in-flight write too.
      const projected = bridge?.flush();
      await Promise.all([projected, projectionTarget?.flushDisk?.()]);
    },
    storedBrowserDrafts: () =>
      window.localStorage.getItem(landingDraftKey(accountId)),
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
    installDraft: (id: string) =>
      act(() => {
        expect(
          useLandingDraftStore.getState().installLandingDraft({
            id,
            content: content("restored text"),
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: emptyLandingDraftWorkspaceSnapshot(),
            closed: false,
            returnedSandbox: null,
            namedHostId: null,
            durability: "saved",
          }),
        ).toBe(true);
      }),
    bindAdoptionHost: (hostId: string | null) =>
      mirror.bindLandingAdoptionHost(hostId),
    flushMirror: () => mirror.flushDraftMirrorSessions(null),
    signOut: () =>
      act(() => {
        spine.setRequestContext(null);
        useAuthStore.getState().setSignedOut();
      }),
    switchAccount: () => act(() => selectAccount(incoming)),
    switchBack: () => act(() => selectAccount(previous)),
    mountCloudIngest: async (
      summary: CloudChatSummary,
      read: () => Promise<{ kind: "ok"; record: DraftHeadReaderRecord }>,
    ) => {
      const viewerDirectory = {
        visible: true,
        settled: true,
        scopeId: summary.identity.taskId,
        chats: [summary],
        snapshotIngestSeq: () => mirror.cloudDraftIngestSeq(),
      };
      const otherDirectory = { ...viewerDirectory, chats: [] };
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
      const cloud = renderHook(
        () => useCloudDraftsIngest(client, host.hostId),
        { wrapper },
      );
      closeWindows.unshift(() => cloud.unmount());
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
        await vi.advanceTimersByTimeAsync(mirror.LANDING_APPLY_WINDOW_MS);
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
        await vi.advanceTimersByTimeAsync(mirror.LANDING_APPLY_WINDOW_MS);
        await install;
        expect(mirror.cloudDraftHeadSettled(summary)).toBe(false);
      }),
    attachTransport: (account: string) => {
      const next = selectTransport(account);
      view.rerender();
      return next;
    },
    listedAccounts: () =>
      messenger.calls
        .filter(({ method }) => method === "drafts.list")
        .map(({ authority }) => authority.bearer.identity.userId),
    successfulListingAccounts: () => [...successfulListings],
    failedListingAccounts: () => [...failedListings],
  };
}

export const replicaOwner = "replica-owner";
export function replicaListing(account: string | null): DraftDocument[] {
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

export const probeCloudDraftId = "cloud-probe";
export const probeCloudSummary: CloudChatSummary = {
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

export const probeCloudHead: DraftHeadReaderRecord = {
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
