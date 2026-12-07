/**
 * A BUDGET, not a benchmark: what vitest can see of how a drafts listing
 * scales with the drafts a device stores.
 *
 * A listing resolves every listed row and tombstone by draft id in all four
 * draft stores. A lookup that scans the stored drafts makes a listing of
 * tombstones cost (tombstones x stored drafts): seconds at this scale. An
 * indexed lookup costs one pass per store plus the tombstones: about 20 ms
 * here. The budget sits an order of magnitude above the indexed cost and far
 * below the scanning one, so a loaded machine does not turn it red while a
 * lookup that grows with the stored drafts does, everywhere.
 *
 * A listing also writes as it goes, and the lookup budgets hold the same
 * contract across its writes: a write that told the index which ids it moved
 * leaves the lookup after it costing no pass over the stored drafts. A hundred
 * such lookups take under a millisecond here; an index rebuilt after every
 * write makes them hundreds of ms. Each budget sits between the two.
 */
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { interviewDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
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
  pruneRecoveryDraft,
  recoveryDraftIds,
  resetTabRecoveryHistory,
  useTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { STORE_KEYS, persistKey } from "@/lib/persist/keys";
import {
  applyComposerHostDocument,
  composerDraftIsDirty,
  composerDraftRememberSynced,
  useComposerDraftStore,
  type DraftState,
} from "@/stores/composer/composer-draft-store";
import {
  applyInterviewHostDelete,
  interviewDraftIsDirty,
  useInterviewDraftStore,
  type StoredInterviewDraft,
} from "@/stores/composer/interview-draft-store";
import {
  useNewConversationModalStore,
  type NewConversationModalDraftPatch,
} from "@/stores/epics/new-conversation-modal-store";
import {
  useLandingDraftStore,
  landingDraftIsDirty,
  rememberLandingBlobsOnHost,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

const HOST_ID = "host-scale";
const ACCOUNT_ID = "scale-account";
const STORED_DRAFTS = 10_000;
const TOMBSTONES = 1_000;
const BUDGET_MS = 250;
const WRITES = 100;
// The persisted landing store lives in Local Storage, whose 5 MB quota 10,000
// rows overflow.
const LANDING_ROWS = 5_000;
const LOOKUP_BUDGET_MS = 30;
const RECOVERY_TABS = 40_000;
const RECOVERY_BUDGET_MS = 100;
const LIVE_ROWS = 20;
const LIVE_BUDGET_MS = 600;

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

/**
 * `chats` chats holding two interviews each, so removing one leaves a sibling
 * and moves its chat to the end of the record, and two more chats whose
 * interviews share one id.
 */
function seedInterviewPairs(chats: number): void {
  const interview = (draftId: string): StoredInterviewDraft => ({
    pageIndex: 0,
    answers: [],
    draftId,
    hostRevision: 1,
    lastTouchedAt: 1,
    generation: 1,
    syncedGeneration: 1,
  });
  const interviews: Record<string, Record<string, StoredInterviewDraft>> = {};
  for (let n = 0; n < chats; n += 1) {
    interviews[
      chatDraftKey({ epicId: "pair-epic", chatId: `pair-chat-${String(n)}` })
    ] = {
      first: interview(`interview-first-${String(n)}`),
      second: interview(`interview-second-${String(n)}`),
    };
  }
  for (const chatId of ["shared-chat-1", "shared-chat-2"]) {
    interviews[chatDraftKey({ epicId: "pair-epic", chatId })] = {
      only: interview("interview-shared"),
    };
  }
  useInterviewDraftStore.setState({ draftsByAddress: interviews });
}

function countInterviews(): number {
  return Object.values(useInterviewDraftStore.getState().draftsByAddress)
    .map((chat) => Object.keys(chat ?? {}).length)
    .reduce((sum, count) => sum + count, 0);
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

/** One recovery entry holding `count` closed draft tabs. */
function seedRecoveryHistory(count: number): void {
  useTabRecoveryHistory.setState({
    entries: [
      {
        kind: "header",
        id: "recovery-scale",
        bulk: true,
        items: Array.from({ length: count }, (_, index) => ({
          kind: "draft",
          draftId: `closed-${String(index)}`,
          hostId: null,
          index,
        })),
      },
    ],
    ready: true,
  });
}

function recoveryItemCount(): number {
  return useTabRecoveryHistory
    .getState()
    .entries.reduce((sum, entry) => sum + entry.items.length, 0);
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

beforeEach(async () => {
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
  it(`lists ${String(LIVE_ROWS)} live rows over ${String(STORED_DRAFTS)} stored composer rows within ${String(LIVE_BUDGET_MS)} ms, saving the store twice`, async () => {
    const documents = Array.from({ length: LIVE_ROWS }, (_, n) =>
      composerLiveDocument(n),
    );
    seedComposerRows(STORED_DRAFTS);
    await timeListing(documents, 0);
    resetStores();
    seedComposerRows(STORED_DRAFTS);
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    const elapsedMs = await timeListing(documents, 0);

    expect(
      setItem.mock.calls.filter(
        (call) => call[0] === persistKey(STORE_KEYS.composerDraftByTask),
      ),
    ).toHaveLength(2);
    expect(elapsedMs).toBeLessThan(LIVE_BUDGET_MS);
  }, 60_000);

  it(`lists ${String(LIVE_ROWS)} live composer rows alternating with ${String(LIVE_ROWS)} live interview rows over ${String(STORED_DRAFTS)} stored composer rows within ${String(LIVE_BUDGET_MS)} ms, saving the composer store twice`, async () => {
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

    expect(
      setItem.mock.calls.filter(
        (call) => call[0] === persistKey(STORE_KEYS.composerDraftByTask),
      ),
    ).toHaveLength(2);
    expect(elapsedMs).toBeLessThan(LIVE_BUDGET_MS);
  }, 60_000);
});

describe("drafts listing cost against the tab-recovery history", () => {
  it(`applies ${String(TOMBSTONES)} tombstones for unheld ids over ${String(RECOVERY_TABS)} closed draft tabs within ${String(RECOVERY_BUDGET_MS)} ms`, async () => {
    seedRecoveryHistory(RECOVERY_TABS);
    await timeListing([], TOMBSTONES);
    resetStores();
    // An array the history has not been asked about, so the timed listing
    // builds the held-id set itself.
    seedRecoveryHistory(RECOVERY_TABS);

    const elapsedMs = await timeListing([], TOMBSTONES);

    expect(recoveryItemCount()).toBe(RECOVERY_TABS);
    expect(elapsedMs).toBeLessThan(RECOVERY_BUDGET_MS);
  }, 60_000);
});

describe("a lookup after a tab-recovery prune", () => {
  it(`after a prune that removed an id, takes ${String(WRITES)} lookups within ${String(LOOKUP_BUDGET_MS)} ms over ${String(RECOVERY_TABS)} closed draft tabs`, () => {
    seedRecoveryHistory(RECOVERY_TABS);
    recoveryDraftIds();

    let lookupMs = 0;
    for (let write = 0; write < WRITES; write += 1) {
      pruneRecoveryDraft(`closed-${String(write)}`);
      const startedAt = performance.now();
      recoveryDraftIds().has("held-by-no-tab");
      lookupMs += performance.now() - startedAt;
    }

    expect(recoveryItemCount()).toBe(RECOVERY_TABS - WRITES);
    expect(lookupMs).toBeLessThan(LOOKUP_BUDGET_MS);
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
        HOST_ID,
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

  it(`after a removal, takes ${String(WRITES)} lookups within ${String(LOOKUP_BUDGET_MS)} ms over ${String(STORED_DRAFTS)} stored interviews`, () => {
    seedInterviewPairs(STORED_DRAFTS / 2);
    const stored = countInterviews();
    interviewDraftIsDirty("held-by-no-row");

    let lookupMs = 0;
    for (let write = 0; write < WRITES; write += 1) {
      applyInterviewHostDelete(`interview-first-${String(write)}`);
      const startedAt = performance.now();
      interviewDraftIsDirty("held-by-no-row");
      lookupMs += performance.now() - startedAt;
    }

    expect(countInterviews()).toBe(stored - WRITES);
    expect(lookupMs).toBeLessThan(LOOKUP_BUDGET_MS);
  }, 60_000);

  it(`after a landing write, takes ${String(WRITES)} lookups within ${String(LOOKUP_BUDGET_MS)} ms over ${String(LANDING_ROWS)} stored landing rows`, () => {
    seedLandingRows(LANDING_ROWS);
    landingDraftIsDirty("held-by-no-row");

    let lookupMs = 0;
    for (let write = 0; write < WRITES; write += 1) {
      rememberLandingBlobsOnHost("landing-0", [
        write.toString(16).padStart(64, "0"),
      ]);
      const startedAt = performance.now();
      landingDraftIsDirty("held-by-no-row");
      lookupMs += performance.now() - startedAt;
    }

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "landing-0")
        ?.confirmedHostBlobHashes,
    ).toHaveLength(WRITES);
    expect(lookupMs).toBeLessThan(LOOKUP_BUDGET_MS);
  }, 60_000);

  it(`after a landing keystroke, takes ${String(WRITES)} lookups within ${String(LOOKUP_BUDGET_MS)} ms over ${String(LANDING_ROWS)} stored landing rows`, () => {
    seedLandingRows(LANDING_ROWS);
    landingDraftIsDirty("held-by-no-row");

    let lookupMs = 0;
    for (let write = 0; write < WRITES; write += 1) {
      useLandingDraftStore
        .getState()
        .setDraftContent(
          "landing-0",
          typed(`keystroke ${String(write)}`),
          null,
        );
      const startedAt = performance.now();
      landingDraftIsDirty("held-by-no-row");
      lookupMs += performance.now() - startedAt;
    }

    expect(
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === "landing-0")?.content,
    ).toEqual(typed(`keystroke ${String(WRITES - 1)}`));
    expect(lookupMs).toBeLessThan(LOOKUP_BUDGET_MS);
  }, 60_000);
});
