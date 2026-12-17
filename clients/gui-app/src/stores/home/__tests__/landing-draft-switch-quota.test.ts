import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { landingDraftKey } from "@/lib/persist";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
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

it("brings back an edit that storage refused when its account is signed in again", async () => {
  bindOwner(OWNER_A);
  const store = useLandingDraftStore.getState();
  store.createDraftWithId("quota-row", null);
  store.setDraftContent("quota-row", typed("saved text"), null);
  const setItem: Storage["setItem"] = Reflect.get(Storage.prototype, "setItem");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key === landingDraftKey(OWNER_A))
      throw new DOMException("storage is full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
  expect(() =>
    store.setDraftContent("quota-row", typed("edit storage refused"), null),
  ).toThrow();

  bindOwner(OWNER_B);
  expect(useLandingDraftStore.getState().drafts).toEqual([]);

  vi.restoreAllMocks();
  bindOwner(OWNER_A);

  await vi.waitFor(() =>
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "quota-row")?.content,
    ).toEqual(typed("edit storage refused")),
  );
  expect(savedLandingDraftIds(landingDraftKey(OWNER_A))).toEqual(["quota-row"]);
});
