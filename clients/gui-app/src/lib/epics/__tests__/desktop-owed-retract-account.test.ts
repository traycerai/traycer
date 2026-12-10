import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type DraftDocument } from "@traycer/protocol/host";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { landingDraftRetirementKey } from "@/lib/persist/legacy-landing-draft-retirements";
import type { LandingSendsBridge } from "@/lib/persist/landing-sends-port";
import {
  RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
  RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS,
} from "@/lib/drafts/draft-capability";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";

const ACCOUNT_A = "account-a";
const ACCOUNT_B = "account-b";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER_HOST = "owner-host";
const DRAFT = "foreign-draft";
const RECEIPT = landingDraftRetirementKey(DRAFT);

const stops: (() => void)[] = [];
let main: LandingSendsTestMain | null = null;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) stop();
  vi.useRealTimers();
  await main?.remove();
  main = null;
});

/** Another host's own draft, as the placement host lists it. */
const foreignDocument: DraftDocument = {
  draftId: DRAFT,
  kind: "landing",
  target: { epicId: null, chatId: null, blockId: null },
  revision: 4,
  lastTouchedAt: 1,
  workspace: null,
  supersedes: null,
  ownerHostId: OWNER_HOST,
  origin: "replica",
  adoption: { state: "adopted", hostId: OWNER_HOST },
  publication: {
    status: "unpublished",
    lastPublishedAt: null,
    publishedRevision: null,
    halted: null,
  },
  portable: {
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "theirs" }] },
      ],
    },
    selection: null,
    runSettings: null,
    composerMode: "chat",
    blobHashes: [],
    closed: false,
  },
};

/**
 * One desktop window signed in as account A, over the real main-process
 * landing ledger. `bridge` stands between the window and its preload.
 */
async function openDesktopWindow(
  bridge: (preload: LandingSendsBridge) => LandingSendsBridge,
) {
  vi.resetModules();
  const desktop = await LandingSendsTestMain.start(null);
  main = desktop;
  const preload = desktop.openWindow("w1");
  const port = await import("@/lib/persist/landing-sends-port");
  port.installDesktopLandingSends(bridge(preload.landingSends));
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const messengers =
    await import("@traycer-clients/shared/host-client/mock/mock-host-messenger");
  const messenger: MockHostMessenger<typeof hostRpcRegistry> =
    new messengers.MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => crypto.randomUUID(),
      handlers: {},
    });
  const root = new HostClient({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  const client = root.createRequester(mockLocalHostEntry);
  messenger.setHandlerAtVersion(
    "drafts.list",
    RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS.callerVersion,
    () => ({ drafts: [], tombstones: [], snapshotSeq: 1 }),
  );
  messenger.setHandlerAtVersion(
    "drafts.retract",
    RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS.callerVersion,
    () => ({ retracted: true }),
  );
  const signIn = (userId: string) => {
    root.setRequestContext(
      createRequestContextFixture({
        identity: { userId, username: userId, providerHandle: null },
        origin: "renderer",
      }),
    );
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: userId, email: `${userId}@x.test` },
      contextMetadata: { userId, username: userId },
    });
  };
  signIn(ACCOUNT_A);
  const drafts = await import("@/stores/home/landing-draft-store");
  const projection =
    await import("@/lib/windows/per-window-projection-debounce");
  drafts.setLandingDraftDesktopProjectionBridge(
    projection.createDesktopPerWindowProjectionBridge({
      update: preload.updateWindowState,
    }),
  );
  drafts.applyLandingDraftDesktopProjection(preload.firstSnapshot());
  const held = await import("@/lib/epics/held-landing-sends");
  const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
  mirror.bindLandingAdoptionHost(HOST_ID);
  stops.push(() => {
    mirror.resetDraftMirrorCoordinatorForTests();
    drafts.setLandingDraftDesktopProjectionBridge(null);
    root.dispose();
  });
  return {
    main: desktop,
    drafts,
    mirror,
    signIn,
    apply: async (document: DraftDocument) => {
      const applied = mirror.applyIncomingDraftDocument(document);
      await vi.advanceTimersByTimeAsync(mirror.LANDING_APPLY_WINDOW_MS);
      await applied;
    },
    /** Mount the placement host's mirror and the app's delivery driver. */
    mount: async () => {
      const session = mirror.acquireDraftMirrorSession({
        hostId: HOST_ID,
        client,
        streamClient: fakeDraftStreamClient(),
        timing: undefined,
      });
      await session.refresh();
      stops.push(held.startHeldLandingSends({ clientFor: () => null }));
    },
    retracts: () =>
      messenger.calls
        .filter(({ method }) => method === "drafts.retract")
        .map(({ params, authority }) => ({
          draftId: (params as { draftId: string }).draftId,
          owner: authority.bearer.identity.userId,
        })),
  };
}

const owedByA = {
  draftId: DRAFT,
  deleteTarget: { hostId: HOST_ID, accountId: ACCOUNT_A, retract: true },
};

it("retracts a deleted foreign draft only as the account that deleted it", async () => {
  const desktop = await openDesktopWindow((preload) => preload);
  await desktop.apply(foreignDocument);

  desktop.drafts.useLandingDraftStore.getState().deleteDraft(DRAFT);
  expect(desktop.main.view().deliveries).toMatchObject([owedByA]);
  expect(window.localStorage.getItem(RECEIPT)).toBeNull();

  desktop.signIn(ACCOUNT_B);
  await desktop.mount();
  // Past the driver's longest wait between attempts.
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(desktop.retracts()).toEqual([]);
  expect(desktop.main.view().deliveries).toMatchObject([owedByA]);

  desktop.signIn(ACCOUNT_A);
  await desktop.mount();
  await vi.waitFor(() => expect(desktop.main.view().deliveries).toEqual([]));
  expect(desktop.retracts()).toEqual([{ draftId: DRAFT, owner: ACCOUNT_A }]);
});

it("keeps the delete of a draft whose owner it just learned in main, under the signed-in account", async () => {
  // Main never takes the older build's receipt in, so it holds nothing for
  // the draft when the owner's document names where the delete is owed.
  const desktop = await openDesktopWindow((preload) => ({
    ...preload,
    call: (request) =>
      request.kind === "retire-draft" && request.legacy !== undefined
        ? { kind: "unavailable", reason: "main did not answer" }
        : preload.call(request),
  }));
  const unresolved = {
    hostId: null,
    pendingDelete: false,
    ownerResolved: false,
    retract: false,
  };
  window.localStorage.setItem(RECEIPT, JSON.stringify(unresolved));

  await desktop.apply(foreignDocument);

  expect(desktop.main.view().deliveries).toMatchObject([
    {
      draftId: DRAFT,
      deleteTarget: { hostId: OWNER_HOST, accountId: ACCOUNT_A },
    },
  ]);
  expect(JSON.parse(window.localStorage.getItem(RECEIPT) ?? "null")).toEqual(
    unresolved,
  );
});
