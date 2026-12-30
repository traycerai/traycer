import {
  createMemoryHistory,
  type RouterHistory,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPersistentMemoryHistory,
  getHistoryController,
  type PersistentHistoryController,
} from "../persistent-history";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";

// A history listens for its window's account until destroyed, so every history
// a case makes is destroyed after it.
const created = vi.hoisted(() => [] as Array<{ readonly destroy: () => void }>);
vi.mock("../persistent-history", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../persistent-history")>();
  return {
    ...actual,
    createPersistentMemoryHistory: (
      initialRoute: string | null,
      windowId: string | null,
    ) => {
      const history = actual.createPersistentMemoryHistory(
        initialRoute,
        windowId,
      );
      created.push(history);
      return history;
    },
  };
});

function storageKey(windowId: string): string {
  return `traycer-gui-app:last-route:${windowId}`;
}

function controllerOf(history: RouterHistory): PersistentHistoryController {
  const controller = getHistoryController(history);
  if (controller === null) {
    throw new Error("expected a branded persistent-history controller");
  }
  return controller;
}

interface PersistedSnapshot {
  readonly entries: ReadonlyArray<string>;
  readonly index: number;
}

function readPersisted(windowId: string): PersistedSnapshot | null {
  const raw = window.localStorage.getItem(storageKey(windowId));
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("entries" in parsed) ||
    !("index" in parsed)
  ) {
    throw new Error("unexpected persisted shape");
  }
  const { entries, index } = parsed;
  if (
    !Array.isArray(entries) ||
    !entries.every((entry): entry is string => typeof entry === "string") ||
    typeof index !== "number"
  ) {
    throw new Error("unexpected persisted shape");
  }
  return { entries, index };
}

/**
 * Builds a stack on a fresh window via real navigation. The shell override seeds
 * the first entry; each `push` appends one. Returns the branded history with the
 * cursor at the last entry.
 */
function seedStack(
  windowId: string,
  entries: ReadonlyArray<string>,
): RouterHistory {
  const [first, ...rest] = entries;
  const history = createPersistentMemoryHistory(first, windowId);
  rest.forEach((href) => history.push(href));
  return history;
}

function readEntryKeyOf(state: unknown): string {
  if (typeof state !== "object" || state === null) {
    throw new Error("expected a location state object");
  }
  if (!("__TSR_key" in state) || typeof state.__TSR_key !== "string") {
    throw new Error("expected a stamped __TSR_key");
  }
  return state.__TSR_key;
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  for (const history of created.splice(0)) history.destroy();
});

