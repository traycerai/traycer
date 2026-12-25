import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { landingDraftKey } from "@/lib/persist";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  landingDocument,
  OWNER_HOST_ID,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  setDraftLocalDeleteListener,
  setDraftLocalEditListener,
  setDraftLocalFlushListener,
} from "@/lib/drafts/draft-local-edits";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { setMobileApp } from "@/lib/mobile-app";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useTabsStore } from "@/stores/tabs/store";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import {
  adoptLandingDraft,
  applyLandingHostDocument,
  isOpenLandingDraft,
  LANDING_DRAFT_PERSIST_KEY,
  landingDraftRememberSynced,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  editSavedLandingState,
  moveOwnerEntryToSharedEntry,
  savedLandingDraftIds,
  savedLandingState,
} from "./shared-landing-entry.fixture";

const OWNER_A = "adoption-owner-a";
const OWNER_B = "adoption-owner-b";
const SEEDING_OWNER = "adoption-seeding-owner";
const SHARED_DEVICE_ONLY_KEY = `${LANDING_DRAFT_PERSIST_KEY}:device-only`;

function bindOwner(userId: string | null): void {
  useAuthStore.setState(
    userId === null
      ? { status: "signed-out", profile: null, contextMetadata: null }
      : {
          status: "signed-in",
          profile: { userId, userName: userId, email: "" },
          contextMetadata: { userId, username: userId },
        },
  );
}

function resetStores(): void {
  setMobileApp(false);
  bindOwner(null);
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  __resetTabSyncCoordinatorForTesting();
  window.localStorage.clear();
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
  draftRuntimeRegistry.resetForTesting();
}

