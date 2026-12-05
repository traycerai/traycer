/**
 * A caret move on a mirrored draft is not an edit: it never outranks the
 * host's delete, and it reaches the host with the next content edit. Each
 * draft store the mirror covers is driven through a real mirror session.
 */
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  DraftDocument,
  DraftListTombstone,
  DraftWrite,
} from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  acquireDraftMirrorSession,
  applyIncomingDraftDocument,
  bindComposerDraftHost,
  bindNewChatDraftHost,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

const HOST_ID = "host-caret";
const DRAFT_ID = "caret-draft";
const ADDRESS = { epicId: "epic-caret", chatId: "chat-caret" };
const LISTED_CARET = { from: 1, to: 1 };
const MOVED_CARET = { from: 3, to: 3 };

type Caret = { readonly from: number; readonly to: number } | null;

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const ROW: Omit<
  Extract<DraftDocument, { readonly kind: "landing" }>,
  "kind" | "target"
> = {
  draftId: DRAFT_ID,
  revision: 7,
  lastTouchedAt: 1,
  workspace: null,
  supersedes: null,
  ownerHostId: HOST_ID,
  origin: "own",
  adoption: { state: "adopted", hostId: HOST_ID },
  publication: {
    status: "unpublished",
    lastPublishedAt: null,
    publishedRevision: null,
    halted: null,
  },
  portable: {
    content: typed("listed"),
    selection: LISTED_CARET,
    runSettings: null,
    composerMode: "chat",
    blobHashes: [],
    closed: false,
  },
};

interface MirroredStore {
  readonly name: string;
  readonly document: DraftDocument;
  /** What a mounted composer of this kind binds before the user touches it. */
  readonly mount: () => void;
  readonly moveCaret: () => void;
  /** The next content edit, as this composer's editor makes it. */
  readonly edit: () => void;
  /** Whether this device still holds the listed draft. */
  readonly holdsDraft: () => boolean;
  readonly movedTo: Caret;
}

function newChat(
  name: string,
  moveCaret: () => void,
  movedTo: Caret,
): MirroredStore {
  return {
    name,
    document: {
      ...ROW,
      kind: "new-chat",
      target: { epicId: ADDRESS.epicId, chatId: null, blockId: null },
    },
    mount: () => bindNewChatDraftHost(ADDRESS.epicId, HOST_ID),
    moveCaret,
    edit: () =>
      useNewConversationModalStore
        .getState()
        .setContent(ADDRESS.epicId, typed("edited")),
    holdsDraft: () =>
      useNewConversationModalStore.getState().draftPatchesByEpicId[
        ADDRESS.epicId
      ]?.draftId === DRAFT_ID,
    movedTo,
  };
}

const STORES: ReadonlyArray<MirroredStore> = [
  {
    name: "start-page draft",
    document: {
      ...ROW,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
    },
    mount: () => undefined,
    moveCaret: () =>
      useLandingDraftStore.getState().setDraftSelection(DRAFT_ID, MOVED_CARET),
    edit: () =>
      useLandingDraftStore
        .getState()
        .setDraftContent(DRAFT_ID, typed("edited"), MOVED_CARET),
    holdsDraft: () =>
      useLandingDraftStore.getState().drafts.some(({ id }) => id === DRAFT_ID),
    movedTo: MOVED_CARET,
  },
  {
    name: "chat draft",
    document: {
      ...ROW,
      kind: "chat-composer",
      target: { ...ADDRESS, blockId: null },
    },
    mount: () => bindComposerDraftHost(ADDRESS, HOST_ID),
    moveCaret: () =>
      useComposerDraftStore
        .getState()
        .setSelection(ADDRESS, MOVED_CARET, HOST_ID),
    edit: () =>
      useComposerDraftStore
        .getState()
        .setSnapshot(ADDRESS, typed("edited"), MOVED_CARET),
    // A chat's row outlives its draft: a host delete empties it.
    holdsDraft: () => {
      const content =
        useComposerDraftStore.getState().drafts[chatDraftKey(ADDRESS)]?.content;
      return content !== undefined && !isEmptyLandingDraftContent(content);
    },
    movedTo: MOVED_CARET,
  },
  newChat(
    "new-agent draft",
    () =>
      useNewConversationModalStore
        .getState()
        .setSelection(ADDRESS.epicId, MOVED_CARET),
    MOVED_CARET,
  ),
  newChat(
    "new-agent draft whose selection is cleared",
    () =>
      useNewConversationModalStore.getState().clearSelection(ADDRESS.epicId),
    null,
  ),
];

/** A host holding one draft, and the session mirroring it. */
function mirror(list: () => Promise<DraftDocument | DraftListTombstone>) {
  const upserts: DraftWrite[] = [];
  // Listed rows and tombstones are applied before the stream is opened.
  const listingApplied = Promise.withResolvers<void>();
  const stream: IStreamSession = {
    sendClientFrame: () => undefined,
    onServerFrame: () => undefined,
    onStatusChange: () => undefined,
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => undefined,
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
  };
  const streamClient: IHostStreamClient<HostStreamRpcRegistry> = {
    subscribeAtVersion: () => {
      listingApplied.resolve();
      return stream;
    },
  } as never;
  const session = acquireDraftMirrorSession({
    hostId: HOST_ID,
    client: withDraftTestRequestMethods({
      request: async (method: string, params: unknown) => {
        if (method === "drafts.list") {
          const held = await list();
          return {
            drafts: "kind" in held ? [held] : [],
            tombstones: "kind" in held ? [] : [held],
            snapshotSeq: 1,
            scopeId: null,
          };
        }
        if (method === "drafts.upsert") {
          const { draft } = params as { readonly draft: DraftWrite };
          upserts.push(draft);
          return { draft: { ...ROW, ...draft, revision: 8 } };
        }
        throw new Error(`unexpected ${method}`);
      },
    }) as never,
    streamClient,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  return { session, upserts, listingApplied: listingApplied.promise };
}

function resetStores(): void {
  resetDraftMirrorCoordinatorForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useNewConversationModalStore.getState().resetForTests();
  resetLandingDraftRetirementsForTests();
}

describe.each(STORES)("a caret move on a mirrored $name", (store) => {
  beforeEach(() => {
    installFreshIndexedDb();
    resetStores();
  });

  afterEach(resetStores);

  it("leaves the host's delete to remove the draft, and writes nothing back", async () => {
    await applyIncomingDraftDocument(store.document);
    expect(store.holdsDraft()).toBe(true);
    store.mount();
    const listing = Promise.withResolvers<DraftListTombstone>();
    const host = mirror(() => listing.promise);

    // The host has deleted the draft; its tombstone is still on the way.
    store.moveCaret();
    listing.resolve({ draftId: DRAFT_ID, revision: 8 });
    await host.listingApplied;
    await host.session.flush([DRAFT_ID]);

    expect(store.holdsDraft()).toBe(false);
    expect(host.upserts).toEqual([]);
  });

  it("writes nothing by itself, and goes with the next content edit", async () => {
    store.mount();
    const host = mirror(() => Promise.resolve(store.document));
    await host.listingApplied;

    store.moveCaret();
    await host.session.flush([DRAFT_ID]);
    expect(host.upserts).toEqual([]);

    store.edit();
    await host.session.flush([DRAFT_ID]);
    expect(
      host.upserts.map(({ portable }) =>
        "selection" in portable ? portable.selection : undefined,
      ),
    ).toEqual([store.movedTo]);
  });
});
