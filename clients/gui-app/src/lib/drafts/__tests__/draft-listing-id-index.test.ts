import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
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
import { STORE_KEYS, interviewDraftKey, persistKey } from "@/lib/persist/keys";
import {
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
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

const ACCOUNT_ID = "id-index-account";
const OWNER_HOST_ID = "host-owner";
const COMPOSER_KEY = persistKey(STORE_KEYS.composerDraftByTask);
const PRIMER_ID = "unrelated-draft";

let hostCounter = 0;

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function writesTo(
  setItem: { readonly mock: { readonly calls: ReadonlyArray<unknown[]> } },
  key: string,
): number {
  return setItem.mock.calls.filter((call) => call[0] === key).length;
}

/**
 * One `drafts.list` through a fresh session on its own host, answered with
 * `rows` and `tombstones`. Both are applied before the stream opens, so the
 * `drafts.subscribe` call is the bootstrap's own marker that the listing is
 * applied.
 */
async function listDrafts(
  rows: readonly DraftDocument[],
  tombstoneIds: readonly string[],
): Promise<void> {
  hostCounter += 1;
  const subscribed = Promise.withResolvers<void>();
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
      subscribed.resolve();
      return session;
    },
  } as never;
  acquireDraftMirrorSession({
    hostId: `host-id-index-${String(hostCounter)}`,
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
    streamClient,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  await subscribed.promise;
}

/** A listing for an id no store holds: it looks the id up in every store. */
function primeIndexes(): Promise<void> {
  return listDrafts([], [PRIMER_ID]);
}

function documentFields(
  draftId: string,
  revision: number,
  target: {
    readonly epicId: string;
    readonly chatId: string;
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

function composerDocument(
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

function interviewDocument(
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

/** A row installed through the store's own write, then made as a synced row. */
function seedComposerRow(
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

function storedInterview(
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

function newChatPatch(draftId: string): NewConversationModalDraftPatch {
  return {
    content: typed("new chat"),
    selection: null,
    settings: null,
    workspace: null,
    revision: 1,
    draftId,
    hostRevision: 1,
    lastTouchedAt: 1,
    generation: 1,
    syncedGeneration: 1,
    epicTitle: null,
    ownerHostId: OWNER_HOST_ID,
  };
}

beforeEach(async () => {
  hostCounter = 0;
  await resetTabRecoveryHistory();
  installFreshIndexedDb();
  Reflect.set(globalThis, "runnerHost", {
    windows: { windowId: "id-index-window" },
  });
  await configureTabRecoveryHistory(null);
  await configureTabRecoveryHistory(ACCOUNT_ID);
  useTabRecoveryHistory.setState({ entries: [], ready: true });
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
  resetLandingDraftRetirementsForTests();
  vi.restoreAllMocks();
});

describe("a drafts listing finds a row under the id it holds now", () => {
  it("composer: a re-keyed row answers to its new id only", async () => {
    const address = { epicId: "epic-c", chatId: "chat-c" };
    const key = seedComposerRow(address, "composer-old", 1);
    await primeIndexes();

    const row = useComposerDraftStore.getState().drafts[key];
    if (row === undefined) throw new Error("row vanished");
    useComposerDraftStore.setState((state) => ({
      drafts: { ...state.drafts, [key]: { ...row, draftId: "composer-new" } },
    }));
    const epochBefore = row.resetEpoch;

    await listDrafts([], ["composer-old"]);
    expect(useComposerDraftStore.getState().drafts[key]?.resetEpoch).toBe(
      epochBefore,
    );

    await listDrafts([], ["composer-new"]);
    expect(useComposerDraftStore.getState().drafts[key]?.resetEpoch).toBe(
      epochBefore + 1,
    );
  });

  it("interview: a re-keyed row answers to its new id only", async () => {
    const address = { epicId: "epic-i", chatId: "chat-i" };
    const key = chatDraftKey(address);
    useInterviewDraftStore.setState({
      draftsByAddress: { [key]: { "block-1": storedInterview("iv-old", 1) } },
    });
    await primeIndexes();

    useInterviewDraftStore.setState({
      draftsByAddress: { [key]: { "block-1": storedInterview("iv-new", 1) } },
    });

    await listDrafts([], ["iv-old"]);
    expect(
      useInterviewDraftStore.getState().draftsByAddress[key]?.["block-1"]
        ?.draftId,
    ).toBe("iv-new");

    await listDrafts([], ["iv-new"]);
    expect(
      useInterviewDraftStore.getState().draftsByAddress[key]?.["block-1"],
    ).toBeUndefined();
  });

  it("new-chat: a re-keyed patch answers to its new id only", async () => {
    useNewConversationModalStore.setState({
      draftPatchesByEpicId: { "epic-n": newChatPatch("nc-old") },
    });
    await primeIndexes();

    useNewConversationModalStore.setState({
      draftPatchesByEpicId: { "epic-n": newChatPatch("nc-new") },
    });

    await listDrafts([], ["nc-old"]);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-n"]
        ?.draftId,
    ).toBe("nc-new");

    await listDrafts([], ["nc-new"]);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-n"],
    ).toBeUndefined();
  });

  it("landing: a re-keyed row answers to its new id only", async () => {
    const created = useLandingDraftStore.getState().createDraft(null);
    await primeIndexes();

    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === created ? { ...draft, id: "landing-new" } : draft,
      ),
    }));
    const landingIds = () =>
      useLandingDraftStore.getState().drafts.map((draft) => draft.id);

    await listDrafts([], [created]);
    expect(landingIds()).toContain("landing-new");

    await listDrafts([], ["landing-new"]);
    expect(landingIds()).not.toContain("landing-new");
  });
});

describe("two composer rows carrying one draft id", () => {
  it("a host delete clears the first in record order and leaves the second", async () => {
    const first = seedComposerRow(
      { epicId: "epic-d", chatId: "chat-first" },
      "shared-id",
      1,
    );
    const second = seedComposerRow(
      { epicId: "epic-d", chatId: "chat-second" },
      "shared-id",
      1,
    );
    const rows = useComposerDraftStore.getState().drafts;
    const firstBefore = rows[first];
    const secondBefore = rows[second];
    expect(Object.keys(rows)).toEqual([first, second]);

    await listDrafts([], ["shared-id"]);

    const after = useComposerDraftStore.getState().drafts;
    expect(after[first]?.resetEpoch).toBe((firstBefore?.resetEpoch ?? 0) + 1);
    expect(after[second]).toBe(secondBefore);
  });
});

describe("a tombstone listed again for a composer row it already cleared", () => {
  it("writes nothing and leaves the row as the first listing left it", async () => {
    const address = { epicId: "epic-t", chatId: "chat-t" };
    const key = seedComposerRow(address, "composer-gone", 3);
    const epochBefore =
      useComposerDraftStore.getState().drafts[key]?.resetEpoch;
    if (epochBefore === undefined) throw new Error("row not seeded");
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    await listDrafts([], ["composer-gone"]);
    const cleared = useComposerDraftStore.getState().drafts[key];
    const firstWrites = writesTo(setItem, COMPOSER_KEY);
    setItem.mockClear();

    await listDrafts([], ["composer-gone"]);
    const secondWrites = writesTo(setItem, COMPOSER_KEY);
    setItem.mockClear();

    await listDrafts([], ["composer-gone"]);
    const thirdWrites = writesTo(setItem, COMPOSER_KEY);

    expect([firstWrites, secondWrites, thirdWrites]).toEqual([2, 0, 0]);
    expect(cleared?.resetEpoch).toBe(epochBefore + 1);
    expect(cleared?.content).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
    expect(useComposerDraftStore.getState().drafts[key]).toBe(cleared);
  });
});

describe("an acknowledgement that changes nothing", () => {
  it("writes the persisted composer store once for a listed synced row", async () => {
    const address = { epicId: "epic-w", chatId: "chat-w" };
    seedComposerRow(address, "composer-synced", 3);
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    await listDrafts([composerDocument("composer-synced", 3, address)], []);

    expect(writesTo(setItem, COMPOSER_KEY)).toBe(1);
  });

  it("saves an interview row once for a listed synced row", async () => {
    const address = { epicId: "epic-w", chatId: "chat-iv" };
    useInterviewDraftStore.setState({
      draftsByAddress: {
        [chatDraftKey(address)]: { "block-1": storedInterview("iv-synced", 3) },
      },
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    await listDrafts(
      [interviewDocument("iv-synced", 3, address, "block-1")],
      [],
    );

    expect(
      writesTo(
        setItem,
        interviewDraftKey(address.epicId, address.chatId, "block-1"),
      ),
    ).toBe(1);
  });
});