describe("createPersistentMemoryHistory", () => {
  it("clears legacy History filters while retaining the desktop stack cursor and unrelated href data", () => {
    const legacyHref =
      "/epics?historyQuery=private&historySort=title-asc&campaign=keep#results";
    const currentHref = "/draft/draft-a";
    window.localStorage.setItem(
      storageKey("window-a"),
      JSON.stringify({ entries: [legacyHref, currentHref], index: 1 }),
    );

    const history = createPersistentMemoryHistory(null, "window-a");
    const controller = controllerOf(history);

    expect(controller.getEntries()).toEqual([
      "/epics?campaign=keep#results",
      currentHref,
    ]);
    expect(controller.getIndex()).toBe(1);
    expect(readPersisted("window-a")).toEqual({
      entries: ["/epics?campaign=keep#results", currentHref],
      index: 1,
    });

    history.back();
    expect(controller.getIndex()).toBe(0);
    expect(history.location.pathname).toBe("/epics");
    expect(history.location.search).toBe("?campaign=keep");
    expect(history.location.hash).toBe("#results");

    const committedSearch =
      "/epics?historyQuery=private-write&campaign=keep#write";
    history.push(committedSearch);
    expect(controller.getEntries()[1]).toBe(committedSearch);
    expect(readPersisted("window-a")).toEqual({
      entries: ["/epics?campaign=keep#results", "/epics?campaign=keep#write"],
      index: 1,
    });
  });

  it("moves saved old task addresses to /task, keeping the cursor and leaving filters for their account", () => {
    const filtered = "/epics?historyQuery=private";
    window.localStorage.setItem(
      storageKey("window-a"),
      JSON.stringify({
        entries: [
          "/epics/epic-a/tab-a?focusArtifactId=a",
          filtered,
          "/epics/epic-b/tab-b",
        ],
        index: 2,
        account: "account-a",
      }),
    );

    const history = createPersistentMemoryHistory(null, "window-a");

    expect(controllerOf(history).getEntries()).toEqual([
      "/task/epic-a/tab-a?focusArtifactId=a",
      "/epics",
      "/task/epic-b/tab-b",
    ]);
    expect(controllerOf(history).getIndex()).toBe(2);
    // No account is bound yet, so the stack on disk, filters and all, waits.
    expect(readPersisted("window-a")?.entries).toContain(filtered);
  });

  it("keeps search from a newly arriving shell History link", () => {
    const externalHref =
      "/epics?historyQuery=shared-link&historyScope=messages&campaign=keep#incoming";

    const history = createPersistentMemoryHistory(externalHref, "window-a");

    expect(history.location.pathname).toBe("/epics");
    expect(history.location.search).toBe(
      "?historyQuery=shared-link&historyScope=messages&campaign=keep",
    );
    expect(history.location.hash).toBe("#incoming");
  });

  it("treats bare landing as an explicit shell override", () => {
    window.localStorage.setItem(
      storageKey("window-a"),
      JSON.stringify({ entries: ["/task/epic-a/tab-a"], index: 0 }),
    );

    const history = createPersistentMemoryHistory("/", "window-a");
    expect(history.location.pathname).toBe("/");
    expect(window.localStorage.getItem(storageKey("window-a"))).toBeNull();
  });

  it("keeps explicit epic initial routes as shell overrides", () => {
    window.localStorage.setItem(
      storageKey("window-a"),
      JSON.stringify({ entries: ["/task/epic-a/tab-a"], index: 0 }),
    );

    const history = createPersistentMemoryHistory(
      "/task/epic-b/tab-b",
      "window-a",
    );

    expect(history.location.pathname).toBe("/task/epic-b/tab-b");
  });

  it("restores remembered history for the current window when no shell route is provided", () => {
    window.localStorage.setItem(
      storageKey("window-a"),
      JSON.stringify({ entries: ["/task/epic-a/tab-a"], index: 0 }),
    );
    window.localStorage.setItem(
      storageKey("window-b"),
      JSON.stringify({ entries: ["/task/epic-b/tab-b"], index: 0 }),
    );

    const history = createPersistentMemoryHistory(null, "window-b");

    expect(history.location.pathname).toBe("/task/epic-b/tab-b");
  });

  it("does not read global remembered history when the window id is unavailable", () => {
    window.localStorage.setItem(
      "traycer-gui-app:last-route",
      JSON.stringify({ entries: ["/task/epic-a/tab-a"], index: 0 }),
    );

    const history = createPersistentMemoryHistory(null, null);

    expect(history.location.pathname).toBe("/");
  });

  it("uses explicit shell routes only once so reload keeps the current draft route", () => {
    const firstBoot = createPersistentMemoryHistory(
      "/task/epic-a/tab-a",
      "window-a",
    );
    firstBoot.push("/draft/draft-a", {
      __TSR_index: 1,
      key: "draft-a",
      __TSR_key: "draft-a",
    });

    const reload = createPersistentMemoryHistory(
      "/task/epic-a/tab-a",
      "window-a",
    );

    expect(reload.location.pathname).toBe("/draft/draft-a");
  });

  it("uses explicit draft restore routes only once so reload keeps later navigation", () => {
    const firstBoot = createPersistentMemoryHistory(
      "/draft/draft-a",
      "window-a",
    );
    firstBoot.push("/task/epic-a/tab-a", {
      __TSR_index: 1,
      key: "epic-a",
      __TSR_key: "epic-a",
    });

    const reload = createPersistentMemoryHistory("/draft/draft-a", "window-a");

    expect(reload.location.pathname).toBe("/task/epic-a/tab-a");
  });

  it("uses explicit landing routes only once so reload keeps later navigation", () => {
    const firstBoot = createPersistentMemoryHistory("/", "window-a");
    firstBoot.push("/draft/draft-a", {
      __TSR_index: 1,
      key: "draft-a",
      __TSR_key: "draft-a",
    });

    const reload = createPersistentMemoryHistory("/", "window-a");

    expect(reload.location.pathname).toBe("/draft/draft-a");
  });

  it("keeps shell overrides when no window id can back remembered history", () => {
    const firstBoot = createPersistentMemoryHistory("/draft/draft-a", null);
    const reload = createPersistentMemoryHistory("/draft/draft-a", null);

    expect(firstBoot.location.pathname).toBe("/draft/draft-a");
    expect(reload.location.pathname).toBe("/draft/draft-a");
  });

  it("keeps shell overrides when session storage cannot record consumption", () => {
    const setItem = vi
      .spyOn(Object.getPrototypeOf(window.sessionStorage), "setItem")
      .mockImplementation(() => {
        throw new Error("storage unavailable");
      });

    try {
      const firstBoot = createPersistentMemoryHistory(
        "/draft/draft-a",
        "window-a",
      );
      const reload = createPersistentMemoryHistory(
        "/draft/draft-a",
        "window-a",
      );

      expect(firstBoot.location.pathname).toBe("/draft/draft-a");
      expect(reload.location.pathname).toBe("/draft/draft-a");
    } finally {
      setItem.mockRestore();
    }
  });

  it("scopes consumed shell routes by window id", () => {
    createPersistentMemoryHistory("/draft/shared", "window-a");

    const secondWindow = createPersistentMemoryHistory(
      "/draft/shared",
      "window-b",
    );

    expect(secondWindow.location.pathname).toBe("/draft/shared");
  });

  it("preserves the full remembered stack and cursor on a cold restore whose shell override matches the current entry", () => {
    // Simulates the Bug 2 cold restore: a full quit wiped sessionStorage (so the
    // consumed-marker is absent and the override applies), and main derives the
    // initial route from the SAME snapshot the stack was persisted under - so the
    // override equals the persisted current entry. The deep back/forward history
    // must survive rather than collapse to a single entry.
    const entries = [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
      "/draft/draft-a",
      "/task/epic-c/tab-c",
      "/draft/draft-b",
      "/task/epic-d/tab-d",
      "/draft/552a2b55",
    ];
    window.localStorage.setItem(
      storageKey("window-a"),
      JSON.stringify({ entries, index: 6 }),
    );

    const history = createPersistentMemoryHistory(
      "/draft/552a2b55",
      "window-a",
    );
    const controller = controllerOf(history);

    expect(controller.getEntries()).toEqual(entries);
    expect(controller.getIndex()).toBe(6);
    expect(history.location.pathname).toBe("/draft/552a2b55");
    expect(readPersisted("window-a")).toEqual({ entries, index: 6 });
  });

  it("appends the shell override and truncates forward history when it differs from the current entry", () => {
    // Cursor sits back-deep in the stack; the override is a route not equal to
    // the current entry. It is treated like a fresh navigation: forward entries
    // are dropped, the override is appended, and back history up to the previous
    // current entry survives.
    window.localStorage.setItem(
      storageKey("window-a"),
      JSON.stringify({
        entries: [
          "/task/epic-a/tab-a",
          "/task/epic-b/tab-b",
          "/task/epic-c/tab-c",
          "/task/epic-d/tab-d",
        ],
        index: 1,
      }),
    );

    const history = createPersistentMemoryHistory("/draft/draft-z", "window-a");
    const controller = controllerOf(history);

    expect(controller.getEntries()).toEqual([
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
      "/draft/draft-z",
    ]);
    expect(controller.getIndex()).toBe(2);
    expect(history.location.pathname).toBe("/draft/draft-z");
  });

  it("caps an oversized remembered stack around the cursor when the override matches the current entry", () => {
    // A legacy/oversized persisted stack (200 entries) whose cursor is the tail.
    // The matching override keeps the full stack, then `capStackInPlace` bounds
    // it to MAX_ENTRIES around the cursor without dropping the current entry.
    const oversized = Array.from(
      { length: 200 },
      (_unused, i) => `/task/epic-${i}/tab-${i}`,
    );
    const current = oversized[oversized.length - 1];
    window.localStorage.setItem(
      storageKey("window-a"),
      JSON.stringify({ entries: oversized, index: oversized.length - 1 }),
    );

    const history = createPersistentMemoryHistory(current, "window-a");
    const controller = controllerOf(history);

    expect(controller.getEntries().length).toBe(100);
    expect(controller.getEntries()[controller.getIndex()]).toBe(current);
    expect(history.location.pathname).toBe(current);
  });

  it("seeds the override alone on a fresh window with nothing remembered", () => {
    const history = createPersistentMemoryHistory(
      "/task/epic-a/tab-a",
      "window-a",
    );
    const controller = controllerOf(history);

    expect(controller.getEntries()).toEqual(["/task/epic-a/tab-a"]);
    expect(controller.getIndex()).toBe(0);
  });

  // The mobile app's whole persistence contract, stated as behavior rather than
  // as trust in the two null-window early returns that implement it. A refusal
  // is easy to relax by accident - a default window id, a "harmless" per-install
  // key - and nothing else in this file would notice.
  describe("a null window is the session-scoped mobile stack", () => {
    it("writes nothing while the session navigates", () => {
      const history = createPersistentMemoryHistory(null, null);
      history.push("/task/epic-a/tab-a");
      history.push("/settings/general");
      history.push("/history");

      const controller = controllerOf(history);
      // The stack is REAL - this is not passing because nothing happened.
      expect(controller.getIndex()).toBe(3);
      expect(controller.getEntries()).toEqual([
        "/",
        "/task/epic-a/tab-a",
        "/settings/general",
        "/history",
      ]);
      // Not "no last-route key" - NO key. A write under any name is a write
      // that a later cold start could learn to read.
      expect(window.localStorage.length).toBe(0);
      expect(window.sessionStorage.length).toBe(0);
    });

    it("starts the next launch with nothing behind it", () => {
      const first = createPersistentMemoryHistory(null, null);
      first.push("/task/epic-a/tab-a");
      first.push("/settings/general");
      expect(controllerOf(first).getIndex()).toBe(2);

      // A cold launch: the shell builds a second history from the same
      // arguments. It must not inherit the first one's stack - a restored one
      // would hand the launch's first back swipe a surface from the last
      // sitting.
      const next = createPersistentMemoryHistory(null, null);
      const controller = controllerOf(next);

      expect(next.location.pathname).toBe("/");
      expect(controller.getEntries()).toEqual(["/"]);
      expect(controller.getIndex()).toBe(0);
      expect(next.canGoBack()).toBe(false);
    });

    // The contrast that makes the two cases above mean something: the SAME
    // constructor, one argument different, does remember.
    it("still restores a window that has an id", () => {
      const first = createPersistentMemoryHistory(null, "window-a");
      first.push("/task/epic-a/tab-a");

      const next = createPersistentMemoryHistory(null, "window-a");

      expect(next.location.pathname).toBe("/task/epic-a/tab-a");
    });
  });
});

