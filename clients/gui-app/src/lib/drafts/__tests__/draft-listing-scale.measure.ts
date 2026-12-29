/**
 * A BUDGET, not a benchmark: what vitest can see of how a drafts listing
 * scales with the drafts a device stores.
 *
 * A listing checks listed tombstones against the held-id set (skipping
 * unheld tombstones) and resolves live composer rows through `rowKeyIndex`.
 * A lookup that scans the stored composer rows makes a listing of live rows
 * cost (rows x stored drafts). The lookup budgets sit well above the indexed
 * cost and well below the scanning one; the listing budgets bound the whole
 * listing, its saves included.
 *
 * A listing also writes composer rows as it goes, and the lookup budgets
 * hold the same contract across its writes: a write that told `rowKeyIndex`
 * which ids it moved leaves the lookup after it costing no pass over the
 * stored drafts.
 */
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  interviewDocument,
  writesTo,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import type { DraftDocument } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  acquireDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  configureTabRecoveryHistory,
  resetTabRecoveryHistory,
  useTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  STORE_KEYS,
  persistKey,
  recordMapStorageKey,
} from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  applyComposerHostDocument,
  composerDraftIsDirty,
  composerDraftRememberSynced,
  useComposerDraftStore,
  type DraftState,
} from "@/stores/composer/composer-draft-store";
import {
  useInterviewDraftStore,
  type StoredInterviewDraft,
} from "@/stores/composer/interview-draft-store";
import {
  useNewConversationModalStore,
  type NewConversationModalDraftPatch,
} from "@/stores/epics/new-conversation-modal-store";
import {
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

const HOST_ID = "host-scale";
const ACCOUNT_ID = "scale-account";
const COMPOSER_KEY = recordMapStorageKey(
  persistKey(STORE_KEYS.composerDraftByTask),
  ACCOUNT_ID,
);
/** Seeding saves every row and a journal of them, which must fit the storage quota. */
const STORED_DRAFTS = 2_000;
const TOMBSTONES = 1_000;
const BUDGET_MS = 250;
const WRITES = 100;
const LOOKUP_BUDGET_MS = 30;
const LIVE_ROWS = 20;
const LIVE_BUDGET_MS = 1_500;

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function seedComposerRows(count: number): void {
  const address = { epicId: "seed-epic", chatId: "seed-chat" };
  useComposerDraftStore.getState().setSnapshot(address, typed("seed"), null);
  const seedRow =
    useComposerDraftStore.getState().drafts[chatDraftKey(address)];
  if (seedRow === undefined) throw new Error("setSnapshot installed no row");
  const composerRows: Record<string, DraftState> = {};
  for (let n = 0; n < count; n += 1) {
    composerRows[
      chatDraftKey({
        epicId: `epic-${String(n % 50)}`,
        chatId: `chat-${String(n)}`,
      })
    ] = {
      ...seedRow,
      draftId: `composer-${String(n)}`,
      generation: 1,
      syncedGeneration: 1,
      hostRevision: 1,
      ownerHostId: HOST_ID,
      origin: "own",
    };
  }
  useComposerDraftStore.setState({
    drafts: composerRows,
    pendingSubmittedDraftDeletes: {},
  });
}

function seedInterviewRows(count: number): void {
  const interviews: Record<string, Record<string, StoredInterviewDraft>> = {};
  for (let n = 0; n < count; n += 1) {
    interviews[
      chatDraftKey({
        epicId: `iepic-${String(n % 50)}`,
        chatId: `ichat-${String(n)}`,
      })
    ] = {
      [`block-${String(n)}`]: {
        pageIndex: 0,
        answers: [],
        draftId: `interview-${String(n)}`,
        hostRevision: 1,
        lastTouchedAt: 1,
        generation: 1,
        syncedGeneration: 1,
      },
    };
  }
  useInterviewDraftStore.setState({ draftsByAddress: interviews });
}

function seedLandingRows(count: number): void {
  const landingId = useLandingDraftStore.getState().createDraft(null);
  const landingSeed = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === landingId);
  if (landingSeed === undefined)
    throw new Error("createDraft installed no row");
  const landingRows: LandingDraftTab[] = [];
  for (let n = 0; n < count; n += 1) {
    landingRows.push({ ...landingSeed, id: `landing-${String(n)}` });
  }
  useLandingDraftStore.setState({ drafts: landingRows, activeDraftId: null });
}

