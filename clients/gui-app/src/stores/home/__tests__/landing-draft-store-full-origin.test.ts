import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { landingDraftKey } from "@/lib/persist/keys";
import type { JsonContent } from "@traycer/protocol/common/registry";

/** jsdom's localStorage quota, in UTF-16 code units (keys and values). */
const QUOTA = 5_000_000;
const FILLER_KEY = "unrelated-origin-data";
const BROWSER_OWNER = "full-origin-test-owner";

function text(value: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  };
}

function storedUnits(): number {
  let units = 0;
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key === null) continue;
    units += key.length + (window.localStorage.getItem(key)?.length ?? 0);
  }
  return units;
}

async function coldStore() {
  vi.resetModules();
  const auth = await import("@/stores/auth/auth-store");
  auth.useAuthStore.setState({
    status: "signed-in",
    profile: { userId: BROWSER_OWNER, userName: BROWSER_OWNER, email: "" },
    contextMetadata: { userId: BROWSER_OWNER, username: BROWSER_OWNER },
  });
  return import("@/stores/home/landing-draft-store");
}

beforeEach(async () => {
  window.localStorage.clear();
  vi.resetModules();
  const auth = await import("@/stores/auth/auth-store");
  auth.useAuthStore.setState({
    status: "signed-in",
    profile: { userId: BROWSER_OWNER, userName: BROWSER_OWNER, email: "" },
    contextMetadata: { userId: BROWSER_OWNER, username: BROWSER_OWNER },
  });
});

afterEach(() => {
  window.localStorage.clear();
  vi.resetModules();
});