describe("getHistoryController", () => {
  it("brands persistent histories and exposes a controller", () => {
    const history = createPersistentMemoryHistory(
      "/task/epic-a/tab-a",
      "window-a",
    );

    expect(getHistoryController(history)).not.toBeNull();
  });

  it("leaves memory/browser histories unbranded (feature inert)", () => {
    const memory = createMemoryHistory({ initialEntries: ["/"] });

    expect(getHistoryController(memory)).toBeNull();
  });
});

describe("PersistentHistoryController", () => {
  it("reports the live stack and cursor", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/draft/draft-a",
      "/task/epic-b/tab-b",
    ]);
    const controller = controllerOf(history);

    expect(controller.getEntries()).toEqual([
      "/task/epic-a/tab-a",
      "/draft/draft-a",
      "/task/epic-b/tab-b",
    ]);
    expect(controller.getIndex()).toBe(2);
  });

  it("derives canGoBack/canGoForward from the cursor over the stack", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
      "/task/epic-c/tab-c",
    ]);
    const controller = controllerOf(history);

    expect(controller.canGoBack()).toBe(true);
    expect(controller.canGoForward()).toBe(false);

    history.back();
    expect(controller.canGoBack()).toBe(true);
    expect(controller.canGoForward()).toBe(true);

    history.back();
    expect(controller.canGoBack()).toBe(false);
    expect(controller.canGoForward()).toBe(true);
  });

  it("keeps the current entry's identity when a prune collapses it into an earlier duplicate", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/draft/dead-draft",
      "/task/epic-a/tab-a",
    ]);
    const controller = controllerOf(history);
    const currentKey = readEntryKeyOf(history.location.state);

    const changed = controller.prune((href) => href === "/draft/dead-draft");

    expect(changed).toBe(true);
    expect(controller.getEntries()).toEqual(["/task/epic-a/tab-a"]);
    expect(controller.getIndex()).toBe(0);
    // The prune is load-free, so the router's cached location keeps carrying
    // the CURRENT entry's key. The collapsed survivor must carry the same one
    // - a survivor wearing the earlier duplicate's key would strand everything
    // filed against the cached identity.
    expect(controller.getEntryKeys()).toEqual([currentKey]);
  });

  it("prunes dead non-current entries and remaps the cursor", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/draft/dead-draft",
      "/task/epic-b/tab-b",
    ]);
    const controller = controllerOf(history);

    const changed = controller.prune((href) => href === "/draft/dead-draft");

    expect(changed).toBe(true);
    expect(controller.getEntries()).toEqual([
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
    ]);
    expect(controller.getIndex()).toBe(1);
    expect(history.location.pathname).toBe("/task/epic-b/tab-b");
  });

  it("never prunes the current entry, even when it is dead", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
    ]);
    const controller = controllerOf(history);

    // Current is `/task/epic-b/tab-b`; predicate marks every entry dead.
    const changed = controller.prune(() => true);

    expect(changed).toBe(true);
    expect(controller.getEntries()).toEqual(["/task/epic-b/tab-b"]);
    expect(controller.getIndex()).toBe(0);
    expect(controller.canGoBack()).toBe(false);
    expect(controller.canGoForward()).toBe(false);
  });

  it("returns false and changes nothing when no entry is dead", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
    ]);
    const controller = controllerOf(history);

    const changed = controller.prune(() => false);

    expect(changed).toBe(false);
    expect(controller.getEntries()).toEqual([
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
    ]);
    expect(controller.getIndex()).toBe(1);
  });

  it("re-stamps __TSR_index contiguously so later go(n) lands correctly", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/draft/dead-1",
      "/task/epic-b/tab-b",
      "/draft/dead-2",
      "/task/epic-c/tab-c",
    ]);
    const controller = controllerOf(history);

    controller.prune((href) => href.startsWith("/draft/dead"));

    expect(controller.getEntries()).toEqual([
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
      "/task/epic-c/tab-c",
    ]);
    expect(controller.getIndex()).toBe(2);

    // `prune` is load-free, so it does not refresh the history's cached
    // `location` (only a real `notify` does). The re-stamped, contiguous
    // `__TSR_index` lives in the internal states array and surfaces through
    // `getLocation()` on the next real navigation - exactly what a later
    // `go(n)` relies on. Walking the stack proves each position is re-stamped
    // to its array index.
    history.back();
    expect(controller.getIndex()).toBe(1);
    expect(history.location.pathname).toBe("/task/epic-b/tab-b");
    expect(history.location.state.__TSR_index).toBe(1);

    history.back();
    expect(controller.getIndex()).toBe(0);
    expect(history.location.pathname).toBe("/task/epic-a/tab-a");
    expect(history.location.state.__TSR_index).toBe(0);

    history.go(2);
    expect(controller.getIndex()).toBe(2);
    expect(history.location.pathname).toBe("/task/epic-c/tab-c");
    expect(history.location.state.__TSR_index).toBe(2);
  });

  it("keeps __TSR_index contiguous when a push follows a load-free prune", () => {
    // Current is `/task/epic-a/tab-a` at index 1.
    const history = seedStack("window-a", [
      "/draft/dead-back",
      "/task/epic-a/tab-a",
    ]);
    const controller = controllerOf(history);

    // Drop the dead BACK entry: the cursor shifts 1 → 0. `prune` is load-free,
    // so TanStack's cached `location` still reports `__TSR_index` 1.
    controller.prune((href) => href === "/draft/dead-back");
    expect(controller.getEntries()).toEqual(["/task/epic-a/tab-a"]);
    expect(controller.getIndex()).toBe(0);

    // Push WITHOUT an intervening real navigation. TanStack derives the pushed
    // `__TSR_index` from the stale cached location (1) → would stamp 2; the
    // restamp-on-push corrects it to the true tail index (1).
    history.push("/task/epic-b/tab-b");
    expect(controller.getIndex()).toBe(1);
    expect(history.location.pathname).toBe("/task/epic-b/tab-b");
    expect(history.location.state.__TSR_index).toBe(1);

    history.back();
    expect(history.location.pathname).toBe("/task/epic-a/tab-a");
    expect(history.location.state.__TSR_index).toBe(0);
  });

  it("persists the pruned stack (and respects the cap)", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/draft/dead-draft",
      "/task/epic-b/tab-b",
    ]);
    const controller = controllerOf(history);

    controller.prune((href) => href === "/draft/dead-draft");

    expect(readPersisted("window-a")).toEqual({
      entries: ["/task/epic-a/tab-a", "/task/epic-b/tab-b"],
      index: 1,
    });
  });

  it("notifies controller subscribers on prune and on navigation", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/draft/dead-draft",
      "/task/epic-b/tab-b",
    ]);
    const controller = controllerOf(history);

    const onChange = vi.fn();
    const unsubscribe = controller.subscribe(onChange);

    history.back();
    expect(onChange).toHaveBeenCalledTimes(1);

    history.push("/task/epic-c/tab-c");
    expect(onChange).toHaveBeenCalledTimes(2);

    controller.prune((href) => href === "/draft/dead-draft");
    expect(onChange).toHaveBeenCalledTimes(3);

    // A no-op prune does not fire.
    controller.prune(() => false);
    expect(onChange).toHaveBeenCalledTimes(3);

    unsubscribe();
    history.back();
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it("prune is load-free: it never touches history.notify or history subscribers", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/draft/dead-draft",
      "/task/epic-b/tab-b",
    ]);
    const controller = controllerOf(history);

    // The router's Transitioner subscribes `history.subscribe(router.load)`, so
    // any `history.notify()` would invoke this. Prune must never reach it.
    const routerLoad = vi.fn();
    history.subscribe(routerLoad);

    controller.prune((href) => href === "/draft/dead-draft");

    expect(routerLoad).not.toHaveBeenCalled();

    // Contrast: a real navigation DOES drive the router load path.
    history.back();
    expect(routerLoad).toHaveBeenCalled();
  });

  it("preserves the bare-`/` non-persistence rule across navigation", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
    ]);

    expect(readPersisted("window-a")).toEqual({
      entries: ["/task/epic-a/tab-a", "/task/epic-b/tab-b"],
      index: 1,
    });

    // Navigating onto the bare landing must not clobber the remembered route.
    history.push("/");

    expect(readPersisted("window-a")).toEqual({
      entries: ["/task/epic-a/tab-a", "/task/epic-b/tab-b"],
      index: 1,
    });
  });

  // `/when-you-quit` is a transient signed-out surface reached only by
  // the desktop's "Settings…" command while signed out. Persisting it would
  // reopen the app on that card at the next launch, exactly the failure the
  // bare-`/` rule above already prevents for the landing route.
  it("does not persist /when-you-quit, mirroring the bare-`/` rule", () => {
    const history = seedStack("window-a", ["/settings/general"]);

    expect(readPersisted("window-a")).toEqual({
      entries: ["/settings/general"],
      index: 0,
    });

    history.push("/when-you-quit");

    expect(readPersisted("window-a")).toEqual({
      entries: ["/settings/general"],
      index: 0,
    });
  });

  it("persists an ordinary neighbouring route", () => {
    const history = seedStack("window-a", ["/settings/general"]);

    history.push("/settings/host");

    expect(readPersisted("window-a")).toEqual({
      entries: ["/settings/general", "/settings/host"],
      index: 1,
    });
  });

  it("collapses an adjacent duplicate created by an in-place replace (no dead back step)", () => {
    // Mirrors the overlay bug: an overlay entry is PUSHED onto the same path it
    // sits over, then its search flag is cleared via `replace`, leaving an entry
    // byte-identical to the one behind it. Cursor sits on that entry, with a
    // forward entry ahead.
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
      "/task/epic-b/tab-b?settingsOverlay=true",
      "/settings/general",
    ]);
    const controller = controllerOf(history);

    // Back onto the overlay entry, then strip the flag in place.
    history.back();
    expect(controller.getIndex()).toBe(2);

    history.replace("/task/epic-b/tab-b");

    // The redundant duplicate is dropped; the forward entry shifts down.
    expect(controller.getEntries()).toEqual([
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
      "/settings/general",
    ]);
    expect(controller.getIndex()).toBe(1);
    expect(history.location.pathname).toBe("/task/epic-b/tab-b");

    // Proof the dead step is gone: one `go(-1)` lands on a DIFFERENT href.
    history.back();
    expect(controller.getIndex()).toBe(0);
    expect(history.location.pathname).toBe("/task/epic-a/tab-a");
    expect(history.location.state.__TSR_index).toBe(0);

    // And the shifted forward entry kept a contiguous `__TSR_index`.
    history.go(2);
    expect(controller.getIndex()).toBe(2);
    expect(history.location.pathname).toBe("/settings/general");
    expect(history.location.state.__TSR_index).toBe(2);
  });

  it("collapses an adjacent duplicate AHEAD created by an in-place replace (no dead forward step)", () => {
    // Mirrors a cold-load redirect: the current entry is replaced with a path
    // that already sits ONE STEP AHEAD in the stack (e.g. the guard
    // replacing a restored overlay entry with the tab route it redirects to,
    // when that tab route was already the next persisted entry).
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b?settingsOverlay=true",
      "/settings/general",
    ]);
    const controller = controllerOf(history);

    history.back();
    expect(controller.getIndex()).toBe(1);

    history.replace("/settings/general");

    // The forward duplicate is dropped; the cursor stays on the (now sole)
    // settings entry instead of leaving a dead forward step ahead of it.
    expect(controller.getEntries()).toEqual([
      "/task/epic-a/tab-a",
      "/settings/general",
    ]);
    expect(controller.getIndex()).toBe(1);
    expect(controller.canGoForward()).toBe(false);
    expect(history.location.pathname).toBe("/settings/general");

    // Proof the dead step is gone: canGoForward is false, so a `go(1)` at the
    // boundary is a guarded no-op in the app's `goForward` helper - but the
    // controller-level state itself must already reflect no forward entry.
    expect(controller.getEntries().length).toBe(2);
  });

  it("keeps the replacement state (not the collapsed neighbour's) on a behind-collapse", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
      "/task/epic-b/tab-b?settingsOverlay=true",
    ]);
    const controller = controllerOf(history);

    // Record the OLD state key of the entry the collapse will merge into.
    history.back();
    const oldNeighbourKey = history.location.state.key;
    history.forward();
    expect(controller.getIndex()).toBe(2);

    history.replace("/task/epic-b/tab-b");

    // The neighbour was dropped and the just-replaced entry survived: the
    // surviving location carries the state THIS replace minted, not the old
    // neighbour's - matching the location TanStack caches after a replace.
    expect(controller.getEntries()).toEqual([
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
    ]);
    expect(controller.getIndex()).toBe(1);
    expect(history.location.state.key).not.toBe(oldNeighbourKey);
    expect(history.location.state.__TSR_index).toBe(1);
  });

  it("restamps __TSR_index contiguously after an ahead-collapse", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b?settingsOverlay=true",
      "/settings/general",
      "/task/epic-c/tab-c",
    ]);
    const controller = controllerOf(history);

    history.go(-2);
    expect(controller.getIndex()).toBe(1);

    history.replace("/settings/general");

    expect(controller.getEntries()).toEqual([
      "/task/epic-a/tab-a",
      "/settings/general",
      "/task/epic-c/tab-c",
    ]);
    expect(controller.getIndex()).toBe(1);

    // Walk forward and back across the shifted tail entry; a stale
    // `__TSR_index` would land `go(n)` on the wrong array position.
    history.go(1);
    expect(controller.getIndex()).toBe(2);
    expect(history.location.pathname).toBe("/task/epic-c/tab-c");
    expect(history.location.state.__TSR_index).toBe(2);

    history.back();
    expect(controller.getIndex()).toBe(1);
    expect(history.location.pathname).toBe("/settings/general");
    expect(history.location.state.__TSR_index).toBe(1);
  });

  it("collapses duplicates on BOTH sides of a single replace", () => {
    // Current entry sits between two neighbours that both become identical to
    // it once replaced - the whole run must collapse to a single entry.
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
      "/task/epic-a/tab-a",
    ]);
    const controller = controllerOf(history);

    history.back();
    expect(controller.getIndex()).toBe(1);

    history.replace("/task/epic-a/tab-a");

    expect(controller.getEntries()).toEqual(["/task/epic-a/tab-a"]);
    expect(controller.getIndex()).toBe(0);
    expect(controller.canGoBack()).toBe(false);
    expect(controller.canGoForward()).toBe(false);
    expect(history.location.state.__TSR_index).toBe(0);
  });

  it("persists the collapsed stack after an ahead-deduping replace", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b?historyOverlay=true",
      "/task/epic-b/tab-b",
    ]);
    const controller = controllerOf(history);

    history.back();
    expect(controller.getIndex()).toBe(1);

    history.replace("/task/epic-b/tab-b");

    expect(readPersisted("window-a")).toEqual({
      entries: ["/task/epic-a/tab-a", "/task/epic-b/tab-b"],
      index: 1,
    });
  });

  it("persists the collapsed stack after a deduping replace", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
      "/task/epic-b/tab-b?historyOverlay=true",
    ]);

    history.replace("/task/epic-b/tab-b");

    expect(readPersisted("window-a")).toEqual({
      entries: ["/task/epic-a/tab-a", "/task/epic-b/tab-b"],
      index: 1,
    });
  });

  it("leaves a non-duplicating replace in place", () => {
    const history = seedStack("window-a", [
      "/task/epic-a/tab-a",
      "/task/epic-b/tab-b",
    ]);
    const controller = controllerOf(history);

    // Replacing with a path different from the neighbour must NOT collapse.
    history.replace("/task/epic-c/tab-c");

    expect(controller.getEntries()).toEqual([
      "/task/epic-a/tab-a",
      "/task/epic-c/tab-c",
    ]);
    expect(controller.getIndex()).toBe(1);
    expect(history.location.pathname).toBe("/task/epic-c/tab-c");
  });

  it("does not collapse the first entry on replace (nothing behind it)", () => {
    const history = seedStack("window-a", ["/task/epic-a/tab-a"]);
    const controller = controllerOf(history);

    // Index 0 has no entry behind it; a replace to the same path is a plain
    // in-place rewrite, never a collapse.
    history.replace("/task/epic-a/tab-a");

    expect(controller.getEntries()).toEqual(["/task/epic-a/tab-a"]);
    expect(controller.getIndex()).toBe(0);
  });

  it("caps the persisted stack at MAX_ENTRIES", () => {
    const history = createPersistentMemoryHistory(
      "/task/epic-0/tab-0",
      "window-a",
    );
    for (let i = 1; i <= 120; i++) {
      history.push(`/task/epic-${i}/tab-${i}`);
    }

    const persisted = readPersisted("window-a");
    if (persisted === null) throw new Error("expected persisted stack");
    expect(persisted.entries.length).toBe(100);
    // The most-recent entry is retained at the capped cursor.
    expect(persisted.entries[persisted.index]).toBe("/task/epic-120/tab-120");
  });

  it("persists the ACTUAL current entry when the stack overflows and the cursor is back-deep", () => {
    // Regression for the persist-cap mismatch: the in-memory stack is now
    // bounded at push time, so the cursor can never sit outside the retained
    // window. Walking to the oldest retained entry must persist THAT entry, not
    // a tail-anchored slice that silently dropped the user's location.
    const history = createPersistentMemoryHistory(
      "/task/epic-0/tab-0",
      "window-a",
    );
    for (let i = 1; i <= 120; i++) {
      history.push(`/task/epic-${i}/tab-${i}`);
    }
    const controller = controllerOf(history);
    expect(controller.getEntries().length).toBe(100);

    // Back all the way to the oldest retained entry.
    history.go(-(controller.getEntries().length - 1));
    expect(controller.getIndex()).toBe(0);
    const current = controller.getEntries()[0];
    expect(history.location.pathname).toBe(current);

    const persisted = readPersisted("window-a");
    if (persisted === null) throw new Error("expected persisted stack");
    expect(persisted.entries.length).toBe(100);
    expect(persisted.entries[persisted.index]).toBe(current);
  });

  describe("adjacent-duplicate collapse on prune", () => {
    it("collapses entries that become adjacent duplicates after a dead-entry prune (split -> close -> prune)", () => {
      const focusedTab =
        "/task/epic-a/tab-a?focusPaneId=3f92d763&focusTileInstanceId=54fbf184";
      const splitPane = "/task/epic-a/tab-a?focusPaneId=c2bd4f75";

      // Splitting an empty pane pushes a pane-only entry.
      const history = seedStack("window-a", [focusedTab, splitPane]);
      const controller = controllerOf(history);

      // Closing that pane re-derives the same fallback focus as the original
      // tab, so its push lands on an href byte-identical to `focusedTab` -
      // but it is not yet ADJACENT to it (the pane-only entry sits between).
      history.push(focusedTab);
      expect(controller.getEntries()).toEqual([
        focusedTab,
        splitPane,
        focusedTab,
      ]);
      expect(controller.getIndex()).toBe(2);

      // The eager liveness pruner kills the now-dead pane-only entry, which
      // makes the two `focusedTab` entries adjacent.
      const changed = controller.prune((href) => href === splitPane);

      expect(changed).toBe(true);
      expect(controller.getEntries()).toEqual([focusedTab]);
      expect(controller.getIndex()).toBe(0);
      expect(controller.canGoBack()).toBe(false);
      expect(controller.canGoForward()).toBe(false);
    });

    it("keeps back/forward free of dead clicks across a collapsed pair (current is the LATER duplicate)", () => {
      const history = seedStack("window-a", [
        "/task/epic-z/tab-z",
        "/task/epic-a/tab-a",
        "/draft/dead-pane",
      ]);
      const controller = controllerOf(history);

      // Land back on a duplicate of an earlier entry, with a dead entry
      // between them.
      history.push("/task/epic-a/tab-a");
      expect(controller.getEntries()).toEqual([
        "/task/epic-z/tab-z",
        "/task/epic-a/tab-a",
        "/draft/dead-pane",
        "/task/epic-a/tab-a",
      ]);
      expect(controller.getIndex()).toBe(3);

      const changed = controller.prune((href) => href === "/draft/dead-pane");

      expect(changed).toBe(true);
      expect(controller.getEntries()).toEqual([
        "/task/epic-z/tab-z",
        "/task/epic-a/tab-a",
      ]);
      expect(controller.getIndex()).toBe(1);
      expect(controller.canGoBack()).toBe(true);
      expect(controller.canGoForward()).toBe(false);

      // A real back step must land on a genuinely different location, not a
      // dead click that only moves the cursor.
      history.back();
      expect(controller.getIndex()).toBe(0);
      expect(history.location.pathname).toBe("/task/epic-z/tab-z");
      expect(history.location.state.__TSR_index).toBe(0);

      history.go(1);
      expect(controller.getIndex()).toBe(1);
      expect(history.location.pathname).toBe("/task/epic-a/tab-a");
      expect(history.location.state.__TSR_index).toBe(1);
    });

    it("collapses when the current entry is the EARLIER of two adjacent duplicates", () => {
      const history = seedStack("window-a", [
        "/task/epic-a/tab-a",
        "/draft/dead-forward",
        "/task/epic-a/tab-a",
      ]);
      const controller = controllerOf(history);

      // Step back onto the first occurrence; the duplicate and the dead
      // entry are now forward history.
      history.go(-2);
      expect(controller.getIndex()).toBe(0);

      const changed = controller.prune(
        (href) => href === "/draft/dead-forward",
      );

      expect(changed).toBe(true);
      expect(controller.getEntries()).toEqual(["/task/epic-a/tab-a"]);
      expect(controller.getIndex()).toBe(0);
      expect(controller.canGoBack()).toBe(false);
      expect(controller.canGoForward()).toBe(false);
    });

    it("persists the collapsed stack", () => {
      const history = seedStack("window-a", [
        "/task/epic-a/tab-a",
        "/draft/dead-pane",
      ]);
      history.push("/task/epic-a/tab-a");

      const controller = controllerOf(history);
      controller.prune((href) => href === "/draft/dead-pane");

      expect(readPersisted("window-a")).toEqual({
        entries: ["/task/epic-a/tab-a"],
        index: 0,
      });
    });

    it("returns true for a collapse-only prune when no entry is dead but the stack already has adjacent duplicates", () => {
      // Simulates a legacy persisted stack seeded directly (bypassing the
      // push/replace collapse guards), already carrying an adjacent
      // duplicate pair unrelated to any dead entry.
      window.localStorage.setItem(
        storageKey("window-a"),
        JSON.stringify({
          entries: [
            "/task/epic-a/tab-a",
            "/task/epic-x/tab-x",
            "/task/epic-x/tab-x",
            "/task/epic-b/tab-b",
          ],
          index: 3,
        }),
      );

      const history = createPersistentMemoryHistory(null, "window-a");
      const controller = controllerOf(history);
      expect(controller.getEntries()).toEqual([
        "/task/epic-a/tab-a",
        "/task/epic-x/tab-x",
        "/task/epic-x/tab-x",
        "/task/epic-b/tab-b",
      ]);
      expect(controller.getIndex()).toBe(3);

      // Nothing is dead - the collapse alone must still report a change.
      const changed = controller.prune(() => false);

      expect(changed).toBe(true);
      expect(controller.getEntries()).toEqual([
        "/task/epic-a/tab-a",
        "/task/epic-x/tab-x",
        "/task/epic-b/tab-b",
      ]);
      expect(controller.getIndex()).toBe(2);
    });

    it("collapses a run of more than two adjacent duplicates into a single entry, current marker included", () => {
      window.localStorage.setItem(
        storageKey("window-a"),
        JSON.stringify({
          entries: [
            "/task/epic-a/tab-a",
            "/task/epic-a/tab-a",
            "/task/epic-a/tab-a",
          ],
          index: 1,
        }),
      );

      const history = createPersistentMemoryHistory(null, "window-a");
      const controller = controllerOf(history);
      expect(controller.getIndex()).toBe(1);

      const changed = controller.prune(() => false);

      expect(changed).toBe(true);
      expect(controller.getEntries()).toEqual(["/task/epic-a/tab-a"]);
      expect(controller.getIndex()).toBe(0);
      expect(controller.canGoBack()).toBe(false);
      expect(controller.canGoForward()).toBe(false);
    });

    it("is a no-op when no entry is dead and no adjacent duplicates exist", () => {
      const history = seedStack("window-a", [
        "/task/epic-a/tab-a",
        "/task/epic-b/tab-b",
      ]);
      const controller = controllerOf(history);

      const changed = controller.prune(() => false);

      expect(changed).toBe(false);
      expect(controller.getEntries()).toEqual([
        "/task/epic-a/tab-a",
        "/task/epic-b/tab-b",
      ]);
      expect(controller.getIndex()).toBe(1);
    });
  });

  describe("adjacent-duplicate collapse on pushState", () => {
    it("does not create a duplicate entry when the pushed href matches the cursor's entry", () => {
      const history = seedStack("window-a", [
        "/task/epic-a/tab-a",
        "/task/epic-b/tab-b",
      ]);
      const controller = controllerOf(history);

      history.push("/task/epic-b/tab-b");

      expect(controller.getEntries()).toEqual([
        "/task/epic-a/tab-a",
        "/task/epic-b/tab-b",
      ]);
      expect(controller.getIndex()).toBe(1);
      expect(history.location.pathname).toBe("/task/epic-b/tab-b");
      expect(history.location.state.__TSR_index).toBe(1);

      expect(readPersisted("window-a")).toEqual({
        entries: ["/task/epic-a/tab-a", "/task/epic-b/tab-b"],
        index: 1,
      });
    });

    it("does not create a duplicate entry when pushing the same href as the very first entry", () => {
      const history = seedStack("window-a", ["/task/epic-a/tab-a"]);
      const controller = controllerOf(history);

      history.push("/task/epic-a/tab-a");

      expect(controller.getEntries()).toEqual(["/task/epic-a/tab-a"]);
      expect(controller.getIndex()).toBe(0);
      expect(history.location.state.__TSR_index).toBe(0);
    });

    it("does not create a duplicate when pushing onto a truncated tail at a mid-stack index", () => {
      const history = seedStack("window-a", [
        "/task/epic-a/tab-a",
        "/task/epic-b/tab-b",
        "/task/epic-c/tab-c",
      ]);
      const controller = controllerOf(history);

      // Walk back to the middle entry, then push its own href again - the
      // forward entry gets truncated as usual, and the push must land on the
      // (now-tail) existing entry rather than duplicating it.
      history.back();
      expect(controller.getIndex()).toBe(1);

      history.push("/task/epic-b/tab-b");

      expect(controller.getEntries()).toEqual([
        "/task/epic-a/tab-a",
        "/task/epic-b/tab-b",
      ]);
      expect(controller.getIndex()).toBe(1);
      expect(controller.canGoForward()).toBe(false);
      expect(history.location.pathname).toBe("/task/epic-b/tab-b");
      expect(history.location.state.__TSR_index).toBe(1);
    });

    it("still pushes a new entry when the href differs from the cursor's entry", () => {
      const history = seedStack("window-a", ["/task/epic-a/tab-a"]);
      const controller = controllerOf(history);

      history.push("/task/epic-b/tab-b");

      expect(controller.getEntries()).toEqual([
        "/task/epic-a/tab-a",
        "/task/epic-b/tab-b",
      ]);
      expect(controller.getIndex()).toBe(1);
    });
  });
});

