import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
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
import { STORE_KEYS, persistKey } from "@/lib/persist/keys";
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
import {
  MAX_LOCAL_ADOPTED_LANDING_MIRRORS,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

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
    streamClient: signallingDraftStreamClient(() => {
      subscribed.resolve();
    }),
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

function newChatDocument(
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

function landingDocument(draftId: string, revision: number): DraftDocument {
  return {
    ...documentFields(draftId, revision, {
      epicId: null,
      chatId: null,
      blockId: null,
    }),
    kind: "landing",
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
  useNewConversationModalStore.getState().resetForTests();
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

describe("a listing that moves a row to a new draft id", () => {
  it("composer: the row answers to the id the listing gave it", async () => {
    const address = { epicId: "epic-m", chatId: "chat-m" };
    const key = seedComposerRow(address, "composer-old", 1);
    await primeIndexes();

    await listDrafts(
      [
        {
          ...composerDocument("composer-new", 2, address),
          supersedes: "composer-old",
        },
      ],
      [],
    );
    const installed = useComposerDraftStore.getState().drafts[key];
    expect(installed?.draftId).toBe("composer-new");

    await listDrafts([], ["composer-old"]);
    expect(useComposerDraftStore.getState().drafts[key]).toBe(installed);

    await listDrafts([], ["composer-new"]);
    expect(useComposerDraftStore.getState().drafts[key]?.resetEpoch).toBe(
      (installed?.resetEpoch ?? 0) + 1,
    );
  });

  it("interview: the row answers to the id the listing gave it", async () => {
    const address = { epicId: "epic-m", chatId: "chat-mi" };
    const key = chatDraftKey(address);
    useInterviewDraftStore.setState({
      draftsByAddress: { [key]: { "block-1": storedInterview("iv-old", 1) } },
    });
    await primeIndexes();

    await listDrafts([interviewDocument("iv-new", 2, address, "block-1")], []);
    const blockDraft = () =>
      useInterviewDraftStore.getState().draftsByAddress[key]?.["block-1"];
    expect(blockDraft()?.draftId).toBe("iv-new");

    await listDrafts([], ["iv-old"]);
    expect(blockDraft()?.draftId).toBe("iv-new");

    await listDrafts([], ["iv-new"]);
    expect(blockDraft()).toBeUndefined();
  });

  it("new-chat: the patch answers to the id the listing gave it", async () => {
    useNewConversationModalStore.setState({
      draftPatchesByEpicId: { "epic-m": newChatPatch("nc-old") },
    });
    await primeIndexes();

    await listDrafts([newChatDocument("nc-new", 2, "epic-m")], []);
    const patch = () =>
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-m"];
    expect(patch()?.draftId).toBe("nc-new");

    await listDrafts([], ["nc-old"]);
    expect(patch()?.draftId).toBe("nc-new");

    await listDrafts([], ["nc-new"]);
    expect(patch()).toBeUndefined();
  });

  it("landing: a row a listing installed and acknowledged is found by its id", async () => {
    await primeIndexes();

    await listDrafts([landingDocument("landing-listed", 1)], []);
    const landingIds = () =>
      useLandingDraftStore.getState().drafts.map((draft) => draft.id);
    expect(landingIds()).toContain("landing-listed");

    await listDrafts([], ["landing-listed"]);
    expect(landingIds()).not.toContain("landing-listed");
  });
});

describe("two composer rows carrying one draft id", () => {
  it("rows loaded from saved data with a shared id: a host delete clears the first in record order and leaves the second", async () => {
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
    const saved = window.localStorage.getItem(COMPOSER_KEY);
    if (saved === null) throw new Error("the store persisted nothing");
    useComposerDraftStore.setState({ drafts: {} });
    window.localStorage.setItem(COMPOSER_KEY, saved);

    await useComposerDraftStore.persist.rehydrate();

    const loaded = useComposerDraftStore.getState().drafts;
    expect(Object.keys(loaded)).toEqual([first, second]);
    expect(loaded[first]?.draftId).toBe("shared-id");
    expect(loaded[second]?.draftId).toBe("shared-id");
    // A row read from saved data is dirty until the host acknowledges it, and
    // a dirty row keeps its content against a tombstone.
    useComposerDraftStore.setState((state) => ({
      drafts: Object.fromEntries(
        Object.entries(state.drafts).map(([key, row]) => [
          key,
          row === undefined
            ? row
            : { ...row, syncedGeneration: row.generation },
        ]),
      ),
    }));
    const firstLoaded = useComposerDraftStore.getState().drafts[first];
    const secondLoaded = useComposerDraftStore.getState().drafts[second];
    await primeIndexes();

    await listDrafts([], ["shared-id"]);

    const after = useComposerDraftStore.getState().drafts;
    expect(after[first]?.resetEpoch).toBe((firstLoaded?.resetEpoch ?? 0) + 1);
    expect(after[second]).toBe(secondLoaded);
  });
});

describe("a listing that adds or removes rows", () => {
  it("composer: a row installed at a new address answers to its id", async () => {
    const address = { epicId: "epic-a", chatId: "chat-a" };
    seedComposerRow(
      { epicId: "epic-a", chatId: "chat-other" },
      "composer-other",
      1,
    );
    await primeIndexes();

    await listDrafts([composerDocument("composer-added", 1, address)], []);
    const key = chatDraftKey(address);
    const installed = useComposerDraftStore.getState().drafts[key];
    expect(installed?.draftId).toBe("composer-added");

    await listDrafts([], ["composer-added"]);
    expect(useComposerDraftStore.getState().drafts[key]?.resetEpoch).toBe(
      (installed?.resetEpoch ?? 0) + 1,
    );
  });

  it("interview: deleting one interview leaves the other found by its id", async () => {
    const first = chatDraftKey({ epicId: "epic-r", chatId: "chat-1" });
    const second = chatDraftKey({ epicId: "epic-r", chatId: "chat-2" });
    useInterviewDraftStore.setState({
      draftsByAddress: {
        [first]: { "block-1": storedInterview("iv-first", 1) },
        [second]: { "block-1": storedInterview("iv-second", 1) },
      },
    });
    await primeIndexes();
    const blockAt = (key: string) =>
      useInterviewDraftStore.getState().draftsByAddress[key]?.["block-1"];

    await listDrafts([], ["iv-first"]);
    expect(blockAt(first)).toBeUndefined();
    expect(blockAt(second)?.draftId).toBe("iv-second");

    await listDrafts([], ["iv-second"]);
    expect(blockAt(second)).toBeUndefined();
  });

  it("new-chat: deleting one patch leaves the other found by its id", async () => {
    useNewConversationModalStore.setState({
      draftPatchesByEpicId: {
        "epic-1": newChatPatch("nc-first"),
        "epic-2": newChatPatch("nc-second"),
      },
    });
    await primeIndexes();
    const patches = () =>
      useNewConversationModalStore.getState().draftPatchesByEpicId;

    await listDrafts([], ["nc-first"]);
    expect(patches()["epic-1"]).toBeUndefined();
    expect(patches()["epic-2"]?.draftId).toBe("nc-second");

    await listDrafts([], ["nc-second"]);
    expect(patches()["epic-2"]).toBeUndefined();
  });

  it("landing: rows installed by one listing are each deleted by their id", async () => {
    await primeIndexes();

    await listDrafts(
      [landingDocument("landing-1", 1), landingDocument("landing-2", 1)],
      [],
    );
    const landingIds = () =>
      useLandingDraftStore.getState().drafts.map((draft) => draft.id);
    expect(landingIds()).toEqual(
      expect.arrayContaining(["landing-1", "landing-2"]),
    );

    await listDrafts([], ["landing-1"]);
    expect(landingIds()).not.toContain("landing-1");
    expect(landingIds()).toContain("landing-2");

    await listDrafts([], ["landing-2"]);
    expect(landingIds()).not.toContain("landing-2");
  });
});

describe("a listing whose writes reorder or evict rows", () => {
  it("interview: after a removal moves a chat behind another, a shared id still clears the first row in record order", async () => {
    const chatA = chatDraftKey({ epicId: "epic-o", chatId: "chat-a" });
    const chatB = chatDraftKey({ epicId: "epic-o", chatId: "chat-b" });
    useInterviewDraftStore.setState({
      draftsByAddress: {
        [chatA]: {
          a1: storedInterview("iv-x", 1),
          a2: storedInterview("iv-shared", 1),
        },
        [chatB]: { b1: storedInterview("iv-shared", 1) },
      },
    });
    await primeIndexes();

    await listDrafts([], ["iv-x"]);
    expect(
      Object.keys(useInterviewDraftStore.getState().draftsByAddress),
    ).toEqual([chatB, chatA]);

    await listDrafts([], ["iv-shared"]);
    const drafts = useInterviewDraftStore.getState().draftsByAddress;
    expect(drafts[chatB]?.b1).toBeUndefined();
    expect(drafts[chatA]?.a1).toBeUndefined();
    expect(drafts[chatA]?.a2?.draftId).toBe("iv-shared");
  });

  it("landing: after an install evicts the oldest mirror, a surviving row is deleted by its id", async () => {
    const ids = Array.from(
      { length: MAX_LOCAL_ADOPTED_LANDING_MIRRORS + 1 },
      (_, index) => `landing-m-${String(index)}`,
    );
    await primeIndexes();

    await listDrafts(
      ids.map((id, index) => ({
        ...landingDocument(id, 1),
        lastTouchedAt: index + 1,
      })),
      [],
    );
    const landingIds = () =>
      useLandingDraftStore.getState().drafts.map((draft) => draft.id);
    expect(landingIds()).toEqual(ids.slice(1));

    await listDrafts([], [ids[1] ?? ""]);
    expect(landingIds()).toEqual(ids.slice(2));
  });
});

describe("a listing whose writes move a shared id", () => {
  it("composer: a row leaving a shared id leaves the other holder answering to it", async () => {
    const first = seedComposerRow(
      { epicId: "epic-s", chatId: "chat-1" },
      "shared-d",
      1,
    );
    const second = seedComposerRow(
      { epicId: "epic-s", chatId: "chat-2" },
      "shared-d",
      1,
    );
    await primeIndexes();

    await listDrafts(
      [
        {
          ...composerDocument("moved-d", 2, {
            epicId: "epic-s",
            chatId: "chat-1",
          }),
          supersedes: "shared-d",
        },
      ],
      [],
    );
    const drafts = () => useComposerDraftStore.getState().drafts;
    const moved = drafts()[first];
    const other = drafts()[second];
    expect(moved?.draftId).toBe("moved-d");

    await listDrafts([], ["shared-d"]);
    expect(drafts()[second]?.resetEpoch).toBe((other?.resetEpoch ?? 0) + 1);
    expect(drafts()[first]).toBe(moved);
  });

  it("composer: a row arriving with an id another row holds answers after it in record order", async () => {
    const first = seedComposerRow(
      { epicId: "epic-s", chatId: "chat-1" },
      "held-d",
      1,
    );
    const arriving = { epicId: "epic-s", chatId: "chat-2" };
    await primeIndexes();

    await listDrafts([composerDocument("held-d", 2, arriving)], []);
    const drafts = () => useComposerDraftStore.getState().drafts;
    const second = chatDraftKey(arriving);
    const installed = drafts()[second];
    const firstBefore = drafts()[first];
    expect(installed?.draftId).toBe("held-d");
    expect(Object.keys(drafts())).toEqual([first, second]);

    await listDrafts([], ["held-d"]);
    expect(drafts()[first]?.resetEpoch).toBe(
      (firstBefore?.resetEpoch ?? 0) + 1,
    );
    expect(drafts()[second]).toBe(installed);
  });
});
