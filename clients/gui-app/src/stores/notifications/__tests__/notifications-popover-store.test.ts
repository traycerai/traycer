import { beforeEach, describe, expect, it } from "vitest";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { ALL_NOTIFICATION_CATEGORIES } from "@/lib/notifications/notification-category";
import { ALL_NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";

const PERSIST_KEY = "traycer-gui-app:notifications-filter";

describe("notifications popover store filter persistence", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useNotificationsPopoverStore.setState({
      open: false,
      unreadOnly: false,
      severities: ALL_NOTIFICATION_SEVERITIES,
      categories: ALL_NOTIFICATION_CATEGORIES,
      originUnavailable: false,
      originUnavailableHostLabel: null,
    });
  });

  it("keeps the filters across close and reopen", () => {
    const store = useNotificationsPopoverStore.getState();
    store.setUnreadOnly(true);
    store.toggleSeverity("info");
    store.toggleCategory("system");

    useNotificationsPopoverStore.getState().setOpen(false);
    useNotificationsPopoverStore.getState().setOpen(true);

    const state = useNotificationsPopoverStore.getState();
    expect(state.unreadOnly).toBe(true);
    expect(state.severities.has("info")).toBe(false);
    expect(state.severities.has("needs_action")).toBe(true);
    expect(state.categories.has("system")).toBe(false);
    expect(state.categories.has("task")).toBe(true);
  });

  it("persists only the filter slice, severities and categories as arrays", () => {
    const store = useNotificationsPopoverStore.getState();
    store.setUnreadOnly(true);
    store.toggleSeverity("info");
    store.toggleCategory("collaboration");

    const raw = window.localStorage.getItem(PERSIST_KEY);
    expect(raw).not.toBeNull();
    const parsed: unknown = JSON.parse(raw ?? "");
    if (parsed === null || typeof parsed !== "object" || !("state" in parsed)) {
      throw new Error("persisted record is malformed");
    }
    const persistedState: unknown = parsed.state;
    if (persistedState === null || typeof persistedState !== "object") {
      throw new Error("persisted state is malformed");
    }
    const stateRecord: Record<string, unknown> = { ...persistedState };
    expect(stateRecord.unreadOnly).toBe(true);
    expect(stateRecord.severities).toEqual(["needs_action", "failure", "done"]);
    expect(stateRecord.categories).toEqual(["task", "system"]);
    // Open-cycle state must not ride the persisted record.
    expect(stateRecord.open).toBeUndefined();
  });

  it("rehydrates the filters and drops unknown severity and category names", async () => {
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: {
          unreadOnly: true,
          severities: ["failure", "bogus"],
          categories: ["task", "bogus"],
        },
        version: 1,
      }),
    );

    await useNotificationsPopoverStore.persist.rehydrate();

    const state = useNotificationsPopoverStore.getState();
    expect(state.unreadOnly).toBe(true);
    expect([...state.severities]).toEqual(["failure"]);
    expect([...state.categories]).toEqual(["task"]);
    // Open-cycle state never rides the persisted record.
    expect(state.open).toBe(false);
  });

  it("keeps persisted categories and defaults severities to all when rehydrating a legacy record", async () => {
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: { unreadOnly: true, categories: ["task", "collaboration"] },
        version: 1,
      }),
    );

    await useNotificationsPopoverStore.persist.rehydrate();

    const state = useNotificationsPopoverStore.getState();
    expect(state.unreadOnly).toBe(true);
    expect(state.severities).toEqual(ALL_NOTIFICATION_SEVERITIES);
    expect([...state.categories]).toEqual(["task", "collaboration"]);
  });

  it("falls back to defaults on a malformed persisted record", async () => {
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: { unreadOnly: "yes", severities: 7, categories: 7 },
        version: 1,
      }),
    );

    await useNotificationsPopoverStore.persist.rehydrate();

    const state = useNotificationsPopoverStore.getState();
    expect(state.unreadOnly).toBe(false);
    expect(state.severities).toEqual(ALL_NOTIFICATION_SEVERITIES);
    expect(state.categories).toEqual(ALL_NOTIFICATION_CATEGORIES);
  });
});
