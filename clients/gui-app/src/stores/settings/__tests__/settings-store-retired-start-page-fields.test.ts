import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useSettingsStore } from "@/stores/settings/settings-store";

const KEY = "traycer-gui-app:settings";

/** What a settings write left in storage, under `state`. */
function storedState(): Record<string, unknown> {
  const raw = window.localStorage.getItem(KEY);
  if (raw === null) throw new Error("expected persisted settings");
  const parsed: unknown = JSON.parse(raw);
  return (parsed as { state: Record<string, unknown> }).state;
}

async function rehydrateFrom(state: Record<string, unknown>): Promise<void> {
  window.localStorage.setItem(KEY, JSON.stringify({ state, version: 1 }));
  await useSettingsStore.persist.rehydrate();
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
  useSettingsStore.setState({ pointerCursors: true });
});

describe("a start-page setting stored before the start page was removed", () => {
  it("has no setter or typed field in the store, and the rest of the record is read", async () => {
    await rehydrateFrom({
      showGreeting: false,
      showRecentHistory: false,
      pointerCursors: false,
    });

    const state = useSettingsStore.getState();
    // The type no longer has them: these lines stop compiling if they return.
    // @ts-expect-error showGreeting is retired
    const greeting: unknown = state.showGreeting;
    // @ts-expect-error showRecentHistory is retired
    const history: unknown = state.showRecentHistory;
    expect([typeof greeting, typeof history]).toHaveLength(2);
    // @ts-expect-error setShowGreeting is retired
    expect(state.setShowGreeting).toBeUndefined();
    // @ts-expect-error setShowRecentHistory is retired
    expect(state.setShowRecentHistory).toBeUndefined();
    expect(state.pointerCursors).toBe(false);
  });

  it("is dropped from storage by the next settings write", async () => {
    await rehydrateFrom({
      showGreeting: false,
      showRecentHistory: false,
      pointerCursors: false,
    });

    useSettingsStore.getState().setPointerCursors(true);

    const written = storedState();
    expect(Object.hasOwn(written, "showGreeting")).toBe(false);
    expect(Object.hasOwn(written, "showRecentHistory")).toBe(false);
    expect(written.pointerCursors).toBe(true);
  });

  it("is not written back by a write that follows a record with neither", async () => {
    await rehydrateFrom({ pointerCursors: false });

    useSettingsStore.getState().setPointerCursors(true);

    expect(Object.keys(storedState())).not.toContain("showGreeting");
    expect(Object.keys(storedState())).not.toContain("showRecentHistory");
  });
});