beforeEach(() => {
  resetStores();
  setDraftLocalEditListener(() => undefined);
  setDraftLocalFlushListener(() => undefined);
  setDraftLocalDeleteListener(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  setDraftLocalEditListener(null);
  setDraftLocalFlushListener(null);
  setDraftLocalDeleteListener(null);
  resetDraftMirrorCoordinatorForTests();
  resetStores();
});

function introFor(accountId: string | null): LandingDraftIntro {
  return {
    kind: "task",
    environment: {
      id: "personal",
      bucket: "personal",
      ownerId: null,
      hostId: null,
    },
    badgeColor: null,
    openedAt: 1,
    accountId,
    hostId: null,
  };
}

interface SharedRow {
  readonly id: string;
  readonly text: string;
  /** A New task marker naming this account (`null`: signed out). */
  readonly introFor?: string | null;
  /** The account the draft's given-back sandbox was returned under. */
  readonly returnedFor?: string;
  /** Saved as already synced with the host at revision 1. */
  readonly synced?: true;
  readonly closed?: true;
}

/**
 * The entry the build before per-account drafts left behind: the real store
 * writes `rows` under a throwaway account, and its two keys become the shared
 * ones. Ends signed out with nothing in memory. Call it once per test, after
 * any owner's own entry is saved: binding the throwaway account would adopt an
 * earlier shared entry.
 */
function seedSharedEntry(rows: readonly SharedRow[]): void {
  bindOwner(SEEDING_OWNER);
  const store = useLandingDraftStore.getState();
  for (const row of rows) {
    store.createDraftWithId(row.id, null);
    store.setDraftContent(row.id, typed(row.text), null);
    if (row.introFor !== undefined)
      store.setDraftIntro(row.id, introFor(row.introFor));
    if (row.returnedFor !== undefined)
      store.setDraftReturnedSandbox(row.id, {
        target: STAGED_NEW_TARGET,
        clientRequestId: null,
        userId: row.returnedFor,
      });
    if (row.synced === true) {
      adoptLandingDraft(row.id, OWNER_HOST_ID);
      const saved = rowOf(row.id);
      if (saved === undefined) throw new Error(`${row.id} was not created`);
      landingDraftRememberSynced(row.id, 1, saved.generation, {
        ownerHostId: OWNER_HOST_ID,
      });
    }
    if (row.closed === true) store.closeDraft(row.id);
  }
  moveOwnerEntryToSharedEntry(SEEDING_OWNER, LANDING_DRAFT_PERSIST_KEY);
  bindOwner(null);
}

function rowOf(id: string) {
  return useLandingDraftStore.getState().drafts.find((row) => row.id === id);
}

function draftIds(): string[] {
  return useLandingDraftStore
    .getState()
    .drafts.map(({ id }) => id)
    .sort();
}

function sharedIds(): string[] {
  return savedLandingDraftIds(LANDING_DRAFT_PERSIST_KEY).sort();
}

function savedIds(owner: string): string[] {
  return savedLandingDraftIds(landingDraftKey(owner)).sort();
}

function expectSharedEntryGone(): void {
  expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBeNull();
  expect(window.localStorage.getItem(SHARED_DEVICE_ONLY_KEY)).toBeNull();
}

async function reloadAccountDrafts(
  expectedOpenIds: readonly string[],
): Promise<void> {
  const savedStorage = Array.from(
    { length: window.localStorage.length },
    (_, index) => {
      const key = window.localStorage.key(index);
      return key === null
        ? null
        : ([key, window.localStorage.getItem(key)] as const);
    },
  ).filter((entry) => entry !== null);
  resetDraftMirrorCoordinatorForTests();
  __resetTabSyncCoordinatorForTesting();
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  window.localStorage.clear();
  for (const [key, value] of savedStorage) {
    if (value !== null) window.localStorage.setItem(key, value);
  }
  const ready = Promise.resolve();
  installTabSyncCoordinator({ readyPromise: ready });
  await ready;
  await useLandingDraftStore.persist.rehydrate();
  await useTabsStore.persist.rehydrate();
  await vi.waitFor(() =>
    expect(
      useTabsStore
        .getState()
        .stripOrder.map(({ id }) => id)
        .sort(),
    ).toEqual([...expectedOpenIds].sort()),
  );
}

it("adopts own-marked and unmarked rows once, and a second load or a switch away and back adds no copy", async () => {
  seedSharedEntry([
    { id: "own-intro", text: "intro text", introFor: OWNER_A },
    { id: "plain", text: "plain text" },
    { id: "own-returned", text: "returned text", returnedFor: OWNER_A },
  ]);
  const ids = ["own-intro", "own-returned", "plain"];
  expect(sharedIds()).toEqual(ids);

  bindOwner(OWNER_A);

  expect(draftIds()).toEqual(ids);
  expect(rowOf("plain")?.content).toEqual(typed("plain text"));
  expect(rowOf("own-intro")?.content).toEqual(typed("intro text"));
  expect(rowOf("own-intro")?.intro?.accountId).toBe(OWNER_A);
  expect(rowOf("own-returned")?.returnedSandbox?.userId).toBe(OWNER_A);
  expect(savedIds(OWNER_A)).toEqual(ids);
  expectSharedEntryGone();

  await useLandingDraftStore.persist.rehydrate();
  expect(draftIds()).toEqual(ids);
  expect(savedIds(OWNER_A)).toEqual(ids);

  bindOwner(OWNER_B);
  expect(draftIds()).toEqual([]);
  bindOwner(OWNER_A);
  expect(draftIds()).toEqual(ids);
  expect(savedIds(OWNER_A)).toEqual(ids);
  expectSharedEntryGone();
});

it("folds the shared browser entry once, then restores its front and a newly opened draft", async () => {
  setMobileApp(false);
  const ids = ["old-tab-0", "old-tab-1", "old-tab-2", "old-tab-3", "old-tab-4"];
  seedSharedEntry(
    ids.map((id, index) => ({
      id,
      text: `shared synced text ${String(index)}`,
    })),
  );
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await vi.waitFor(() =>
    expect(useTabsStore.getState().stripOrder).toEqual([]),
  );

  bindOwner(OWNER_A);

  const openAfterFirstStart = useLandingDraftStore
    .getState()
    .drafts.filter(isOpenLandingDraft)
    .map(({ id }) => id);
  expect(openAfterFirstStart).toEqual(["old-tab-4"]);
  expect(useTabsStore.getState().stripOrder.map(({ id }) => id)).toEqual([
    "old-tab-4",
  ]);
  for (const [index, id] of ids.entries()) {
    const row = rowOf(id);
    expect(row?.content).toEqual(typed(`shared synced text ${String(index)}`));
    if (id === "old-tab-4") {
      expect(row?.closedOnThisDevice).not.toBe(true);
    } else {
      expect(row?.closedOnThisDevice).toBe(true);
    }
  }

  const newlyOpened = useLandingDraftStore.getState().createDraft(null);
  useLandingDraftStore
    .getState()
    .setDraftContent(newlyOpened, typed("opened after first start"), null);
  const saved = window.localStorage.getItem(landingDraftKey(OWNER_A));
  if (saved === null) throw new Error("expected the account draft entry");
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  window.localStorage.setItem(landingDraftKey(OWNER_A), saved);
  await useLandingDraftStore.persist.rehydrate();
  await useTabsStore.persist.rehydrate();

  expect(
    useLandingDraftStore
      .getState()
      .drafts.filter(isOpenLandingDraft)
      .map(({ id }) => id)
      .sort(),
  ).toEqual(["old-tab-4", newlyOpened].sort());
  expect(
    useTabsStore
      .getState()
      .stripOrder.map(({ id }) => id)
      .sort(),
  ).toEqual(["old-tab-4", newlyOpened].sort());
});

it.each([
  {
    label: "active draft with inline markers",
    activeIndex: 127,
    resumeIndex: null,
    expectedIndex: 127,
    deviceOnlyIntro: true,
  },
  {
    label: "resume draft",
    activeIndex: null,
    resumeIndex: 111,
    expectedIndex: 111,
    deviceOnlyIntro: false,
  },
  {
    label: "newest draft",
    activeIndex: null,
    resumeIndex: null,
    expectedIndex: 299,
    deviceOnlyIntro: false,
  },
])(
  "folds an interrupted account write to its $label instead of restoring 300 open rows",
  async ({ activeIndex, resumeIndex, expectedIndex, deviceOnlyIntro }) => {
    setMobileApp(false);
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    bindOwner(OWNER_A);
    const ids = Array.from(
      { length: 300 },
      (_, index) => `interrupted-${String(index)}`,
    );
    for (const id of ids) {
      useLandingDraftStore.getState().createDraftWithId(id, null);
      useLandingDraftStore
        .getState()
        .setDraftContent(id, typed(`typed ${id}`), null);
      useLandingDraftStore.getState().openDraft(id);
    }
    useLandingDraftStore.setState({
      activeDraftId: activeIndex === null ? null : ids[activeIndex],
      resumeDraftId: resumeIndex === null ? null : ids[resumeIndex],
    });
    const key = landingDraftKey(OWNER_A);
    const saved = window.localStorage.getItem(key);
    if (saved === null)
      throw new Error("expected the interrupted account entry");
    const parsed: unknown = JSON.parse(saved);
    if (
      !isRecord(parsed) ||
      !isRecord(parsed.state) ||
      !Array.isArray(parsed.state.drafts)
    )
      throw new Error("expected account draft rows");
    const { severalDraftTabs: _marker, ...legacyState } = parsed.state;
    const legacyRows = parsed.state.drafts.map((row) => {
      if (!isRecord(row)) throw new Error("expected a draft row");
      const { closedOnThisDevice: _closedOnThisDevice, ...legacy } = row;
      return { ...legacy, closed: false };
    });
    const introRows = deviceOnlyIntro
      ? legacyRows
          .slice(0, 3)
          .map((row) => ({ ...row, intro: introFor(OWNER_A) }))
      : [];
    const sharedRows = deviceOnlyIntro ? legacyRows.slice(3) : legacyRows;
    window.localStorage.setItem(
      key,
      JSON.stringify({
        ...parsed,
        state: { ...legacyState, drafts: sharedRows },
      }),
    );
    if (introRows.length > 0)
      window.localStorage.setItem(
        `${key}:device-only`,
        JSON.stringify(introRows),
      );
    bindOwner(null);
    useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    bindOwner(OWNER_A);
    await useLandingDraftStore.persist.rehydrate();

    expect(draftIds()).toHaveLength(300);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.filter(isOpenLandingDraft)
        .map(({ id }) => id),
    ).toEqual([ids[expectedIndex]]);
    await vi.waitFor(() =>
      expect(useTabsStore.getState().stripOrder.map(({ id }) => id)).toEqual([
        ids[expectedIndex],
      ]),
    );
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === ids[expectedIndex])?.content,
    ).toEqual(typed(`typed ${ids[expectedIndex]}`));

    await reloadAccountDrafts([ids[expectedIndex]]);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.filter(isOpenLandingDraft)
        .map(({ id }) => id),
    ).toEqual([ids[expectedIndex]]);
    useLandingDraftStore.getState().openDraft(ids[5]);
    useLandingDraftStore.getState().openDraft(ids[6]);
    const savedAfterIntentionalOpens = window.localStorage.getItem(
      landingDraftKey(OWNER_A),
    );
    if (savedAfterIntentionalOpens === null)
      throw new Error("expected saved account rows after opening drafts");
    window.localStorage.setItem(
      landingDraftKey(OWNER_A),
      savedAfterIntentionalOpens,
    );
    await reloadAccountDrafts([ids[expectedIndex], ids[5], ids[6]]);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.filter(isOpenLandingDraft)
        .map(({ id }) => id)
        .sort(),
    ).toEqual([ids[expectedIndex], ids[5], ids[6]].sort());
  },
);

