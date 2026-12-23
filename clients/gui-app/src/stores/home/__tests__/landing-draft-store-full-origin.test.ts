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
  it("loads all eight saved open rows with one open though the flags no longer fit", async () => {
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
});
