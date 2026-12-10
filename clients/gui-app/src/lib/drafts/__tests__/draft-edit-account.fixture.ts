import "fake-indexeddb/auto";
import { afterEach, beforeEach, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type DraftDocument } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  DRAFT_LIST_OPTIONS,
  RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
  RELEASED_DRAFT_UPSERT_OPTIONS,
} from "@/lib/drafts/draft-capability";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

export const HOST_ID = mockLocalHostEntry.hostId;
export const ACCOUNT_A = "account-a";
export const ACCOUNT_B = "account-b";
export const LANDING_ID = "owed-landing";
export const ADDRESS = { epicId: "epic-1", chatId: "chat-1" };
export const BLOCK_ID = "block-1";

export function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function interviewAnswer(text: string) {
  return {
    pageIndex: 0,
    answers: [
      {
        questionIdentity: "q-1",
        selected: [],
        selectedOptionIndices: [],
        otherText: text,
        otherSelected: true,
      },
    ],
  };
}

const windows: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  for (const close of windows.splice(0)) close();
  vi.useRealTimers();
  window.localStorage.clear();
});

/**
 * One browser load: a fresh module graph over this origin's Local Storage, a
 * real host client, and the real draft mirror coordinator. Opening the next
 * one after `close` is a reload, so everything it knows came from storage.
 */
export interface BrowserWindow {
  readonly mirror: typeof import("@/lib/drafts/draft-mirror-coordinator");
  readonly landing: typeof import("@/stores/home/landing-draft-store");
  readonly composer: typeof import("@/stores/composer/composer-draft-store");
  readonly newChat: typeof import("@/stores/epics/new-conversation-modal-store");
  readonly interview: typeof import("@/stores/composer/interview-draft-store");
  readonly retirement: typeof import("@/lib/drafts/landing-draft-retirement");
  readonly host: { supportsDrafts: boolean };
  readonly signIn: (userId: string) => void;
  readonly signOut: () => void;
  readonly close: () => void;
  readonly connect: () => Promise<void>;
  readonly disconnect: () => void;
  readonly upserts: () => Array<{ draftId: string; owner: string }>;
  readonly blobUploads: () => Array<{ owner: string }>;
  readonly removals: () => Array<{
    method: string;
    draftId: string;
    owner: string;
  }>;
}

export function openBrowserWindow(account: string): Promise<BrowserWindow> {
  return openBrowserWindowWithListing(account, () => []);
}

export async function openBrowserWindowWithListing(
  account: string,
  listing: (owner: string | null) => DraftDocument[],
): Promise<BrowserWindow> {
  vi.resetModules();
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
  const landing = await import("@/stores/home/landing-draft-store");
  const composer = await import("@/stores/composer/composer-draft-store");
  const newChat = await import("@/stores/epics/new-conversation-modal-store");
  const interview = await import("@/stores/composer/interview-draft-store");
  const retirement = await import("@/lib/drafts/landing-draft-retirement");
  // The transport's error class must be the one this module graph checks.
  const { HostRpcError } =
    await import("@traycer-clients/shared/host-transport/host-messenger");
  const messengers =
    await import("@traycer-clients/shared/host-client/mock/mock-host-messenger");

  const messenger: MockHostMessenger<typeof hostRpcRegistry> =
    new messengers.MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => crypto.randomUUID(),
      handlers: { "drafts.putBlob": () => ({ ok: true }) },
    });
  const root = new HostClient({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  const client = root.createRequester(mockLocalHostEntry);
  const host = { supportsDrafts: true };
  const listingVersion = DRAFT_LIST_OPTIONS.callerVersion;
  const upsert = RELEASED_DRAFT_UPSERT_OPTIONS.callerVersion;
  const removal = RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS.callerVersion;
  messenger.setHandlerAtVersion("drafts.list", listingVersion, () => {
    if (!host.supportsDrafts)
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "no drafts here",
        requestId: "drafts",
        method: "drafts.list",
        fatalDetails: null,
      });
    return {
      drafts: listing(client.getRequestContextUserId()),
      tombstones: [],
      snapshotSeq: 1,
    };
  });
  messenger.setHandlerAtVersion("drafts.upsert", upsert, ({ draft }) => ({
    draft: {
      ...draft,
      revision: 2,
      ownerHostId: HOST_ID,
      origin: "own" as const,
      adoption: { state: "adopted" as const, hostId: HOST_ID },
      publication: {
        status: "unpublished" as const,
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
    },
  }));
  messenger.setHandlerAtVersion("drafts.delete", removal, () => ({
    deleted: true,
  }));
  messenger.setHandlerAtVersion("drafts.retract", removal, () => ({
    retracted: true,
  }));

  const signIn = (userId: string) => {
    root.setRequestContext(
      createRequestContextFixture({
        identity: { userId, username: userId, providerHandle: null },
        origin: "renderer",
      }),
    );
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
  };
  signIn(account);
  const close = () => {
    mirror.resetDraftMirrorCoordinatorForTests();
    root.dispose();
  };
  windows.push(close);

  return {
    mirror,
    landing,
    composer,
    newChat,
    interview,
    retirement,
    host,
    signIn,
    signOut: () => {
      root.setRequestContext(null);
      useAuthStore.getState().setSignedOut();
    },
    close: () => {
      windows.splice(windows.indexOf(close), 1);
      close();
    },
    /** Mount the host's mirror and wait out its whole bootstrap. */
    connect: async () => {
      const session = mirror.acquireDraftMirrorSession({
        hostId: HOST_ID,
        client,
        streamClient: fakeDraftStreamClient(),
        timing: undefined,
      });
      await session.refresh();
    },
    disconnect: () => mirror.releaseDraftMirrorSession(HOST_ID),
    /** Who asked the host to save which draft. */
    upserts: () =>
      messenger.calls
        .filter(({ method }) => method === "drafts.upsert")
        .map(({ params, authority }) => ({
          draftId: (params as { draft: { draftId: string } }).draft.draftId,
          owner: authority.bearer.identity.userId,
        })),
    blobUploads: () =>
      messenger.calls
        .filter(({ method }) => method === "drafts.putBlob")
        .map(({ authority }) => ({ owner: authority.bearer.identity.userId })),
    /** Who asked the host to delete or retract which draft. */
    removals: () =>
      messenger.calls
        .filter(
          ({ method }) =>
            method === "drafts.delete" || method === "drafts.retract",
        )
        .map(({ method, params, authority }) => ({
          method,
          draftId: (params as { draftId: string }).draftId,
          owner: authority.bearer.identity.userId,
        })),
  };
}