it("keeps the front tab when a marked account adopts open shared rows", async () => {
  setMobileApp(false);
  bindOwner(OWNER_A);
  for (const [id, textValue] of [
    ["own-background", "own background text"],
    ["own-front", "own front text"],
  ] as const) {
    useLandingDraftStore.getState().createDraftWithId(id, null);
    useLandingDraftStore.getState().setDraftContent(id, typed(textValue), null);
    useLandingDraftStore.getState().openDraft(id);
  }
  expect(useLandingDraftStore.getState().activeDraftId).toBe("own-front");
  expect(
    useLandingDraftStore
      .getState()
      .drafts.filter(isOpenLandingDraft)
      .map(({ id }) => id),
  ).toEqual(["own-background", "own-front"]);
  seedSharedEntry([
    { id: "shared-one", text: "shared one text" },
    { id: "shared-two", text: "shared two text" },
  ]);

  const accountKey = landingDraftKey(OWNER_A);
  const savedAccount = window.localStorage.getItem(accountKey);
  const shared = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
  if (savedAccount === null || shared === null)
    throw new Error("expected both saved draft entries");
  expect(savedLandingState(accountKey).severalDraftTabs).toBe(true);
  resetDraftMirrorCoordinatorForTests();
  __resetTabSyncCoordinatorForTesting();
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  window.localStorage.setItem(accountKey, savedAccount);
  window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, shared);
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  bindOwner(OWNER_A);
  await useLandingDraftStore.persist.rehydrate();
  await useTabsStore.persist.rehydrate();

  expect(useTabsStore.getState().stripOrder.map(({ id }) => id)).toEqual([
    "own-front",
  ]);
  expect(
    useLandingDraftStore
      .getState()
      .drafts.filter(isOpenLandingDraft)
      .map(({ id }) => id),
  ).toEqual(["own-front"]);
  for (const [id, content] of [
    ["own-background", "own background text"],
    ["own-front", "own front text"],
    ["shared-one", "shared one text"],
    ["shared-two", "shared two text"],
  ] as const) {
    expect(rowOf(id)?.content).toEqual(typed(content));
  }
  expect(rowOf("own-background")?.closedOnThisDevice).toBe(true);
  expect(rowOf("shared-one")?.closedOnThisDevice).toBe(true);
  expect(rowOf("shared-two")?.closedOnThisDevice).toBe(true);

  const savedRows = savedLandingState(accountKey).drafts;
  if (!Array.isArray(savedRows)) throw new Error("expected saved account rows");
  for (const row of savedRows) {
    if (!isRecord(row) || typeof row.id !== "string")
      throw new Error("expected saved draft rows");
    if (row.id.startsWith("shared-")) {
      expect(row.closedOnThisDevice).toBeUndefined();
    }
  }
});

