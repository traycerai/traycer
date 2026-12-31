import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import { acquireDraftMirrorSession } from "@/lib/drafts/draft-mirror-coordinator";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  COMPOSER_DRAFTS_KEY,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  canCheckDraftDelete,
  type DraftDeleteWitness,
} from "@/lib/drafts/checked-draft-delete";
import {
  listDraftInventory,
  type DraftInventoryRow,
} from "@/lib/drafts/draft-inventory";
import { isMobileApp } from "@/lib/mobile-app";
import { captureDraftOwnerLifetime } from "@/lib/persist/draft-owner";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { readZustandMap } from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import {
  useComposerDraftStore,
  type DraftState,
} from "@/stores/composer/composer-draft-store";
import type { StoredInterviewDraft } from "@/stores/composer/interview-draft-store";

/** The host every fixture row names as its owner. */
export const OWNER_HOST_ID = "host-owner";

let hostCounter = 0;

export function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/**
 * One `drafts.list` through a fresh session on its own host, answered with
 * `rows` and `tombstones`. Both are applied before the stream opens, so the
 * `drafts.subscribe` call is the bootstrap's own marker that the listing is
 * applied.
 */
export function listDrafts(
  rows: readonly DraftDocument[],
  tombstoneIds: readonly string[],
): Promise<void> {
  hostCounter += 1;
  return listDraftsOnHost(
    rows,
    tombstoneIds,
    `host-id-index-${String(hostCounter)}`,
  );
}

