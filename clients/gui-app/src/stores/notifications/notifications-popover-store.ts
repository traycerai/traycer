import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";
import { persistRouted } from "@/lib/persist/routed-persist";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import {
  ALL_NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from "@/lib/notifications/notification-category";
import {
  ALL_NOTIFICATION_SEVERITIES,
  isNotificationSeverity,
} from "@/lib/notifications/notification-severity";
import { installCrossWindowRehydrate } from "@/lib/persist/cross-window-rehydrate";
import {
  preferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";

interface NotificationsPopoverState {
  readonly open: boolean;
  /** One-open-cycle banner set when a native click's origin host no longer
   * matches the active host: the center opens instead of routing/
   * acknowledging/switching. `originUnavailableHostLabel` carries the
   * resolved host label when the directory has one, `null` when it doesn't -
   * distinct from `originUnavailable` itself being `false` (banner not
   * shown at all). Cleared on every subsequent open/close transition. */
  readonly originUnavailable: boolean;
  readonly originUnavailableHostLabel: string | null;
  /** Whole-feed notification filters, persisted: the center reopens the way
   * the user last filtered it, across opens and relaunches, on every shell.
   * Applies across Needs attention and Recent activity. `resetFilters`
   * remains the explicit way back to the default view. */
  readonly unreadOnly: boolean;
  readonly severities: ReadonlySet<HostNotificationSeverity>;
  readonly categories: ReadonlySet<NotificationCategory>;
  readonly setOpen: (next: boolean) => void;
  /** Opens the center in the origin-unavailable state (see
   * `originUnavailable`) instead of a plain open. */
  readonly openWithOriginUnavailable: (hostLabel: string | null) => void;
  readonly setUnreadOnly: (next: boolean) => void;
  readonly toggleSeverity: (severity: HostNotificationSeverity) => void;
  readonly toggleCategory: (category: NotificationCategory) => void;
  /** Explicit "reset filters" affordance for the filter-empty state, and -
   * now that the filters persist - the only way the view returns to its
   * default; opening the center never resets them. */
  readonly resetFilters: () => void;
}

const NOTIFICATIONS_FILTER_PERSIST_KEY = persistKey(
  STORE_KEYS.notificationsFilter,
);

const CATEGORY_NAMES: ReadonlySet<string> = ALL_NOTIFICATION_CATEGORIES;

function isNotificationCategory(value: unknown): value is NotificationCategory {
  return typeof value === "string" && CATEGORY_NAMES.has(value);
}

/**
 * Restores the persisted filter slice, defaulting any missing or malformed
 * field rather than rejecting the record wholesale. Records from older builds
 * that stored only `categories` keep them while defaulting `severities` to
 * all kinds. Unknown strings are dropped; an explicitly empty persisted set
 * is honored - the filter-empty state owns its own recovery affordance
 * (`resetFilters`).
 */
function restorePersistedFilters(persisted: unknown): {
  readonly unreadOnly: boolean;
  readonly severities: ReadonlySet<HostNotificationSeverity>;
  readonly categories: ReadonlySet<NotificationCategory>;
} {
  if (persisted === null || typeof persisted !== "object") {
    return {
      unreadOnly: false,
      severities: ALL_NOTIFICATION_SEVERITIES,
      categories: ALL_NOTIFICATION_CATEGORIES,
    };
  }
  const record: Record<string, unknown> = { ...persisted };
  const severities = Array.isArray(record.severities)
    ? new Set(record.severities.filter(isNotificationSeverity))
    : ALL_NOTIFICATION_SEVERITIES;
  const categories = Array.isArray(record.categories)
    ? new Set(record.categories.filter(isNotificationCategory))
    : ALL_NOTIFICATION_CATEGORIES;
  return {
    unreadOnly: record.unreadOnly === true,
    severities,
    categories,
  };
}

export const useNotificationsPopoverStore = create<NotificationsPopoverState>()(
  persistRouted(
    (set, get) => ({
      open: false,
      originUnavailable: false,
      originUnavailableHostLabel: null,
      unreadOnly: false,
      severities: ALL_NOTIFICATION_SEVERITIES,
      categories: ALL_NOTIFICATION_CATEGORIES,
      setOpen: (next) => {
        // Open/close transitions touch only the open-cycle state; the filter
        // slice is durable and survives both directions.
        set({
          open: next,
          originUnavailable: false,
          originUnavailableHostLabel: null,
        });
      },
      openWithOriginUnavailable: (hostLabel) => {
        set({
          open: true,
          originUnavailable: true,
          originUnavailableHostLabel: hostLabel,
        });
      },
      setUnreadOnly: (next) => {
        set({ unreadOnly: next });
      },
      toggleSeverity: (severity) => {
        const severities = new Set(get().severities);
        const removed = severities.delete(severity);
        if (!removed) severities.add(severity);
        withPreferenceOperation(
          {
            kind: removed ? "list-remove" : "list-add",
            list: "notification-severities",
            item: severity,
          },
          () => set({ severities }),
        );
      },
      toggleCategory: (category) => {
        const categories = new Set(get().categories);
        const removed = categories.delete(category);
        if (!removed) categories.add(category);
        withPreferenceOperation(
          {
            kind: removed ? "list-remove" : "list-add",
            list: "notification-categories",
            item: category,
          },
          () => set({ categories }),
        );
      },
      resetFilters: () => {
        withPreferenceOperation({ kind: "notification-filters-reset" }, () =>
          set({
            unreadOnly: false,
            severities: ALL_NOTIFICATION_SEVERITIES,
            categories: ALL_NOTIFICATION_CATEGORIES,
          }),
        );
      },
    }),
    {
      ...basePersistOptions(NOTIFICATIONS_FILTER_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      // A `Set` does not survive JSON, so the persisted record carries the
      // severities and categories as arrays; `merge` rebuilds each Set
      // (validating each entry) on rehydrate. Only the filter slice persists -
      // open-cycle state and actions come from the initializer.
      partialize: (state) => ({
        unreadOnly: state.unreadOnly,
        severities: [...state.severities],
        categories: [...state.categories],
      }),
      merge: (persisted, current) => ({
        ...current,
        ...restorePersistedFilters(persisted),
      }),
    },
  ),
);

installCrossWindowRehydrate(
  useNotificationsPopoverStore,
  NOTIFICATIONS_FILTER_PERSIST_KEY,
);