it("leaves a row marked by another account's intro in the shared entry until that account loads", () => {
  seedSharedEntry([
    { id: "for-b", text: "b's task", introFor: OWNER_B },
    { id: "mine", text: "a's text" },
  ]);

  bindOwner(OWNER_A);

  expect(draftIds()).toEqual(["mine"]);
  expect(savedIds(OWNER_A)).toEqual(["mine"]);
  expect(sharedIds()).toEqual(["for-b"]);

  bindOwner(OWNER_B);

  expect(draftIds()).toEqual(["for-b"]);
  expect(rowOf("for-b")?.content).toEqual(typed("b's task"));
  expect(savedIds(OWNER_B)).toEqual(["for-b"]);
  expectSharedEntryGone();
  expect(savedIds(OWNER_A)).toEqual(["mine"]);
});

it("leaves a row marked only by another account's returned sandbox in the shared entry until that account loads", () => {
  seedSharedEntry([
    { id: "for-b", text: "b's sandbox text", returnedFor: OWNER_B },
    { id: "mine", text: "a's text" },
  ]);

  bindOwner(OWNER_A);

  expect(draftIds()).toEqual(["mine"]);
  expect(sharedIds()).toEqual(["for-b"]);

  bindOwner(OWNER_B);

  expect(draftIds()).toEqual(["for-b"]);
  expect(rowOf("for-b")?.returnedSandbox?.userId).toBe(OWNER_B);
  expect(savedIds(OWNER_B)).toEqual(["for-b"]);
  expectSharedEntryGone();
});

