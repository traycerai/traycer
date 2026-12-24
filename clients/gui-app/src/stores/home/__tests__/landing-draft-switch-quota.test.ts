import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { landingDraftKey } from "@/lib/persist";
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { captureUnhandledRejections } from "@/lib/drafts/__tests__/unhandled-rejections";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  setDraftLocalDeleteListener,
  setDraftLocalEditListener,
  setDraftLocalFlushListener,
} from "@/lib/drafts/draft-local-edits";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  LANDING_DRAFT_PERSIST_KEY,
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  moveOwnerEntryToSharedEntry,
  savedLandingDraftIds,
} from "./shared-landing-entry.fixture";

const OWNER_A = "quota-owner-a";
const OWNER_B = "quota-owner-b";
const ORIGIN_QUOTA = 5_000_000;
const FILLER_KEY = "unrelated-origin-data";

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
  bindOwner(null);
  resetLandingDraftsForTests();
  window.localStorage.clear();
  draftRuntimeRegistry.resetForTesting();
}

async function flushRejections(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  resetStores();
  setDraftLocalEditListener(() => undefined);
  setDraftLocalFlushListener(() => undefined);
  setDraftLocalDeleteListener(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  setDraftLocalEditListener(null);
  setDraftLocalFlushListener(null);
  setDraftLocalDeleteListener(null);
  resetStores();
});

function failStorageWritesFor(owner: string): void {
  const setItem: Storage["setItem"] = Reflect.get(Storage.prototype, "setItem");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key === landingDraftKey(owner))
      throw new DOMException("storage is full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
}

function draftContent(id: string) {
  return useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
    ?.content;
}

function originUnits(): number {
  let units = 0;
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key !== null)
      units += key.length + (window.localStorage.getItem(key)?.length ?? 0);
  }
  return units;
}

it("brings back an edit that storage refused when its account is signed in again", () => {
  bindOwner(OWNER_A);
  const store = useLandingDraftStore.getState();
  store.createDraftWithId("quota-row", null);
  store.setDraftContent("quota-row", typed("saved text"), null);
  failStorageWritesFor(OWNER_A);
  expect(() =>
    store.setDraftContent("quota-row", typed("edit storage refused"), null),
  ).toThrow();

  bindOwner(OWNER_B);
  expect(useLandingDraftStore.getState().drafts).toEqual([]);

  vi.restoreAllMocks();
  bindOwner(OWNER_A);

  expect(draftContent("quota-row")).toEqual(typed("edit storage refused"));
  expect(savedLandingDraftIds(landingDraftKey(OWNER_A))).toEqual(["quota-row"]);
});

it("keeps edits in memory without throwing or rejecting when returning while storage is still full", async () => {
  const ownerA = "quota-still-full-a";
  const ownerB = "quota-still-full-b";
  const unhandled = captureUnhandledRejections();
  try {
    bindOwner(ownerA);
    const store = useLandingDraftStore.getState();
    store.createDraftWithId("quota-still-full-row", null);
    store.setDraftContent("quota-still-full-row", typed("saved text"), null);
    failStorageWritesFor(ownerA);
    expect(() =>
      store.setDraftContent(
        "quota-still-full-row",
        typed("edit storage refused"),
        null,
      ),
    ).toThrow();

    bindOwner(ownerB);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);

    bindOwner(ownerA);
    expect(draftContent("quota-still-full-row")).toEqual(
      typed("edit storage refused"),
    );
    await flushRejections();
    expect(unhandled.seen).toEqual([]);

    bindOwner(ownerB);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    bindOwner(ownerA);
    expect(draftContent("quota-still-full-row")).toEqual(
      typed("edit storage refused"),
    );
    await flushRejections();
    expect(unhandled.seen).toEqual([]);

    vi.restoreAllMocks();
    bindOwner(ownerB);
    bindOwner(ownerA);
    expect(draftContent("quota-still-full-row")).toEqual(
      typed("edit storage refused"),
    );
    expect(savedLandingDraftIds(landingDraftKey(ownerA))).toEqual([
      "quota-still-full-row",
    ]);
  } finally {
    unhandled.stop();
  }
});

it("keeps A's edits across a rapid synchronous A -> B -> A -> C -> A switch", async () => {
  const ownerA = "quota-rapid-a";
  const ownerB = "quota-rapid-b";
  const ownerC = "quota-rapid-c";
  const unhandled = captureUnhandledRejections();
  try {
    bindOwner(ownerA);
    const store = useLandingDraftStore.getState();
    store.createDraftWithId("quota-rapid-row", null);
    store.setDraftContent("quota-rapid-row", typed("saved text"), null);
    failStorageWritesFor(ownerA);
    expect(() =>
      store.setDraftContent(
        "quota-rapid-row",
        typed("edit storage refused"),
        null,
      ),
    ).toThrow();

    bindOwner(ownerB);
    vi.restoreAllMocks();
    bindOwner(ownerA);
    bindOwner(ownerC);
    await flushRejections();
    bindOwner(ownerA);

    expect(draftContent("quota-rapid-row")).toEqual(
      typed("edit storage refused"),
    );
    expect(savedLandingDraftIds(landingDraftKey(ownerA))).toEqual([
      "quota-rapid-row",
    ]);
    expect(unhandled.seen).toEqual([]);
  } finally {
    unhandled.stop();
  }
});

function seedSharedDraft(id: string, text: string): void {
  const seeder = `quota-seed-${id}`;
  bindOwner(seeder);
  const store = useLandingDraftStore.getState();
  store.createDraftWithId(id, null);
  store.setDraftContent(id, typed(text), null);
  moveOwnerEntryToSharedEntry(seeder, LANDING_DRAFT_PERSIST_KEY);
  bindOwner(null);
}