export async function listDraftsOnHost(
  rows: readonly DraftDocument[],
  tombstoneIds: readonly string[],
  hostId: string,
): Promise<void> {
  const subscribed = Promise.withResolvers<void>();
  acquireDraftMirrorSession({
    hostId,
    client: withDraftTestRequestMethods({
      request: (method: string) =>
        method === "drafts.list"
          ? Promise.resolve({
              drafts: rows,
              tombstones: tombstoneIds.map((draftId, index) => ({
                draftId,
                revision: index + 1,
              })),
              snapshotSeq: 1,
              scopeId: null,
            })
          : Promise.reject(new Error(`unexpected ${method}`)),
    }) as never,
    streamClient: signallingDraftStreamClient(() => {
      subscribed.resolve();
    }),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  await subscribed.promise;
}

export function documentFields(
  draftId: string,
  revision: number,
  target: {
    readonly epicId: string | null;
    readonly chatId: string | null;
    readonly blockId: string | null;
  },
) {
  return {
    draftId,
    target,
    revision,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: OWNER_HOST_ID,
    origin: "own" as const,
    adoption: { state: "adopted" as const, hostId: OWNER_HOST_ID },
    publication: {
      status: "current" as const,
      lastPublishedAt: 1,
      publishedRevision: revision,
      halted: null,
    },
  };
}

/** The chat-composer document another host lists for a replica it owns. */
export function replicaDocument(
  draftId: string,
  revision: number,
  address: { readonly epicId: string; readonly chatId: string },
  hostId: string,
): DraftDocument {
  return {
    ...composerDocument(draftId, revision, address),
    ownerHostId: hostId,
    origin: "replica",
    adoption: { state: "adopted", hostId },
  };
}

export function composerDocument(
  draftId: string,
  revision: number,
  address: { readonly epicId: string; readonly chatId: string },
): DraftDocument {
  return {
    ...documentFields(draftId, revision, { ...address, blockId: null }),
    kind: "chat-composer",
    portable: {
      content: typed("listed"),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

export function landingDocument(
  draftId: string,
  revision: number,
  text: string,
): Extract<DraftDocument, { kind: "landing" }> {
  return {
    ...documentFields(draftId, revision, {
      epicId: null,
      chatId: null,
      blockId: null,
    }),
    kind: "landing",
    portable: {
      content: typed(text),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

export function newChatDocument(
  draftId: string,
  revision: number,
  epicId: string,
): DraftDocument {
  return {
    ...documentFields(draftId, revision, {
      epicId,
      chatId: null,
      blockId: null,
    }),
    kind: "new-chat",
    portable: {
      content: typed("listed"),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

export function stashEntryDocument(draftId: string): DraftDocument {
  return {
    ...documentFields(draftId, 1, {
      epicId: null,
      chatId: null,
      blockId: null,
    }),
    kind: "stash-entry",
    portable: {
      content: typed("stashed"),
      blobHashes: [],
      createdAt: 1,
      annotations: [],
    },
  };
}

/** A row installed through the store's own write, then made as a synced row. */
export function seedComposerRow(
  address: { readonly epicId: string; readonly chatId: string },
  draftId: string,
  hostRevision: number,
): string {
  useComposerDraftStore.getState().setSnapshot(address, typed("seed"), null);
  const key = chatDraftKey(address);
  const row = useComposerDraftStore.getState().drafts[key];
  if (row === undefined) throw new Error("setSnapshot installed no row");
  const synced: DraftState = {
    ...row,
    draftId,
    generation: 1,
    syncedGeneration: 1,
    hostRevision,
    ownerHostId: OWNER_HOST_ID,
    origin: "own",
  };
  useComposerDraftStore.setState((state) => ({
    drafts: { ...state.drafts, [key]: synced },
  }));
  return key;
}

/**
 * A replica another host owns, installed through the store's own write so the
 * journal persists it: `origin` replica, that host's revision, synced.
 */
export function seedReplicaRow(
  address: { readonly epicId: string; readonly chatId: string },
  draftId: string,
  hostRevision: number,
  hostId: string,
): string {
  useComposerDraftStore.getState().setSnapshot(address, typed("listed"), null);
  const key = chatDraftKey(address);
  const row = useComposerDraftStore.getState().drafts[key];
  if (row === undefined) throw new Error("setSnapshot installed no row");
  const replica: DraftState = {
    ...row,
    draftId,
    generation: 1,
    syncedGeneration: 1,
    hostRevision,
    ownerHostId: hostId,
    origin: "replica",
  };
  useComposerDraftStore.setState((state) => ({
    drafts: { ...state.drafts, [key]: replica },
  }));
  return key;
}

export function interviewDocument(
  draftId: string,
  revision: number,
  address: { readonly epicId: string; readonly chatId: string },
  blockId: string,
): DraftDocument {
  return {
    ...documentFields(draftId, revision, { ...address, blockId }),
    kind: "interview",
    portable: { pageIndex: 0, answers: [] },
  };
}

export function storedInterview(
  draftId: string,
  hostRevision: number,
): StoredInterviewDraft {
  return {
    pageIndex: 0,
    answers: [],
    draftId,
    hostRevision,
    lastTouchedAt: 1,
    generation: 1,
    syncedGeneration: 1,
  };
}

export function savedDraftEntries(prefix: string): Map<string, string> {
  const rows = new Map<string, string>();
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (key === null || !key.startsWith(prefix + ":records:")) continue;
    const raw = window.localStorage.getItem(key);
    if (raw !== null) rows.set(key, raw);
  }
  return rows;
}

/** A sibling changes only the saved document, leaving this tab's view stale. */
export function siblingComposerEdit(
  address: ChatDraftAddress,
  draftId: string,
) {
  const owner = "user-1";
  const key = stampDraftKey(owner, chatDraftKey(address));
  const rowKey = phoneDraftRowKey(COMPOSER_DRAFTS_KEY, owner, "drafts", key);
  const row = readZustandMap(rowKey, "drafts")[key];
  if (!isRecord(row) || row.draftId !== draftId)
    throw new Error("Expected a saved draft with the listed ID");
  const edited = { ...row, content: typed("sibling edit") };
  const bytes = JSON.stringify({ state: { drafts: { [key]: edited } } });
  return { rowKey, bytes, undoKey: recoveryRowKey(owner, ["undo", key]) };
}

/** The store identity every checked-delete fixture lists and names. */
export const CHECKED_STORE_ID = "3b9a6f0e-7c1d-4e52-8a4b-1f6d2c9e5a70";

export interface DeleteVersions {
  readonly list: SchemaVersion | null;
  readonly checked: SchemaVersion | null;
}

/** The pair a browser needs: `drafts.list` 2.2 and `drafts.deleteChecked` 1.0. */
export const SUPPORTED_DELETE_VERSIONS: DeleteVersions = {
  list: { major: 2, minor: 2 },
  checked: { major: 1, minor: 0 },
};

/**
 * What `hostId` negotiated. Callers reset the registry after the test
 * (`resetNegotiatedManifests`).
 */
export function negotiateDraftDeleteVersions(
  hostId: string,
  versions: DeleteVersions,
): void {
  recordNegotiatedHostManifest(hostId, {
    ...(versions.list === null ? {} : { "drafts.list": versions.list }),
    ...(versions.checked === null
      ? {}
      : { "drafts.deleteChecked": versions.checked }),
  });
}

/** A saved witness for the exact listed version; no precondition is checked. */
export function rawDeleteWitness(
  hostId: string,
  draftId: string,
  expectedRevision: number,
): DraftDeleteWitness {
  const lifetime = captureDraftOwnerLifetime();
  if (lifetime === null) throw new Error("No signed-in draft owner");
  return {
    lifetime,
    hostId,
    draftId,
    storeId: CHECKED_STORE_ID,
    expectedRevision,
  };
}

/** Name every precondition of a browser's checked Delete that does not hold. */
export function requireCheckedDeletePreconditions(
  hostId: string,
  draftId: string,
): void {
  const missing = [
    isMobileApp() && "an ordinary browser",
    captureDraftOwnerLifetime() === null && "a signed-in owner",
    typeof BroadcastChannel === "undefined" && "BroadcastChannel",
    !canCheckDraftDelete(hostId, draftId) &&
      "drafts.list 2.2 with drafts.deleteChecked 1.0 negotiated",
  ].filter((reason): reason is string => reason !== false);
  if (missing.length > 0)
    throw new Error(`Checked delete needs ${missing.join(", ")}`);
}

/** The row a host acknowledged for `address`, as this window now holds it. */
export function publishedRow(
  address: { readonly epicId: string; readonly chatId: string },
  hostId: string,
): { readonly draftId: string; readonly hostRevision: number } {
  const row = useComposerDraftStore.getState().drafts[chatDraftKey(address)];
  if (
    row === undefined ||
    row.draftId === null ||
    row.origin !== "own" ||
    row.ownerHostId !== hostId ||
    row.hostRevision <= 0 ||
    row.generation !== row.syncedGeneration
  )
    throw new Error("The row is not an own, synced, acknowledged draft");
  return { draftId: row.draftId, hostRevision: row.hostRevision };
}

/** The witness for the exact acknowledged revision, never a literal one. */
export function publishedDeleteWitness(
  hostId: string,
  address: { readonly epicId: string; readonly chatId: string },
): DraftDeleteWitness {
  const { draftId, hostRevision } = publishedRow(address, hostId);
  return savedDeleteWitness(hostId, draftId, hostRevision);
}

/**
 * How many saved records name `draftId`'s delete: `listed` are the reserved
 * non-chat records a new client projects, `idOnly` are the ID-only
 * `pendingSubmittedDraftDeletes` entries an older reader would act on.
 */
export function receiptRecords(draftId: string): {
  readonly listed: number;
  readonly idOnly: number;
} {
  let listed = 0;
  let idOnly = 0;
  for (const raw of savedDraftEntries(COMPOSER_DRAFTS_KEY).values()) {
    let state: unknown;
    try {
      state = (JSON.parse(raw) as { state?: unknown }).state;
    } catch {
      continue;
    }
    if (!isRecord(state)) continue;
    const fences = state.pendingSubmittedDraftDeletes;
    if (isRecord(fences))
      idOnly += Object.keys(fences).filter((key) =>
        key.includes(draftId),
      ).length;
    const drafts = state.drafts;
    if (isRecord(drafts))
      listed += Object.values(drafts).filter(
        (value) =>
          isRecord(value) &&
          isRecord(value.listed) &&
          value.listed.id === draftId,
      ).length;
  }
  return { listed, idOnly };
}

/**
 * The saved record a listed delete holds, outside the address row. The key is
 * the journal's reserved non-chat record for `draftId`; a refused write to it
 * is a refused receipt, which the address row's own key never is.
 */
export function listedReceiptRowKey(owner: string, draftId: string): string {
  return recoveryRowKey(owner, ["delete", draftId]);
}

function recoveryRowKey(owner: string, scope: readonly string[]): string {
  return phoneDraftRowKey(
    COMPOSER_DRAFTS_KEY,
    owner,
    "drafts",
    stampDraftKey(owner, ":restore:" + JSON.stringify(scope)),
  );
}

/** A saved witness once the supported versions and the owner are in place. */
export function savedDeleteWitness(
  hostId: string,
  draftId: string,
  expectedRevision: number,
): DraftDeleteWitness {
  requireCheckedDeletePreconditions(hostId, draftId);
  return rawDeleteWitness(hostId, draftId, expectedRevision);
}

/** The chat row the real inventory draws while `hostId`'s session is live. */
export function listedChatRow(
  address: { readonly epicId: string; readonly chatId: string },
  hostId: string,
): Extract<DraftInventoryRow, { readonly kind: "chat" }> {
  const row = listDraftInventory({
    scope: { surface: "landing", activeDraftId: null },
    filter: "all",
    landing: [],
    composer: useComposerDraftStore.getState().drafts,
    newChat: {},
    openChatDraftKeys: new Set(),
    liveSessionHostIds: new Set([hostId]),
  }).find(
    (entry): entry is Extract<DraftInventoryRow, { readonly kind: "chat" }> =>
      entry.kind === "chat" && entry.chatId === address.chatId,
  );
  if (row === undefined) throw new Error("The inventory drew no chat row");
  if (row.deleteWitness === null || row.deleteWitness === undefined)
    throw new Error("The listed row carries no delete witness");
  return row;
}

/** How many draft records a spied `Storage.setItem` saved under `key`. */
export function writesTo(
  setItem: { readonly mock: { readonly calls: ReadonlyArray<unknown[]> } },
  key: string,
): number {
  return setItem.mock.calls.filter(
    (call) =>
      typeof call[0] === "string" &&
      call[0].startsWith(key + ":records:") &&
      !call[0].startsWith(recordMapStorageKey(key, '["pending",')),
  ).length;
}
