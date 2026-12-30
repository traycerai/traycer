import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { landingDraftKey } from "@/lib/persist/keys";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";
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

  it("saves the website's other drafts when one does not fit, and that one with the next change", async () => {
    const { setWebApp } = await import("@/lib/mobile-app");
    setWebApp(true);
    const seed = await import("@/stores/home/landing-draft-store");
    const store = seed.useLandingDraftStore;
    const name = landingDraftKey(BROWSER_OWNER);
    const stored = (id: string): string =>
      window.localStorage.getItem(landingDraftRowKey(name, id, false)) ?? "";
    for (const id of ["big", "small"]) {
      store.getState().createDraftWithId(id, null);
      store.getState().setDraftContent(id, text(`${id} before`), null);
    }
    const fill = QUOTA - storedUnits() - FILLER_KEY.length - 100;
    window.localStorage.setItem(FILLER_KEY, "x".repeat(fill));
    const grown = `big ${"y".repeat(500)}`;

    expect(() =>
      store.getState().setDraftContent("big", text(grown), null),
    ).toThrow();
    // Throws again for the big one, and still saves this one.
    expect(() =>
      store.getState().setDraftContent("small", text("small after_"), null),
    ).toThrow();
    expect(stored("big")).toContain("big before");
    expect(stored("small")).toContain("small after_");

    window.localStorage.removeItem(FILLER_KEY);
    store.getState().setDraftContent("small", text("small again_"), null);
    expect(stored("big")).toContain(grown);
    setWebApp(false);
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
      generation: 1,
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

  it("keeps a new task's longer text after unsynced shared rows are adopted", async () => {
    const seed = await import("@/stores/home/landing-draft-store");
    const rows = Array.from({ length: 300 }, (_, index) => ({
      id: `unsynced-legacy-${String(index)}`,
      content: text(`legacy text ${String(index)}`),
      selection: null,
      lastTouchedAt: index,
      settings: null,
      workspace: seed.emptyLandingDraftWorkspaceSnapshot(),
      ...seed.freshLandingMirrorState(),
      adoption: { state: "unadopted" as const },
      hostRevision: 0,
      generation: 1,
      syncedGeneration: 0,
      ownerHostId: null,
      origin: null,
      supersedes: null,
      publication: null,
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
    const loaded = await coldStore();
    expect(loaded.useLandingDraftStore.getState().drafts).toHaveLength(300);
    expect(
      window.localStorage.getItem(seed.LANDING_DRAFT_PERSIST_KEY),
    ).toBeNull();
    const accountKey = landingDraftKey(BROWSER_OWNER);
    const accountPayload = window.localStorage.getItem(accountKey);
    if (accountPayload === null)
      throw new Error("expected the account's landing draft entry");
    const accountState: unknown = JSON.parse(accountPayload);
    if (
      typeof accountState !== "object" ||
      accountState === null ||
      !("state" in accountState) ||
      typeof accountState.state !== "object" ||
      accountState.state === null ||
      !("drafts" in accountState.state) ||
      !Array.isArray(accountState.state.drafts)
    ) {
      throw new Error("expected the account entry to hold its draft rows");
    }
    expect(accountState.state.drafts).toHaveLength(300);
    const availableUnits = 20_000;
    const fill = QUOTA - storedUnits() - FILLER_KEY.length - availableUnits;
    window.localStorage.setItem(FILLER_KEY, "x".repeat(fill));
    expect(QUOTA - storedUnits()).toBe(availableUnits);
    expect(availableUnits).toBeLessThan(shared.length / 2);

    const store = loaded.useLandingDraftStore.getState();
    const newTaskId = store.createDraft(null);
    store.setDraftIntro(newTaskId, {
      kind: "task",
      environment: {
        id: "personal",
        bucket: "personal",
        ownerId: null,
        hostId: null,
      },
      badgeColor: null,
      openedAt: 1,
      accountId: BROWSER_OWNER,
      hostId: null,
    });
    expect(() =>
      store.setDraftContent(newTaskId, text("before"), null),
    ).not.toThrow();

    for (const row of rows) {
      expect(() =>
        loaded.adoptLandingDraft(row.id, "placement-host"),
      ).not.toThrow();
    }
    expect(() =>
      loaded.useLandingDraftStore
        .getState()
        .setDraftContent(newTaskId, text("before and after adoption"), null),
    ).not.toThrow();
    for (const row of rows) {
      expect(
        loaded.useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === row.id)?.adoption,
      ).toEqual({ state: "adopted", hostId: "placement-host" });
    }

    const reloaded = await coldStore();
    const finalRows = reloaded.useLandingDraftStore.getState().drafts;
    expect(finalRows).toHaveLength(301);
    expect(finalRows.find(({ id }) => id === newTaskId)?.content).toEqual(
      text("before and after adoption"),
    );
    for (const row of rows) {
      const finalRow = finalRows.find(({ id }) => id === row.id);
      expect(finalRow?.content).toEqual(row.content);
      expect(finalRow).toMatchObject({
        localContentGeneration: row.generation,
      });
      expect(finalRow?.adoption).toEqual({
        state: "adopted",
        hostId: "placement-host",
      });
    }
  });
});