/** One draft store, driven as its surface drives it. */
export interface DraftSurface {
  readonly name: string;
  /** Type into the draft; the first call creates it. */
  readonly type: (window: BrowserWindow, text: string) => void;
  /** What mounting the surface tells the mirror, before it bootstraps. */
  readonly mount: (window: BrowserWindow) => void;
  readonly row: (window: BrowserWindow) => {
    readonly draftId: string;
    readonly dirty: boolean;
    readonly editAccount: string | undefined;
  };
}

function draftState(
  draftId: string | null,
  row: {
    readonly generation: number;
    readonly syncedGeneration: number;
    readonly editAccount?: string;
  },
) {
  if (draftId === null) throw new Error("the draft has no id");
  return {
    draftId,
    dirty: row.generation > row.syncedGeneration,
    editAccount: row.editAccount,
  };
}

export const landingSurface: DraftSurface = {
  name: "landing",
  type: (window, text) => {
    const store = window.landing.useLandingDraftStore;
    if (!store.getState().drafts.some(({ id }) => id === LANDING_ID)) {
      store.getState().createDraftWithId(LANDING_ID, null);
      window.landing.adoptLandingDraft(LANDING_ID, HOST_ID);
    }
    store.getState().setDraftContent(LANDING_ID, doc(text), null);
  },
  mount: () => undefined,
  row: (window) => {
    const row = window.landing.useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === LANDING_ID);
    if (row === undefined) throw new Error("no landing draft");
    return draftState(row.id, row);
  },
};

export const composerSurface: DraftSurface = {
  name: "chat composer",
  type: (window, text) =>
    window.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc(text), null),
  mount: (window) => window.mirror.bindComposerDraftHost(ADDRESS, HOST_ID),
  row: (window) => {
    const row =
      window.composer.useComposerDraftStore.getState().drafts[
        chatDraftKey(ADDRESS)
      ];
    if (row === undefined) throw new Error("no composer draft");
    return draftState(row.draftId, row);
  },
};

export const draftSurfaces: readonly DraftSurface[] = [
  landingSurface,
  composerSurface,
  {
    name: "new agent",
    type: (window, text) =>
      window.newChat.useNewConversationModalStore
        .getState()
        .setContent(ADDRESS.epicId, doc(text)),
    mount: (window) =>
      window.mirror.bindNewChatDraftHost(ADDRESS.epicId, HOST_ID),
    row: (window) => {
      const row =
        window.newChat.useNewConversationModalStore.getState()
          .draftPatchesByEpicId[ADDRESS.epicId];
      if (row === undefined) throw new Error("no new-agent draft");
      return draftState(row.draftId, row);
    },
  },
  {
    name: "interview",
    type: (window, text) =>
      window.interview.useInterviewDraftStore
        .getState()
        .saveDraft(ADDRESS, BLOCK_ID, interviewAnswer(text)),
    mount: (window) =>
      window.mirror.bindInterviewDraftHost(ADDRESS, BLOCK_ID, HOST_ID),
    row: (window) => {
      const row =
        window.interview.useInterviewDraftStore.getState().draftsByAddress[
          chatDraftKey(ADDRESS)
        ]?.[BLOCK_ID];
      if (row === undefined) throw new Error("no interview draft");
      return draftState(row.draftId, row);
    },
  },
];

/** Whether anything this origin has saved names `editAccount`. */
export function savedStorageNames(editAccount: string): boolean {
  return Object.keys(window.localStorage).some(
    (key) => window.localStorage.getItem(key)?.includes(editAccount) === true,
  );
}