/** `STORED_DRAFTS` split over the four stores; every id is `<store>-<n>`. */
function seedStores(): void {
  const perStore = STORED_DRAFTS / 4;

  seedComposerRows(perStore);

  seedLandingRows(perStore);

  seedInterviewRows(perStore);

  const patches: Record<string, NewConversationModalDraftPatch> = {};
  for (let n = 0; n < perStore; n += 1) {
    patches[`nepic-${String(n)}`] = {
      content: typed(`new chat ${String(n)}`),
      selection: null,
      settings: null,
      workspace: null,
      revision: 1,
      draftId: `newchat-${String(n)}`,
      hostRevision: 1,
      lastTouchedAt: 1,
      generation: 1,
      syncedGeneration: 1,
      epicTitle: null,
      ownerHostId: HOST_ID,
    };
  }
  useNewConversationModalStore.setState({ draftPatchesByEpicId: patches });
}

/** A host document for a chat address no stored row occupies, under a new id. */
function composerInsertDocument(n: number): DraftDocument {
  return {
    draftId: `inserted-${String(n)}`,
    kind: "chat-composer",
    target: {
      epicId: "insert-epic",
      chatId: `insert-chat-${String(n)}`,
      blockId: null,
    },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: HOST_ID,
    origin: "own",
    adoption: { state: "adopted", hostId: HOST_ID },
    publication: {
      status: "current",
      lastPublishedAt: 1,
      publishedRevision: 1,
      halted: null,
    },
    portable: {
      content: typed("inserted"),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

/** A live document for the stored composer row `composer-<n>`, newer than it. */
function composerLiveDocument(n: number): DraftDocument {
  return {
    ...composerInsertDocument(n),
    draftId: `composer-${String(n)}`,
    target: {
      epicId: `epic-${String(n % 50)}`,
      chatId: `chat-${String(n)}`,
      blockId: null,
    },
    revision: 2,
  };
}

function resetStores(): void {
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  useNewConversationModalStore.getState().resetForTests();
  resetLandingDraftRetirementsForTests();
}

/** Milliseconds from the `drafts.list` answer to the `drafts.subscribe` call. */
async function timeListing(
  rows: readonly DraftDocument[],
  tombstoneCount: number,
): Promise<number> {
  const subscribed = Promise.withResolvers<number>();
  const tombstones = Array.from({ length: tombstoneCount }, (_, index) => ({
    draftId: `gone-${String(index)}`,
    revision: index + 1,
  }));
  let answeredAt = 0;
  acquireDraftMirrorSession({
    hostId: HOST_ID,
    client: withDraftTestRequestMethods({
      request: (method: string) => {
        if (method !== "drafts.list")
          return Promise.reject(new Error(`unexpected ${method}`));
        answeredAt = performance.now();
        return Promise.resolve({
          drafts: rows,
          tombstones,
          snapshotSeq: 1,
          scopeId: null,
        });
      },
    }) as never,
    streamClient: signallingDraftStreamClient(() => {
      subscribed.resolve(performance.now());
    }),
    timing: { debounceMs: 60_000, maxWaitMs: 60_000 },
  });
  return (await subscribed.promise) - answeredAt;
}

beforeEach(installDraftStorageLock);

beforeEach(async () => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: ACCOUNT_ID, username: ACCOUNT_ID },
  });
  await resetTabRecoveryHistory();
  installFreshIndexedDb();
  Reflect.set(globalThis, "runnerHost", {
    windows: { windowId: "scale-window" },
  });
  await configureTabRecoveryHistory(null);
  await configureTabRecoveryHistory(ACCOUNT_ID);
  useTabRecoveryHistory.setState({ entries: [], ready: true });
});

afterEach(() => {
  resetStores();
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
});

describe("drafts listing cost against stored drafts", () => {
  it(`applies ${String(TOMBSTONES)} tombstones for unheld ids over ${String(STORED_DRAFTS)} stored drafts within ${String(BUDGET_MS)} ms`, async () => {
    seedStores();
    await timeListing([], TOMBSTONES);
    resetStores();
    seedStores();

    const elapsedMs = await timeListing([], TOMBSTONES);

    expect(elapsedMs).toBeLessThan(BUDGET_MS);
  }, 60_000);
});