function failAllStorageWrites(): void {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("storage is full", "QuotaExceededError");
  });
}

it("keeps a pre-update shared draft across a quota-full sign-in and zero-edit switch", () => {
  const ownerA = "quota-adopt-zero-a";
  const ownerB = "quota-adopt-zero-b";
  seedSharedDraft("draft-old-zero", "pre-update draft");

  failAllStorageWrites();
  bindOwner(ownerA);
  expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).not.toBeNull();

  bindOwner(ownerB);
  expect(useLandingDraftStore.getState().drafts).toEqual([]);

  vi.restoreAllMocks();
  bindOwner(ownerA);

  expect(draftContent("draft-old-zero")).toEqual(typed("pre-update draft"));
  expect(savedLandingDraftIds(landingDraftKey(ownerA))).toEqual([
    "draft-old-zero",
  ]);
  expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBeNull();
});

it("does not expose shared rows to either account until the copy fits after reload", async () => {
  const seedingOwner = "quota-reload-seed";
  bindOwner(seedingOwner);
  const store = useLandingDraftStore.getState();
  for (let index = 0; index < 300; index += 1) {
    const id = `quota-reload-${String(index)}`;
    store.createDraftWithId(id, null);
    store.setDraftContent(id, typed(`unclaimed text ${String(index)}`), null);
    if (index === 0) {
      store.setDraftIntro(id, {
        kind: "task",
        environment: {
          id: "personal",
          bucket: "personal",
          ownerId: null,
          hostId: null,
        },
        badgeColor: null,
        openedAt: 1,
        accountId: OWNER_A,
        hostId: null,
      });
    }
  }
  moveOwnerEntryToSharedEntry(seedingOwner, LANDING_DRAFT_PERSIST_KEY);
  bindOwner(null);
  const sharedBefore = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
  if (sharedBefore === null) throw new Error("expected the shared entry");
  const fill = ORIGIN_QUOTA - originUnits() - FILLER_KEY.length - 1_000;
  window.localStorage.setItem(FILLER_KEY, "x".repeat(fill));
  expect(ORIGIN_QUOTA - originUnits()).toBeLessThan(sharedBefore.length);

  bindOwner(OWNER_A);
  expect(useLandingDraftStore.getState().drafts.map(({ id }) => id)).toEqual([
    "quota-reload-0",
  ]);
  expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  bindOwner(OWNER_B);
  expect(useLandingDraftStore.getState().drafts).toEqual([]);

  resetLandingDraftsForTests();
  bindOwner(OWNER_B);
  await useLandingDraftStore.persist.rehydrate();
  expect(useLandingDraftStore.getState().drafts).toEqual([]);
  expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBe(
    sharedBefore,
  );

  resetLandingDraftsForTests();
  bindOwner(OWNER_A);
  await useLandingDraftStore.persist.rehydrate();
  expect(useLandingDraftStore.getState().drafts.map(({ id }) => id)).toEqual([
    "quota-reload-0",
  ]);
  expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBe(
    sharedBefore,
  );

  window.localStorage.removeItem(FILLER_KEY);
  resetLandingDraftsForTests();
  bindOwner(OWNER_A);
  await useLandingDraftStore.persist.rehydrate();
  expect(useLandingDraftStore.getState().drafts).toHaveLength(300);
  expect(draftContent("quota-reload-0")).toEqual(typed("unclaimed text 0"));
  expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBeNull();
});

it("keeps both a pre-update shared draft and an edit typed while full across switch and recovery", () => {
  const ownerA = "quota-adopt-edit-a";
  const ownerB = "quota-adopt-edit-b";
  seedSharedDraft("draft-old-edit", "pre-update draft");

  failAllStorageWrites();
  bindOwner(ownerA);
  const store = useLandingDraftStore.getState();
  expect(() => store.createDraftWithId("draft-new-edit", null)).toThrow();
  expect(() =>
    store.setDraftContent("draft-new-edit", typed("typed while full"), null),
  ).toThrow();
  expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).not.toBeNull();

  bindOwner(ownerB);
  expect(useLandingDraftStore.getState().drafts).toEqual([]);

  vi.restoreAllMocks();
  bindOwner(ownerA);

  expect(draftContent("draft-old-edit")).toEqual(typed("pre-update draft"));
  expect(draftContent("draft-new-edit")).toEqual(typed("typed while full"));
  expect(savedLandingDraftIds(landingDraftKey(ownerA)).sort()).toEqual([
    "draft-new-edit",
    "draft-old-edit",
  ]);
  expect(window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY)).toBeNull();
});

it("keeps image attachment hashes rooted in landingLiveImageRootHashes while held in unsavedByAccount after a quota-refused switch", () => {
  const ownerA = "quota-image-owner-a";
  const ownerB = "quota-image-owner-b";
  const imageHash = "cd".repeat(32);
  const imageContent: JsonContent = {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: { id: "img-1", hash: imageHash, byHashEligible: true },
      },
    ],
  };

  bindOwner(ownerA);
  failStorageWritesFor(ownerA);
  const store = useLandingDraftStore.getState();
  expect(() => store.createDraftWithId("quota-image-row", null)).toThrow();
  expect(() =>
    store.setDraftContent("quota-image-row", imageContent, null),
  ).toThrow();
  expect(landingLiveImageRootHashes().has(imageHash)).toBe(true);

  bindOwner(ownerB);
  expect(useLandingDraftStore.getState().drafts).toEqual([]);
  expect(landingLiveImageRootHashes().has(imageHash)).toBe(true);

  vi.restoreAllMocks();
  bindOwner(ownerA);
  expect(landingLiveImageRootHashes().has(imageHash)).toBe(true);
  store.deleteDraft("quota-image-row");
  expect(landingLiveImageRootHashes().has(imageHash)).toBe(false);
});