it("loses and doubles no row when the shared entry's rewrite fails once after the owner's entry was written", async () => {
  seedSharedEntry([
    { id: "crash-plain", text: "plain text" },
    { id: "crash-intro", text: "intro text", introFor: OWNER_A },
  ]);
  const ids = ["crash-intro", "crash-plain"];
  const setItem: Storage["setItem"] = Reflect.get(Storage.prototype, "setItem");
  const removeItem: Storage["removeItem"] = Reflect.get(
    Storage.prototype,
    "removeItem",
  );
  let failed = false;
  const failOnce = (key: string): void => {
    if (key !== LANDING_DRAFT_PERSIST_KEY || failed) return;
    failed = true;
    throw new DOMException("write failed", "QuotaExceededError");
  };
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    failOnce(key);
    setItem.call(this, key, value);
  });
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
    this: Storage,
    key: string,
  ) {
    failOnce(key);
    removeItem.call(this, key);
  });

  bindOwner(OWNER_A);

  expect(failed).toBe(true);
  expect([...new Set([...savedIds(OWNER_A), ...sharedIds()])].sort()).toEqual(
    ids,
  );

  await useLandingDraftStore.persist.rehydrate();

  expect(draftIds()).toEqual(ids);
  expect(savedIds(OWNER_A)).toEqual(ids);
  expectSharedEntryGone();
});

it("ends a row the host also returns as one draft with the host's newer revision", () => {
  seedSharedEntry([{ id: "also-on-host", text: "old text", synced: true }]);
  bindOwner(OWNER_A);
  expect(rowOf("also-on-host")?.hostRevision).toBe(1);

  const host = landingDocument("also-on-host", 2, "edited elsewhere");
  expect(applyLandingHostDocument(host, host.portable.content)).toBe(true);

  expect(draftIds()).toEqual(["also-on-host"]);
  expect(rowOf("also-on-host")?.content).toEqual(typed("edited elsewhere"));
  expect(rowOf("also-on-host")?.hostRevision).toBe(2);
  expect(savedIds(OWNER_A)).toEqual(["also-on-host"]);
});

it("ends a row the host also returns as one draft with the local edit the host has not seen", () => {
  seedSharedEntry([{ id: "also-on-host", text: "typed here, never synced" }]);
  bindOwner(OWNER_A);

  const host = landingDocument("also-on-host", 2, "older on the host");
  expect(applyLandingHostDocument(host, host.portable.content)).toBe(true);

  expect(draftIds()).toEqual(["also-on-host"]);
  expect(rowOf("also-on-host")?.content).toEqual(
    typed("typed here, never synced"),
  );
  expect(rowOf("also-on-host")?.adoption).toEqual({
    state: "adopted",
    hostId: OWNER_HOST_ID,
  });
});

it("still loads the owner's own entry when the shared entry is not JSON, and leaves the shared entry as it was", () => {
  bindOwner(OWNER_A);
  const store = useLandingDraftStore.getState();
  store.createDraftWithId("own-row", null);
  store.setDraftContent("own-row", typed("own text"), null);
  bindOwner(null);
  expect(draftIds()).toEqual([]);
  window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, "{not json");

  bindOwner(OWNER_A);

  expect(draftIds()).toEqual(["own-row"]);
  expect(rowOf("own-row")?.content).toEqual(typed("own text"));
  expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBe(
    "{not json",
  );
});