describe("History filters follow the account that saved them", () => {
  const ACCOUNT_A = "history-filter-account-a";
  const ACCOUNT_B = "history-filter-account-b";
  const FILTERED =
    "/epics?historyQuery=private&historyScope=messages&campaign=keep";
  const STRIPPED = "/epics?campaign=keep";
  const TAIL = "/draft/draft-a";

  function bindAccount(accountId: string | null): void {
    bindAccountPreferences(
      accountId === null ? null : { accountId, legacyEmail: null },
    );
  }

  function savedAccount(windowId: string): string | null {
    const raw = window.localStorage.getItem(storageKey(windowId));
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    return typeof parsed === "object" &&
      parsed !== null &&
      "account" in parsed &&
      typeof parsed.account === "string"
      ? parsed.account
      : null;
  }

  /** A window's stack saved under `accountId`, its cursor on the filtered entry. */
  function saveFilteredStack(windowId: string, accountId: string): void {
    bindAccount(accountId);
    const history = seedStack(windowId, [FILTERED, TAIL]);
    history.back();
    history.destroy();
    expect(readPersisted(windowId)).toEqual({
      entries: [FILTERED, TAIL],
      index: 0,
    });
    expect(savedAccount(windowId)).toBe(accountId);
  }

  afterEach(() => {
    bindAccount(null);
  });

  it("puts the filters back in place once the account that saved them is known, keeping the current entry's key", () => {
    saveFilteredStack("window-a", ACCOUNT_A);
    bindAccount(null);

    const history = createPersistentMemoryHistory(null, "window-a");
    const controller = controllerOf(history);
    expect(controller.getEntries()).toEqual([STRIPPED, TAIL]);
    const key = readEntryKeyOf(history.location.state);
    const keys = controller.getEntryKeys();

    bindAccount(ACCOUNT_A);

    expect(controller.getEntries()).toEqual([FILTERED, TAIL]);
    expect(history.location.search).toBe(
      "?historyQuery=private&historyScope=messages&campaign=keep",
    );
    expect(readEntryKeyOf(history.location.state)).toBe(key);
    expect(controller.getEntryKeys()).toEqual(keys);
    expect(savedAccount("window-a")).toBe(ACCOUNT_A);
  });

  it("gives another account a stack with no filters, on disk too", () => {
    saveFilteredStack("window-a", ACCOUNT_A);
    bindAccount(null);

    const history = createPersistentMemoryHistory(null, "window-a");
    bindAccount(ACCOUNT_B);

    expect(controllerOf(history).getEntries()).toEqual([STRIPPED, TAIL]);
    expect(readPersisted("window-a")).toEqual({
      entries: [STRIPPED, TAIL],
      index: 0,
    });
    expect(savedAccount("window-a")).toBe(ACCOUNT_B);
  });

  it("leaves the marked stack on disk while the window's account is not known", () => {
    saveFilteredStack("window-a", ACCOUNT_A);
    bindAccount(null);

    const history = createPersistentMemoryHistory(null, "window-a");
    history.push("/task/epic-a/tab-a");

    expect(readPersisted("window-a")).toEqual({
      entries: [FILTERED, TAIL],
      index: 0,
    });
    expect(savedAccount("window-a")).toBe(ACCOUNT_A);
  });

  it("never hands one account's filters to the next account in the same session, and gives them back to the first on its return", () => {
    saveFilteredStack("window-a", ACCOUNT_A);
    const live = createPersistentMemoryHistory(null, "window-a");
    expect(controllerOf(live).getEntries()).toEqual([FILTERED, TAIL]);

    bindAccount(ACCOUNT_B);
    live.push("/draft/draft-b");
    const next = createPersistentMemoryHistory(null, "window-a");

    expect(
      controllerOf(next)
        .getEntries()
        .some((href) => href.includes("historyQuery")),
    ).toBe(false);
    expect(savedAccount("window-a")).toBe(ACCOUNT_B);

    window.localStorage.clear();
    saveFilteredStack("window-b", ACCOUNT_A);
    const mirror = createPersistentMemoryHistory(null, "window-b");
    expect(controllerOf(mirror).getEntries()).toEqual([FILTERED, TAIL]);
  });

  it("discards remembered mark and held filters on a bare landing shell override", () => {
    bindAccount(ACCOUNT_A);
    seedStack("window-a", [TAIL, FILTERED]).destroy();
    expect(savedAccount("window-a")).toBe(ACCOUNT_A);
    bindAccount(null);

    const history = createPersistentMemoryHistory("/", "window-a");
    const controller = controllerOf(history);
    expect(window.localStorage.getItem(storageKey("window-a"))).toBeNull();

    history.push(STRIPPED);
    expect(readPersisted("window-a")).toEqual({
      entries: ["/", STRIPPED],
      index: 1,
    });
    expect(savedAccount("window-a")).toBeNull();

    bindAccount(ACCOUNT_A);

    expect(controller.getEntries()).toEqual(["/", STRIPPED]);
    expect(history.location.search).toBe("?campaign=keep");
    expect(readPersisted("window-a")).toEqual({
      entries: ["/", STRIPPED],
      index: 1,
    });
    expect(savedAccount("window-a")).toBe(ACCOUNT_A);
  });

  it("keeps held filters aligned when capping an oversized persisted marked stack", () => {
    bindAccount(null);
    const oversized = Array.from({ length: 105 }, (_unused, i) =>
      i === 102 ? FILTERED : `/task/epic-${i}/tab-${i}`,
    );
    window.localStorage.setItem(
      storageKey("window-a"),
      JSON.stringify({
        entries: oversized,
        index: oversized.length - 1,
        account: ACCOUNT_A,
      }),
    );

    const history = createPersistentMemoryHistory(null, "window-a");
    const controller = controllerOf(history);
    expect(controller.getEntries().length).toBe(100);
    expect(controller.getEntries()[97]).toBe(STRIPPED);
    const keys = controller.getEntryKeys();

    bindAccount(ACCOUNT_A);

    expect(controller.getEntries().length).toBe(100);
    expect(controller.getEntries()[97]).toBe(FILTERED);
    expect(controller.getEntryKeys()).toEqual(keys);
    expect(savedAccount("window-a")).toBe(ACCOUNT_A);
    expect(readPersisted("window-a")?.entries[97]).toBe(FILTERED);
  });

  it("collapses adjacent duplicates created when stripping A's History entries on A to B switch", () => {
    bindAccount(ACCOUNT_A);
    const history = seedStack("window-a", [
      "/epics?historyQuery=foo",
      "/epics?historyQuery=bar",
    ]);
    const controller = controllerOf(history);
    const currentKey = readEntryKeyOf(history.location.state);
    const onControllerChange = vi.fn();
    controller.subscribe(onControllerChange);

    bindAccount(ACCOUNT_B);

    expect(controller.getEntries()).toEqual(["/epics"]);
    expect(controller.getIndex()).toBe(0);
    expect(controller.canGoBack()).toBe(false);
    expect(controller.getEntryKeys()).toEqual([currentKey]);
    expect(readEntryKeyOf(history.location.state)).toBe(currentKey);
    expect(history.location.state.__TSR_index).toBe(0);
    expect(onControllerChange).toHaveBeenCalledTimes(1);
    expect(readPersisted("window-a")).toEqual({
      entries: ["/epics"],
      index: 0,
    });
    expect(savedAccount("window-a")).toBe(ACCOUNT_B);
  });

  it("does not misapply held filters after pre-bind prune and forward-drop push, while restoring exact surviving entries", () => {
    const FILTERED_0 = "/epics?historyQuery=first&campaign=0";
    const STRIPPED_0 = "/epics?campaign=0";
    const DEAD = "/draft/dead";
    const FILTERED_1 = "/epics?historyQuery=second&campaign=1";
    const STRIPPED_1 = "/epics?campaign=1";
    const FILTERED_2 = "/epics?historyQuery=third&campaign=keep";
    const STRIPPED_2 = "/epics?campaign=keep";

    bindAccount(null);
    window.localStorage.setItem(
      storageKey("window-a"),
      JSON.stringify({
        entries: [FILTERED_0, DEAD, FILTERED_1, FILTERED_2],
        index: 2,
        account: ACCOUNT_A,
      }),
    );

    const history = createPersistentMemoryHistory(null, "window-a");
    const controller = controllerOf(history);
    expect(controller.getEntries()).toEqual([
      STRIPPED_0,
      DEAD,
      STRIPPED_1,
      STRIPPED_2,
    ]);
    const survivingKey = controller.getEntryKeys()[2];

    // Prune shifts FILTERED_1 from index 2 -> 1; pushing drops forward entry
    // FILTERED_2 and inserts a brand-new entry with the same stripped href.
    expect(controller.prune((href) => href === DEAD)).toBe(true);
    history.push(STRIPPED_2);
    expect(controller.getEntries()).toEqual([
      STRIPPED_0,
      STRIPPED_1,
      STRIPPED_2,
    ]);
    const pushedKey = controller.getEntryKeys()[2];

    bindAccount(ACCOUNT_A);

    expect(controller.getEntries()).toEqual([
      FILTERED_0,
      FILTERED_1,
      STRIPPED_2,
    ]);
    expect(controller.getEntryKeys()[1]).toBe(survivingKey);
    expect(controller.getEntryKeys()[2]).toBe(pushedKey);
  });

  it("preserves an explicit shell initialRoute with historyQuery when B resolves over A's persisted stack", () => {
    bindAccount(ACCOUNT_A);
    seedStack("window-a", [FILTERED, TAIL]).destroy();
    bindAccount(null);

    const INCOMING = "/epics?historyQuery=shell-link&campaign=incoming";
    const history = createPersistentMemoryHistory(INCOMING, "window-a");
    const controller = controllerOf(history);
    expect(controller.getEntries()).toEqual([STRIPPED, TAIL, INCOMING]);

    bindAccount(ACCOUNT_B);

    expect(controller.getEntries()).toEqual([STRIPPED, TAIL, INCOMING]);
    expect(history.location.search).toBe(
      "?historyQuery=shell-link&campaign=incoming",
    );
    expect(savedAccount("window-a")).toBe(ACCOUNT_B);
  });

  it("keeps distinct held-query History entries separate when pruning a dead entry between them before account resolution", () => {
    const FILTERED_ALPHA = "/epics?historyQuery=alpha";
    const FILTERED_BETA = "/epics?historyQuery=beta";
    const DEAD = "/draft/dead";

    bindAccount(ACCOUNT_A);
    seedStack("window-a", [FILTERED_ALPHA, DEAD, FILTERED_BETA]).destroy();
    bindAccount(null);

    const history = createPersistentMemoryHistory(null, "window-a");
    const controller = controllerOf(history);
    expect(controller.getEntries()).toEqual(["/epics", DEAD, "/epics"]);

    expect(controller.prune((href) => href === DEAD)).toBe(true);
    expect(controller.getEntries()).toEqual(["/epics", "/epics"]);

    bindAccount(ACCOUNT_A);

    expect(controller.getEntries()).toEqual([FILTERED_ALPHA, FILTERED_BETA]);
    expect(history.location.search).toBe("?historyQuery=beta");
    expect(savedAccount("window-a")).toBe(ACCOUNT_A);
  });
});
