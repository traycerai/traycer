import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __setBrowserDocumentHiddenForTests,
  setDesktopWindowOnScreen,
} from "@/lib/dom/document-visibility";
import {
  areResourcesSuspended,
  RESOURCES_SUSPEND_GRACE_MS,
  subscribeResourcesSuspension,
} from "@/stores/resources/resources-window-suspension";

describe("the window's resources suspension", () => {
  const disposers: Array<() => void> = [];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
    __setBrowserDocumentHiddenForTests(false);
    setDesktopWindowOnScreen(true);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** What a listener reads at each edge it is told of. */
  function recordEdges(): boolean[] {
    const edges: boolean[] = [];
    disposers.push(
      subscribeResourcesSuspension(() => {
        edges.push(areResourcesSuspended());
      }),
    );
    return edges;
  }

  it("changes nothing for a window seen again inside the grace", () => {
    const edges = recordEdges();

    __setBrowserDocumentHiddenForTests(true);
    vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS - 1);
    __setBrowserDocumentHiddenForTests(false);
    vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS);

    expect(edges).toEqual([]);
    expect(areResourcesSuspended()).toBe(false);
  });

  it("suspends once the window has been unseen for the grace, and resumes as soon as it is seen", () => {
    const edges = recordEdges();

    __setBrowserDocumentHiddenForTests(true);
    vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS - 1);
    expect(areResourcesSuspended()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(edges).toEqual([true]);

    __setBrowserDocumentHiddenForTests(false);
    expect(edges).toEqual([true, false]);
  });

  it("keeps the first hide's deadline through further hide edges", () => {
    const edges = recordEdges();

    __setBrowserDocumentHiddenForTests(true);
    vi.advanceTimersByTime(4_000);
    setDesktopWindowOnScreen(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS - 4_000);
    expect(edges).toEqual([true]);
  });

  it("gives each unseen stretch its own full grace", () => {
    __setBrowserDocumentHiddenForTests(true);
    recordEdges();
    vi.advanceTimersByTime(6_000);
    __setBrowserDocumentHiddenForTests(false);
    vi.advanceTimersByTime(1_000);

    __setBrowserDocumentHiddenForTests(true);
    vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS - 1);
    expect(areResourcesSuspended()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(areResourcesSuspended()).toBe(true);
  });

  it("never suspends a visible window that has no focus", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const edges = recordEdges();

    window.dispatchEvent(new Event("blur"));
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(60_000);

    expect(edges).toEqual([]);
    expect(areResourcesSuspended()).toBe(false);
  });

  // A window that starts minimised sends no hide edge after its first reader.
  it("starts the grace at first use for a window that is already unseen", async () => {
    vi.resetModules();
    const visibility = await import("@/lib/dom/document-visibility");
    const suspension =
      await import("@/stores/resources/resources-window-suspension");
    visibility.setDesktopWindowOnScreen(false);
    disposers.push(() => visibility.setDesktopWindowOnScreen(true));

    expect(suspension.areResourcesSuspended()).toBe(false);
    vi.advanceTimersByTime(RESOURCES_SUSPEND_GRACE_MS);

    expect(suspension.areResourcesSuspended()).toBe(true);
  });
});
