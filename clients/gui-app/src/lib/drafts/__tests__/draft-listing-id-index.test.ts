import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  composerDocument,
  listDrafts,
  seedComposerRow,
  savedDraftEntries,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import {
  resetLandingDraftRetirementsForTests,
  retireLandingDraft,
} from "@/lib/drafts/landing-draft-retirement";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  STORE_KEYS,
  persistKey,
  recordMapStorageKey,
} from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  composerDraftIsDirty,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

const COMPOSER_KEY = recordMapStorageKey(
  persistKey(STORE_KEYS.composerDraftByTask),
  "user-1",
);
const PRIMER_ID = "unrelated-draft";

/** Build the composer store's `DraftIdIndex` on its current `drafts` record. */
function primeComposerIndex(): void {
  composerDraftIsDirty(PRIMER_ID);
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  resetLandingDraftRetirementsForTests();
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
});

describe("a drafts listing finds a row under the id it holds now", () => {
  it("composer: a re-keyed row answers to its new id only", async () => {
    const address = { epicId: "epic-c", chatId: "chat-c" };
    const key = seedComposerRow(address, "composer-old", 1);
    primeComposerIndex();

    const row = useComposerDraftStore.getState().drafts[key];
    if (row === undefined) throw new Error("row vanished");
    useComposerDraftStore.setState((state) => ({
      drafts: { ...state.drafts, [key]: { ...row, draftId: "composer-new" } },
    }));
    const epochBefore = row.resetEpoch;

    // Hold `composer-old` as an unsettled retirement receipt so the listing
    // forwards its tombstone into `applyDelete` -> `applyComposerHostDelete`.
    retireLandingDraft("composer-old", null);
    await listDrafts([], ["composer-old"]);
    expect(useComposerDraftStore.getState().drafts[key]?.resetEpoch).toBe(
      epochBefore,
    );

    await listDrafts([], ["composer-new"]);
    expect(useComposerDraftStore.getState().drafts[key]?.resetEpoch).toBe(
      epochBefore + 1,
    );
  });
});

describe("a listing that moves a row to a new draft id", () => {
  it("composer: the row answers to the id the listing gave it", async () => {
    const address = { epicId: "epic-m", chatId: "chat-m" };
    const key = seedComposerRow(address, "composer-old", 1);
    primeComposerIndex();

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

    retireLandingDraft("composer-old", null);
    await listDrafts([], ["composer-old"]);
    expect(useComposerDraftStore.getState().drafts[key]).toBe(installed);

    await listDrafts([], ["composer-new"]);
    expect(useComposerDraftStore.getState().drafts[key]?.resetEpoch).toBe(
      (installed?.resetEpoch ?? 0) + 1,
    );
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
    const saved = savedDraftEntries(COMPOSER_KEY);
    expect(saved.size).toBeGreaterThan(0);
    useComposerDraftStore.setState({ drafts: {} });
    for (const [key, value] of saved) window.localStorage.setItem(key, value);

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
    primeComposerIndex();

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
    primeComposerIndex();

    await listDrafts([composerDocument("composer-added", 1, address)], []);
    const key = chatDraftKey(address);
    const installed = useComposerDraftStore.getState().drafts[key];
    expect(installed?.draftId).toBe("composer-added");

    await listDrafts([], ["composer-added"]);
    expect(useComposerDraftStore.getState().drafts[key]?.resetEpoch).toBe(
      (installed?.resetEpoch ?? 0) + 1,
    );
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
    primeComposerIndex();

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
    primeComposerIndex();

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