it("keeps the owner's own row when a shared row has the same id", () => {
  bindOwner(OWNER_A);
  const store = useLandingDraftStore.getState();
  store.createDraftWithId("same-id", null);
  store.setDraftContent("same-id", typed("owner's text"), null);
  bindOwner(null);
  seedSharedEntry([{ id: "same-id", text: "shared text" }]);

  bindOwner(OWNER_A);

  expect(draftIds()).toEqual(["same-id"]);
  expect(rowOf("same-id")?.content).toEqual(typed("owner's text"));
  expect(savedIds(OWNER_A)).toEqual(["same-id"]);
  expectSharedEntryGone();
});

it("keeps an adopted closed row closed, and keeps it closed when the host's closed copy arrives", async () => {
  seedSharedEntry([{ id: "put-away", text: "closed text", closed: true }]);

  bindOwner(OWNER_A);

  const adopted = rowOf("put-away");
  expect(adopted?.closed).toBe(true);
  expect(adopted !== undefined && isOpenLandingDraft(adopted)).toBe(false);
  expect(useLandingDraftStore.getState().activeDraftId).not.toBe("put-away");
  expectSharedEntryGone();

  const open = landingDocument("put-away", 2, "closed text");
  const host = { ...open, portable: { ...open.portable, closed: true } };
  expect(applyLandingHostDocument(host, host.portable.content)).toBe(true);
  await useLandingDraftStore.persist.rehydrate();

  expect(draftIds()).toEqual(["put-away"]);
  expect(rowOf("put-away")?.closed).toBe(true);
  expect(useLandingDraftStore.getState().activeDraftId).not.toBe("put-away");
});

const HOST_ONLY_DRAFT = {
  id: "host-only",
  adoptionHostId: "host-elsewhere",
  closed: false,
};

it("carries the shared entry's omitted drafts and selection to the first account that loads", () => {
  seedSharedEntry([{ id: "chosen", text: "chosen text" }]);
  editSavedLandingState(LANDING_DRAFT_PERSIST_KEY, {
    omittedDrafts: [HOST_ONLY_DRAFT],
    activeDraftId: "chosen",
    resumeDraftId: "chosen",
  });

  bindOwner(OWNER_A);

  const state = useLandingDraftStore.getState();
  expect([...state.omittedDrafts.keys()]).toEqual(["host-only"]);
  expect(state.activeDraftId).toBe("chosen");
  expect(state.resumeDraftId).toBe("chosen");
  expect(savedLandingState(landingDraftKey(OWNER_A))).toMatchObject({
    omittedDrafts: [HOST_ONLY_DRAFT],
    activeDraftId: "chosen",
    resumeDraftId: "chosen",
  });
});

it("keeps the selection an account already had when the shared entry's omitted drafts arrive", () => {
  bindOwner(OWNER_A);
  const store = useLandingDraftStore.getState();
  store.createDraftWithId("own-row", null);
  store.setDraftContent("own-row", typed("own text"), null);
  bindOwner(null);
  seedSharedEntry([{ id: "chosen", text: "chosen text" }]);
  editSavedLandingState(LANDING_DRAFT_PERSIST_KEY, {
    omittedDrafts: [HOST_ONLY_DRAFT],
    activeDraftId: "chosen",
  });

  bindOwner(OWNER_A);

  expect(draftIds()).toEqual(["chosen", "own-row"]);
  expect(useLandingDraftStore.getState().activeDraftId).toBe("own-row");
  expect([...useLandingDraftStore.getState().omittedDrafts.keys()]).toEqual([
    "host-only",
  ]);
});

it("adopts omitted drafts and clears the shared entry when drafts is empty", () => {
  seedSharedEntry([{ id: "trimmed", text: "trimmed text" }]);
  editSavedLandingState(LANDING_DRAFT_PERSIST_KEY, {
    drafts: [],
    omittedDrafts: [HOST_ONLY_DRAFT],
    activeDraftId: null,
    resumeDraftId: null,
  });

  bindOwner(OWNER_A);

  expect([...useLandingDraftStore.getState().omittedDrafts.keys()]).toEqual([
    "host-only",
  ]);
  expect(savedLandingState(landingDraftKey(OWNER_A))).toMatchObject({
    omittedDrafts: [HOST_ONLY_DRAFT],
  });
  expectSharedEntryGone();
});

