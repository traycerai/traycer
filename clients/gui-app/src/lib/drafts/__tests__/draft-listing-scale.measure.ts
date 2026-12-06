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
 */
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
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
const STORED_DRAFTS = 10_000;
const TOMBSTONES = 1_000;
const BUDGET_MS = 250;
const WRITES = 100;
const LOOKUP_BUDGET_MS = 30;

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

/** `STORED_DRAFTS` split over the four stores; every id is `<store>-<n>`. */
function seedStores(): void {
  const perStore = STORED_DRAFTS / 4;

  seedComposerRows(perStore);

  const landingId = useLandingDraftStore.getState().createDraft(null);
  const landingSeed = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === landingId);
  if (landingSeed === undefined)
    throw new Error("createDraft installed no row");
  const landingRows: LandingDraftTab[] = [];
  for (let n = 0; n < perStore; n += 1) {
    landingRows.push({ ...landingSeed, id: `landing-${String(n)}` });
  }
  useLandingDraftStore.setState({ drafts: landingRows, activeDraftId: null });

  const interviews: Record<string, Record<string, StoredInterviewDraft>> = {};
  for (let n = 0; n < perStore; n += 1) {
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

function resetStores(): void {
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
  resetLandingDraftRetirementsForTests();
}

/** Milliseconds from the `drafts.list` answer to the `drafts.subscribe` call. */
async function timeTombstoneListing(): Promise<number> {
  const subscribed = Promise.withResolvers<number>();
  const session: IStreamSession = {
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
      subscribed.resolve(performance.now());
      return session;
    },
  } as never;
  const tombstones = Array.from({ length: TOMBSTONES }, (_, index) => ({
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
          drafts: [],
          tombstones,
          snapshotSeq: 1,
          scopeId: null,
        });
      },
    }) as never,
    streamClient,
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
});

describe("drafts listing cost against stored drafts", () => {
  it(`applies ${String(TOMBSTONES)} tombstones for unheld ids over ${String(STORED_DRAFTS)} stored drafts within ${String(BUDGET_MS)} ms`, async () => {
    seedStores();
    await timeTombstoneListing();
    resetStores();
    seedStores();

    const elapsedMs = await timeTombstoneListing();

    expect(elapsedMs).toBeLessThan(BUDGET_MS);
  }, 60_000);
});

describe("a lookup after a write that kept every draft id", () => {
  it(`takes ${String(WRITES)} lookups within ${String(LOOKUP_BUDGET_MS)} ms over ${String(STORED_DRAFTS)} stored composer rows`, () => {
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

    expect(lookupMs).toBeLessThan(LOOKUP_BUDGET_MS);
  }, 60_000);
});
