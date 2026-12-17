import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { landingDraftKey } from "@/lib/persist";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  captureUnhandledRejections,
  drainRejections,
} from "@/lib/drafts/__tests__/unhandled-rejections";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  setDraftLocalDeleteListener,
  setDraftLocalEditListener,
  setDraftLocalFlushListener,
} from "@/lib/drafts/draft-local-edits";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { savedLandingDraftIds } from "./shared-landing-entry.fixture";

const OWNER_A = "quota-owner-a";
const OWNER_B = "quota-owner-b";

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
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  window.localStorage.clear();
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

it("brings back an edit that storage refused when its account is signed in again", async () => {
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

  await vi.waitFor(() =>
    expect(draftContent("quota-row")).toEqual(typed("edit storage refused")),
  );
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
    await drainRejections();
    expect(unhandled.seen).toEqual([]);

    bindOwner(ownerB);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    bindOwner(ownerA);
    expect(draftContent("quota-still-full-row")).toEqual(
      typed("edit storage refused"),
    );
    await drainRejections();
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
    await drainRejections();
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
