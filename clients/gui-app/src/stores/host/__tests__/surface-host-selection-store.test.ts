import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CURRENT_PERSIST_VERSION,
  surfaceHostSelectionKey,
} from "@/lib/persist";
import {
  composerSurfaceKey,
  gitDiffPanelSurfaceKey,
  notifyEffectiveHostChanged,
  resolvedSurfaceHostId,
  subscribeFollowingSurfaceReset,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

const PERSIST_KEY = surfaceHostSelectionKey(null);
const GIT_KEY = gitDiffPanelSurfaceKey("tab-1");
const TREE_KEY = "file-tree-test";

/** The persist middleware writes on a microtask. */
function flushPersist(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function storedSelections(): unknown {
  const raw = window.localStorage.getItem(PERSIST_KEY);
  const parsed: unknown = JSON.parse(raw ?? "{}");
  if (typeof parsed !== "object" || parsed === null || !("state" in parsed)) {
    return null;
  }
  const state = parsed.state;
  if (typeof state !== "object" || state === null || !("selections" in state)) {
    return null;
  }
  return state.selections;
}

function resetStore(): void {
  window.localStorage.clear();
  useSurfaceHostSelectionStore.persist.setOptions({ name: PERSIST_KEY });
  useSurfaceHostSelectionStore.getState().resetForTests();
}

describe("useSurfaceHostSelectionStore", () => {
  beforeEach(resetStore);
  afterEach(resetStore);

  it("resolves away from a missing pin during discovery and after a complete empty fleet", () => {
    const localLease = {
      hostId: "local-host",
      status: "ready",
      dead: null,
    } as const;
    const partial = {
      authorityAttached: true,
      leases: [localLease],
      membership: { complete: false, hostIds: [localLease.hostId] },
    };
    expect(resolvedSurfaceHostId("saved-pin", "local-host", partial)).toBe(
      "local-host",
    );
    const empty = {
      ...partial,
      leases: [],
      membership: { complete: true, hostIds: [] },
    };
    expect(resolvedSurfaceHostId("saved-pin", null, empty)).toBeNull();
  });

  it("starts following: missing key is null, resolved falls through to effective", () => {
    expect(useSurfaceHostSelectionStore.getState().selections[GIT_KEY]).toBe(
      undefined,
    );
    expect(
      resolvedSurfaceHostId(null, "host-active", {
        authorityAttached: false,
        leases: [],
      }),
    ).toBe("host-active");
  });

  it("pins one instance without touching a sibling", () => {
    const store = useSurfaceHostSelectionStore.getState();
    store.setSelection(GIT_KEY, "host-b");
    store.setSelection(TREE_KEY, "host-c");

    expect(useSurfaceHostSelectionStore.getState().selections[GIT_KEY]).toBe(
      "host-b",
    );
    expect(useSurfaceHostSelectionStore.getState().selections[TREE_KEY]).toBe(
      "host-c",
    );
    expect(
      resolvedSurfaceHostId("host-b", "host-active", {
        authorityAttached: false,
        leases: [],
      }),
    ).toBe("host-b");
  });

  it("setSelection(null) returns the instance to following", () => {
    const store = useSurfaceHostSelectionStore.getState();
    store.setSelection(GIT_KEY, "host-b");
    store.setSelection(GIT_KEY, null);

    expect(
      useSurfaceHostSelectionStore.getState().selections[GIT_KEY],
    ).toBeUndefined();
  });

  it("latchOnFirstUse pins a follower and is a no-op once pinned", () => {
    const store = useSurfaceHostSelectionStore.getState();
    store.latchOnFirstUse(GIT_KEY, "host-active");
    expect(useSurfaceHostSelectionStore.getState().selections[GIT_KEY]).toBe(
      "host-active",
    );

    store.latchOnFirstUse(GIT_KEY, "host-other");
    expect(useSurfaceHostSelectionStore.getState().selections[GIT_KEY]).toBe(
      "host-active",
    );
  });

  it("notifyEffectiveHostChanged fires the G4 reset hook only when effective moves", () => {
    const seen: Array<{
      readonly previousEffectiveHostId: string | null;
      readonly nextEffectiveHostId: string | null;
    }> = [];
    const unsubscribe = subscribeFollowingSurfaceReset((event) => {
      seen.push(event);
    });

    notifyEffectiveHostChanged("host-a", "host-a");
    notifyEffectiveHostChanged("host-a", "host-b");
    unsubscribe();
    notifyEffectiveHostChanged("host-b", "host-c");

    expect(seen).toEqual([
      { previousEffectiveHostId: "host-a", nextEffectiveHostId: "host-b" },
    ]);
  });

  it("reserves a composer window key without requiring a consumer", () => {
    expect(composerSurfaceKey("window-1")).toBe("composer\u001fwindow-1");
    expect(composerSurfaceKey(null)).toBe("composer\u001fbrowser");
  });

  /**
   * TWO WINDOWS, ONE STORED MAP.
   *
   * Window keys share one account record. Write storage directly to simulate
   * a pin this instance never saw. A whole-map write would erase it.
   */
  it("preserves a pin another window wrote after this instance hydrated", async () => {
    useSurfaceHostSelectionStore.getState().setSelection(GIT_KEY, "host-b");
    await flushPersist();

    // Window B lands its own pin under a key this instance has never held.
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: {
          selections: { [GIT_KEY]: "host-b", [TREE_KEY]: "host-c" },
        },
        version: CURRENT_PERSIST_VERSION,
      }),
    );

    // This instance writes again, from a map that knows nothing about B's pin.
    useSurfaceHostSelectionStore.getState().setSelection(GIT_KEY, "host-d");
    await flushPersist();

    expect(storedSelections()).toEqual({
      [GIT_KEY]: "host-d",
      [TREE_KEY]: "host-c",
    });
  });

  /**
   * An unpin removes a key, so a union would restore the cleared pin.
   */
  it("still applies this window's own unpin through the merge", async () => {
    useSurfaceHostSelectionStore.getState().setSelection(GIT_KEY, "host-b");
    await flushPersist();

    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: {
          selections: { [GIT_KEY]: "host-b", [TREE_KEY]: "host-c" },
        },
        version: CURRENT_PERSIST_VERSION,
      }),
    );

    useSurfaceHostSelectionStore.getState().setSelection(GIT_KEY, null);
    await flushPersist();

    expect(storedSelections()).toEqual({ [TREE_KEY]: "host-c" });
  });

  /**
   * If this window's value matches its base, keep the stored value, including
   * a deletion by another window. Otherwise an unrelated write can undo it.
   */
  it("does not resurrect a pin another window deleted", async () => {
    useSurfaceHostSelectionStore.getState().setSelection(GIT_KEY, "host-b");
    useSurfaceHostSelectionStore.getState().setSelection(TREE_KEY, "host-c");
    await flushPersist();
    expect(storedSelections()).toEqual({
      [GIT_KEY]: "host-b",
      [TREE_KEY]: "host-c",
    });

    // Window B unpins GIT_KEY and persists that deletion.
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: { selections: { [TREE_KEY]: "host-c" } },
        version: CURRENT_PERSIST_VERSION,
      }),
    );

    useSurfaceHostSelectionStore.getState().setSelection(TREE_KEY, "host-d");
    await flushPersist();

    expect(storedSelections()).toEqual({ [TREE_KEY]: "host-d" });
  });

  it("persists pins and drops invalid rehydrated entries", async () => {
    useSurfaceHostSelectionStore.getState().setSelection(GIT_KEY, "host-b");
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const raw = window.localStorage.getItem(PERSIST_KEY);
    expect(JSON.parse(raw ?? "{}")).toEqual({
      state: { selections: { [GIT_KEY]: "host-b" } },
      version: CURRENT_PERSIST_VERSION,
    });

    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: { selections: { [GIT_KEY]: "host-b", bad: 1, "": "x" } },
        version: CURRENT_PERSIST_VERSION,
      }),
    );
    await useSurfaceHostSelectionStore.persist.rehydrate();
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({
      [GIT_KEY]: "host-b",
    });
  });

  it.each([
    { pick: "same", key: GIT_KEY, host: "host-b" },
    { pick: "repeated unpin", key: GIT_KEY, host: null },
    { pick: "different", key: TREE_KEY, host: "host-c" },
  ])(
    "persists the first change after a quota failure ($pick)",
    ({ key, host }) => {
      const { setSelection } = useSurfaceHostSelectionStore.getState();
      if (host === null) setSelection(GIT_KEY, "host-b");
      const first = host === null ? null : "host-b";
      const original = window.localStorage.setItem.bind(window.localStorage);
      const write = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((name, value) => {
          if (name === PERSIST_KEY)
            throw new DOMException("quota", "QuotaExceededError");
          original(name, value);
        });
      try {
        expect(() => setSelection(GIT_KEY, first)).toThrow("quota");
      } finally {
        write.mockRestore();
      }
      expect(useSurfaceHostSelectionStore.getState().selections[GIT_KEY]).toBe(
        first ?? undefined,
      );

      setSelection(key, host);
      expect(storedSelections()).toEqual(
        host === null ? {} : { [GIT_KEY]: "host-b", [key]: host },
      );
    },
  );
});