describe("drafts listing cost against stored composer rows", () => {
  it(`lists ${String(LIVE_ROWS)} live rows over ${String(STORED_DRAFTS)} stored composer rows within ${String(LIVE_BUDGET_MS)} ms, saving each listed row once`, async () => {
    const documents = Array.from({ length: LIVE_ROWS }, (_, n) =>
      composerLiveDocument(n),
    );
    seedComposerRows(STORED_DRAFTS);
    await timeListing(documents, 0);
    resetStores();
    seedComposerRows(STORED_DRAFTS);
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    const elapsedMs = await timeListing(documents, 0);

    expect(writesTo(setItem, COMPOSER_KEY)).toBe(LIVE_ROWS);
    expect(elapsedMs).toBeLessThan(LIVE_BUDGET_MS);
  }, 60_000);

  it(`lists ${String(LIVE_ROWS)} live composer rows alternating with ${String(LIVE_ROWS)} live interview rows over ${String(STORED_DRAFTS)} stored composer rows within ${String(LIVE_BUDGET_MS)} ms, saving each listed composer row once`, async () => {
    const documents = Array.from({ length: 2 * LIVE_ROWS }, (_, n) => {
      const row = Math.floor(n / 2);
      return n % 2 === 0
        ? composerLiveDocument(row)
        : interviewDocument(
            `interview-${String(row)}`,
            2,
            {
              epicId: `iepic-${String(row % 50)}`,
              chatId: `ichat-${String(row)}`,
            },
            `block-${String(row)}`,
          );
    });
    seedComposerRows(STORED_DRAFTS);
    seedInterviewRows(LIVE_ROWS);
    await timeListing(documents, 0);
    resetStores();
    seedComposerRows(STORED_DRAFTS);
    seedInterviewRows(LIVE_ROWS);
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    const elapsedMs = await timeListing(documents, 0);

    expect(writesTo(setItem, COMPOSER_KEY)).toBe(LIVE_ROWS);
    expect(elapsedMs).toBeLessThan(LIVE_BUDGET_MS);
  }, 60_000);
});

describe("a lookup after a write to the stored drafts", () => {
  it(`after a write that kept every id, takes ${String(WRITES)} lookups within ${String(LOOKUP_BUDGET_MS)} ms over ${String(STORED_DRAFTS)} stored composer rows`, () => {
    seedComposerRows(STORED_DRAFTS);
    // Builds the index the writes below must carry forward.
    composerDraftIsDirty("held-by-no-row");

    let lookupMs = 0;
    for (let write = 1; write <= WRITES; write += 1) {
      composerDraftRememberSynced(
        "composer-0",
        1 + write,
        Number.POSITIVE_INFINITY,
        { ownerHostId: HOST_ID },
      );
      const startedAt = performance.now();
      composerDraftIsDirty("held-by-no-row");
      lookupMs += performance.now() - startedAt;
    }

    expect(
      useComposerDraftStore.getState().drafts[
        chatDraftKey({ epicId: "epic-0", chatId: "chat-0" })
      ]?.hostRevision,
    ).toBe(1 + WRITES);
    expect(lookupMs).toBeLessThan(LOOKUP_BUDGET_MS);
  }, 60_000);

  it(`after an insert, takes ${String(WRITES)} lookups within ${String(LOOKUP_BUDGET_MS)} ms over ${String(STORED_DRAFTS)} stored composer rows`, () => {
    seedComposerRows(STORED_DRAFTS);
    composerDraftIsDirty("held-by-no-row");

    let lookupMs = 0;
    for (let write = 0; write < WRITES; write += 1) {
      applyComposerHostDocument(composerInsertDocument(write));
      const startedAt = performance.now();
      composerDraftIsDirty("held-by-no-row");
      lookupMs += performance.now() - startedAt;
    }

    expect(Object.keys(useComposerDraftStore.getState().drafts)).toHaveLength(
      STORED_DRAFTS + WRITES,
    );
    expect(lookupMs).toBeLessThan(LOOKUP_BUDGET_MS);
  }, 60_000);
});