describe("the landing draft store on a full origin", () => {
  it("loads all eight saved open rows when the origin is full", async () => {
    const seed = await import("@/stores/home/landing-draft-store");
    const rows = Array.from({ length: 8 }, (_, index) => ({
      id: `saved-${String(index)}`,
      content: text(`Saved idea ${String(index)}`),
      selection: null,
      lastTouchedAt: index,
      settings: null,
      workspace: seed.emptyLandingDraftWorkspaceSnapshot(),
      ...seed.freshLandingMirrorState(),
      adoption: { state: "unadopted" as const },
      hostRevision: 0,
      generation: 0,
      syncedGeneration: 0,
      ownerHostId: null,
      origin: null,
      supersedes: null,
      publication: null,
    }));
    const persistKey = landingDraftKey(BROWSER_OWNER);
    const payload = JSON.stringify({
      state: {
        drafts: rows,
        omittedDrafts: [],
        activeDraftId: null,
        resumeDraftId: null,
      },
      version: seed.useLandingDraftStore.persist.getOptions().version,
    });
    window.localStorage.clear();
    window.localStorage.setItem(persistKey, payload);
    // Another key takes the rest of the origin, to within a few units.
    const spare = 5;
    const fill = QUOTA - storedUnits() - FILLER_KEY.length - spare;
    window.localStorage.setItem(FILLER_KEY, "x".repeat(fill));
    expect(QUOTA - storedUnits()).toBe(spare);
    // The premise: a save that grows the payload would be refused.
    expect(() =>
      window.localStorage.setItem(persistKey, `${payload}${" ".repeat(50)}`),
    ).toThrow();
    vi.resetModules();
    const coldAuth = await import("@/stores/auth/auth-store");
    coldAuth.useAuthStore.setState({
      status: "signed-in",
      profile: { userId: BROWSER_OWNER, userName: BROWSER_OWNER, email: "" },
      contextMetadata: { userId: BROWSER_OWNER, username: BROWSER_OWNER },
    });

    const cold = await import("@/stores/home/landing-draft-store");

    const drafts = cold.useLandingDraftStore.getState().drafts;
    expect(drafts.map(({ id }) => id).sort()).toEqual(
      rows.map(({ id }) => id).sort(),
    );
    expect(drafts.filter(cold.isOpenLandingDraft)).toHaveLength(1);
    for (const draft of drafts) {
      expect(draft.content).toEqual(rows[Number(draft.id.slice(-1))].content);
    }
  });

  it("keeps 300 shared typed rows readable when the account copy barely fits", async () => {
    const seed = await import("@/stores/home/landing-draft-store");
    const rows = Array.from({ length: 300 }, (_, index) => ({
      id: `legacy-${String(index)}`,
      content: text(`legacy text ${String(index)}`),
      selection: null,
      lastTouchedAt: index,
      settings: null,
      workspace: seed.emptyLandingDraftWorkspaceSnapshot(),
      ...seed.freshLandingMirrorState(),
      adoption: { state: "unadopted" as const },
      hostRevision: 0,
      generation: 0,
      syncedGeneration: 0,
      ownerHostId: null,
      origin: null,
      supersedes: null,
      publication: null,
      closed: false,
    }));
    const shared = JSON.stringify({
      state: {
        drafts: rows,
        omittedDrafts: [],
        activeDraftId: null,
        resumeDraftId: null,
      },
      version: seed.useLandingDraftStore.persist.getOptions().version,
    });
    window.localStorage.setItem(seed.LANDING_DRAFT_PERSIST_KEY, shared);
    const spareAfterCopy = 1_500;
    const fill =
      QUOTA -
      storedUnits() -
      FILLER_KEY.length -
      shared.length -
      spareAfterCopy;
    window.localStorage.setItem(FILLER_KEY, "x".repeat(fill));
    expect(QUOTA - storedUnits()).toBe(shared.length + spareAfterCopy);

    vi.resetModules();
    const coldAuth = await import("@/stores/auth/auth-store");
    coldAuth.useAuthStore.setState({
      status: "signed-in",
      profile: { userId: BROWSER_OWNER, userName: BROWSER_OWNER, email: "" },
      contextMetadata: { userId: BROWSER_OWNER, username: BROWSER_OWNER },
    });
    const cold = await import("@/stores/home/landing-draft-store");
    const drafts = cold.useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(300);
    expect(drafts.filter(cold.isOpenLandingDraft)).toHaveLength(1);
    expect(drafts.find(({ id }) => id === "legacy-299")?.content).toEqual(
      text("legacy text 299"),
    );
    expect(
      window.localStorage.getItem(seed.LANDING_DRAFT_PERSIST_KEY),
    ).toBeNull();
    expect(
      window.localStorage.getItem(landingDraftKey(BROWSER_OWNER)),
    ).not.toBeNull();

    cold.useLandingDraftStore
      .getState()
      .setDraftContent("legacy-299", text("saved after adoption"), null);
    const afterOrdinaryWrite = await coldStore();
    expect(
      afterOrdinaryWrite.useLandingDraftStore.getState().drafts,
    ).toHaveLength(300);
    expect(
      afterOrdinaryWrite.useLandingDraftStore
        .getState()
        .drafts.filter(afterOrdinaryWrite.isOpenLandingDraft),
    ).toHaveLength(1);
    expect(
      afterOrdinaryWrite.useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "legacy-299")?.content,
    ).toEqual(text("saved after adoption"));
  });

  it("keeps unreadable shared rows available through writes, reloads, close, delete, and later copy", async () => {
    const seed = await import("@/stores/home/landing-draft-store");
    const rows = Array.from({ length: 300 }, (_, index) => ({
      id: `quota-legacy-${String(index)}`,
      content: text(`quota legacy text ${String(index)}`),
      selection: null,
      lastTouchedAt: index,
      settings: null,
      workspace: seed.emptyLandingDraftWorkspaceSnapshot(),
      ...seed.freshLandingMirrorState(),
      adoption: { state: "unadopted" as const },
      hostRevision: 0,
      generation: 0,
      syncedGeneration: 0,
      ownerHostId: null,
      origin: null,
      supersedes: null,
      publication: null,
      closed: false,
    }));
    const originalShared = JSON.stringify({
      state: {
        drafts: rows,
        omittedDrafts: [],
        activeDraftId: null,
        resumeDraftId: null,
      },
      version: seed.useLandingDraftStore.persist.getOptions().version,
    });
    const sharedKey = seed.LANDING_DRAFT_PERSIST_KEY;
    const ownerKey = landingDraftKey(BROWSER_OWNER);
    window.localStorage.setItem(sharedKey, originalShared);
    const availableUnits = 20_000;
    const fill = QUOTA - storedUnits() - FILLER_KEY.length - availableUnits;
    window.localStorage.setItem(FILLER_KEY, "x".repeat(fill));
    expect(QUOTA - storedUnits()).toBe(availableUnits);
    expect(availableUnits).toBeLessThan(originalShared.length);

    let cold = await coldStore();
    expect(cold.useLandingDraftStore.getState().drafts).toHaveLength(300);
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.filter(cold.isOpenLandingDraft),
    ).toHaveLength(1);
    expect(window.localStorage.getItem(sharedKey)).toBe(originalShared);
    expect(window.localStorage.getItem(ownerKey)).toBeNull();
    expect(window.localStorage.getItem(`${ownerKey}:device-only`)).toBeNull();

    const newDraftId = cold.useLandingDraftStore.getState().createDraft(null);
    expect(() =>
      cold.useLandingDraftStore
        .getState()
        .setDraftContent(newDraftId, text("new typed draft"), null),
    ).not.toThrow();
    cold = await coldStore();
    expect(cold.useLandingDraftStore.getState().drafts).toHaveLength(301);
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.filter(cold.isOpenLandingDraft)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(["quota-legacy-299", newDraftId].sort());
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === newDraftId)?.content,
    ).toEqual(text("new typed draft"));
    expect(window.localStorage.getItem(sharedKey)).toBe(originalShared);

    cold.useLandingDraftStore
      .getState()
      .setDraftContent("quota-legacy-42", text("edited legacy row"), null);
    cold = await coldStore();
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.filter(({ id }) => id === "quota-legacy-42"),
    ).toHaveLength(1);
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "quota-legacy-42")?.content,
    ).toEqual(text("edited legacy row"));

    const frontId = "quota-legacy-299";
    cold.useLandingDraftStore.getState().closeDraft(frontId);
    cold = await coldStore();
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.filter(cold.isOpenLandingDraft),
    ).toHaveLength(1);
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.filter(cold.isOpenLandingDraft)
        .map(({ id }) => id),
    ).toEqual([newDraftId]);
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === frontId)?.closed,
    ).toBe(true);

    cold.useLandingDraftStore.getState().deleteDraft("quota-legacy-7");
    cold = await coldStore();
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.some(({ id }) => id === "quota-legacy-7"),
    ).toBe(false);

    window.localStorage.removeItem(FILLER_KEY);
    cold = await coldStore();
    expect(window.localStorage.getItem(sharedKey)).toBeNull();
    expect(cold.useLandingDraftStore.getState().drafts).toHaveLength(300);
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.filter(cold.isOpenLandingDraft),
    ).toHaveLength(1);
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.filter(cold.isOpenLandingDraft)
        .map(({ id }) => id),
    ).toEqual([newDraftId]);
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === newDraftId)?.content,
    ).toEqual(text("new typed draft"));
    expect(
      cold.useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === frontId)?.closed,
    ).toBe(true);
  });
});
