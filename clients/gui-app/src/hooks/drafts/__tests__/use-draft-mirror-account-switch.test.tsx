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
import { hostRpcRegistry, type DraftDocument } from "@traycer/protocol/host";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import { RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS } from "@/lib/drafts/draft-capability";
import { remoteAwareOwnerIdentity } from "@/lib/host/transport-key";

const host = mockLocalHostEntry;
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

async function openWindow(
  accountId: string,
  projection: DesktopPerWindowSnapshot,
  listing: (account: string | null) => DraftDocument[],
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
  const spine = new HostClient({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === host.hostId ? host : null),
    messenger,
  });
  const client = spine.createRequester(host);
  const { callerVersion } = RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS;
  messenger.setHandlerAtVersion("drafts.list", callerVersion, () => ({
    drafts: listing(client.getRequestContextUserId()),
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
  const { resetDraftMirrorCoordinatorForTests, settleLandingAppliesForTests } =
    await import("@/lib/drafts/draft-mirror-coordinator");
  const {
    applyLandingDraftDesktopProjection,
    resetLandingDraftsForTests,
    useLandingDraftStore,
  } = await import("@/stores/home/landing-draft-store");
  resetLandingDraftsForTests();
  applyLandingDraftDesktopProjection(projection);
  const view = renderHook(() => {
    useDraftMirrorForHost(host.hostId);
    useDraftMirrorForHost(host.hostId);
  });
  closeWindows.push(() => {
    oldWrite.resolve();
    view.unmount();
    resetDraftMirrorCoordinatorForTests();
    spine.dispose();
  });
  const writes = () =>
    messenger.calls.filter(({ method }) => method === "drafts.upsert");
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
    switchAccount: () => act(() => selectAccount(incoming)),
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
        const queued = settleLandingAppliesForTests();
        roundTripAccount();
        await queued;
      }),
    attachIncomingTransport: () => {
      const next = selectTransport(incoming);
      view.rerender();
      return next;
    },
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
  );
  const second = await openWindow(
    previous,
    savedWindows.landingProjection("second"),
    distinctListing,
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
    const incomingTransport = renderer.attachIncomingTransport();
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
  );
  const second = await openWindow(
    previous,
    windows.landingProjection("second"),
    listing,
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
    const transport = warm.attachIncomingTransport();
    await waitFor(() => expect(transport.sessions).toHaveLength(1));
    const cold = await openWindow(
      incoming,
      freshWindows.landingProjection(id),
      listing,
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
  const renderer = await openWindow(previous, savedProjection, distinctListing);
  await waitFor(() => expect(renderer.transport.sessions).toHaveLength(1));
  await renderer.finishOldFrameAfterRoundTrip();
  expect(renderer.rows().map(({ id }) => id)).not.toContain("stale-frame");
});

it("starts a new mirror when React batches a switch away and back", async () => {
  const renderer = await openWindow(previous, savedProjection, distinctListing);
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