it("keeps another account's remaining device-only row private and preserves its selection when partially adopting", () => {
  seedSharedEntry([
    { id: "for-a", text: "a text" },
    { id: "for-b-intro", text: "b intro text", introFor: OWNER_B },
  ]);
  editSavedLandingState(LANDING_DRAFT_PERSIST_KEY, {
    activeDraftId: "for-b-intro",
    resumeDraftId: "for-b-intro",
  });

  bindOwner(OWNER_A);

  expect(draftIds()).toEqual(["for-a"]);
  expect(savedLandingState(LANDING_DRAFT_PERSIST_KEY)).toMatchObject({
    drafts: [],
    activeDraftId: "for-b-intro",
    resumeDraftId: "for-b-intro",
  });
  expect(window.localStorage.getItem(SHARED_DEVICE_ONLY_KEY)).not.toBeNull();
  expect(sharedIds()).toEqual(["for-b-intro"]);

  bindOwner(OWNER_B);

  expect(draftIds()).toEqual(["for-b-intro"]);
  expect(rowOf("for-b-intro")?.intro?.accountId).toBe(OWNER_B);
  expect(useLandingDraftStore.getState().activeDraftId).toBe("for-b-intro");
  expect(useLandingDraftStore.getState().resumeDraftId).toBe("for-b-intro");
  expect(savedLandingState(landingDraftKey(OWNER_B))).toMatchObject({
    activeDraftId: "for-b-intro",
    resumeDraftId: "for-b-intro",
  });
  expectSharedEntryGone();
});

it("rolls back the owner's adopted draft when saving the remaining shared entry throws QuotaExceededError", () => {
  seedSharedEntry([
    { id: "shared-plain", text: "plain text" },
    { id: "for-b", text: "b intro text", introFor: OWNER_B },
  ]);
  const setItem: Storage["setItem"] = Reflect.get(Storage.prototype, "setItem");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key === LANDING_DRAFT_PERSIST_KEY) {
      throw new DOMException("storage is full", "QuotaExceededError");
    }
    setItem.call(this, key, value);
  });

  bindOwner(OWNER_A);

  expect(draftIds()).toEqual([]);
  expect(savedIds(OWNER_A)).toEqual([]);
  expect(sharedIds()).toEqual(["for-b", "shared-plain"]);

  vi.restoreAllMocks();
  bindOwner(OWNER_B);

  expect(draftIds()).toEqual(["for-b", "shared-plain"]);
  expect(savedIds(OWNER_B)).toEqual(["for-b", "shared-plain"]);
  expectSharedEntryGone();

  bindOwner(OWNER_A);
  expect(draftIds()).toEqual([]);
  expect(savedIds(OWNER_A)).toEqual([]);
});

it("does not reopen an omitted draft whose close is requested when the shared entry holds an open row with the same id", () => {
  const closingOmitted = {
    id: "closing-draft",
    adoptionHostId: OWNER_HOST_ID,
    closed: "requested" as const,
  };
  window.localStorage.setItem(
    landingDraftKey(OWNER_A),
    JSON.stringify({
      version: 1,
      state: {
        drafts: [],
        omittedDrafts: [closingOmitted],
        activeDraftId: null,
        resumeDraftId: null,
      },
    }),
  );
  seedSharedEntry([{ id: "closing-draft", text: "open text" }]);
  editSavedLandingState(LANDING_DRAFT_PERSIST_KEY, {
    activeDraftId: "closing-draft",
    resumeDraftId: "closing-draft",
  });

  bindOwner(OWNER_A);

  expect(draftIds()).toEqual([]);
  expect(
    useLandingDraftStore.getState().omittedDrafts.get("closing-draft"),
  ).toEqual({ ...closingOmitted, closedOnThisDevice: true });
  expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
  expect(useLandingDraftStore.getState().resumeDraftId).toBeNull();
  expect(savedLandingState(landingDraftKey(OWNER_A))).toMatchObject({
    drafts: [],
    omittedDrafts: [closingOmitted],
  });
  expectSharedEntryGone();
});
