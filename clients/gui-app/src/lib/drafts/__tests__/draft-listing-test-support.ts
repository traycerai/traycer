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
import { readZustandMap } from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";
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
  return { rowKey, bytes };
}
