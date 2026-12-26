import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { installCrossWindowRehydrate } from "@/lib/persist/cross-window-rehydrate";
import {
  preferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import { addToDeviceList } from "@/lib/persist/device-preference-lists";
const HOST_UPDATE_BANNER_PERSIST_KEY = persistKey(STORE_KEYS.hostUpdateBanner);

/**
 * Default snooze window applied when the user dismisses the in-app host
 * update banner with "Remind me later". Re-prompts after this much time has
 * elapsed unless a newer release lands first (the available version key on
 * disk is bound to the latest version, so any change re-arms the banner).
 */
export const HOST_UPDATE_BANNER_SNOOZE_MS = 24 * 60 * 60 * 1000;

/**
 * How long a completed update stays visible in Settings before collapsing.
 *
 * "Completion may auto-collapse after a short acknowledgement".
 * Long enough to read one sentence, short enough that a success nobody needs to
 * act on does not keep occupying the banner — which, for a durable attempt
 * record retained for days, is otherwise exactly what happens.
 */
export const HOST_UPDATE_COMPLETE_ACKNOWLEDGE_MS = 8_000;

interface HostUpdateBannerState {
  /**
   * Map of latestVersion (the one shown when the user snoozed) → epoch
   * milliseconds after which the banner should re-appear for that version.
   * Keyed by version so a newer release naturally re-prompts (its key is
   * absent from the map).
   */
  readonly snoozeUntilByVersion: Readonly<Record<string, number>>;
  snooze: (latestVersion: string, snoozeUntilMs: number) => void;
  clearSnooze: (latestVersion: string) => void;
  /**
   * Dismissed terminal attempts: successes and failures in Settings, failures
   * on landing (landing does not show successful updates). One list for both
   * surfaces, so a failure dismissed on either is dismissed on both.
   * The persisted field and action keep their original names for compatibility.
   *
   * Keyed by `attemptId`, and that is what makes supersession free: a newer
   * attempt has an id nobody has dismissed, so it presents normally without any
   * expiry rule or version comparison. Keying by host, or by a boolean, would
   * mean the next failure on that machine arrived pre-dismissed. The one
   * failure that automatic tries repeat has its own ids; see
   * `landingDismissalIds` in the banner.
   */
  readonly landingDismissedAttemptIds: ReadonlyArray<string>;
  dismissLandingAttempt: (attemptId: string) => void;
}

type PersistedHostUpdateBannerState = Pick<
  HostUpdateBannerState,
  "snoozeUntilByVersion" | "landingDismissedAttemptIds"
>;

export const useHostUpdateBannerStore = create<HostUpdateBannerState>()(
  persistRouted(
    (set) => ({
      snoozeUntilByVersion: {},
      snooze: (latestVersion, snoozeUntilMs) => {
        set((state) => {
          if (
            (state.snoozeUntilByVersion[latestVersion] ?? null) ===
            snoozeUntilMs
          ) {
            return state;
          }
          return {
            snoozeUntilByVersion: {
              ...state.snoozeUntilByVersion,
              [latestVersion]: snoozeUntilMs,
            },
          };
        });
      },
      clearSnooze: (latestVersion) => {
        set((state) => {
          if (!Object.hasOwn(state.snoozeUntilByVersion, latestVersion)) {
            return state;
          }
          const next = { ...state.snoozeUntilByVersion };
          delete next[latestVersion];
          return { snoozeUntilByVersion: next };
        });
      },
      landingDismissedAttemptIds: [],
      // Bounded (`update-banner-dismissed`), oldest out: attempt ids are
      // unbounded, and an attempt old enough to fall off has long been
      // superseded on the host.
      dismissLandingAttempt: (attemptId) => {
        withPreferenceOperation(
          {
            kind: "list-add",
            list: "update-banner-dismissed",
            item: attemptId,
          },
          () => {
            set((state) => {
              const added = addToDeviceList(
                state.landingDismissedAttemptIds,
                attemptId,
                "update-banner-dismissed",
              );
              return added.kind === "applied"
                ? { landingDismissedAttemptIds: added.list }
                : state;
            });
          },
        );
      },
    }),
    {
      ...basePersistOptions(HOST_UPDATE_BANNER_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      partialize: (state): PersistedHostUpdateBannerState => ({
        snoozeUntilByVersion: state.snoozeUntilByVersion,
        landingDismissedAttemptIds: state.landingDismissedAttemptIds,
      }),
    },
  ),
);

// A dismissal in another window reaches this one's list.
installCrossWindowRehydrate(
  useHostUpdateBannerStore,
  HOST_UPDATE_BANNER_PERSIST_KEY,
);

/**
 * Returns true when the banner should be hidden because the user snoozed it
 * for the currently-advertised `latestVersion`. A newer `latestVersion`
 * cleanly re-arms because its key isn't in the persisted map.
 */
export function isHostUpdateBannerSnoozed(
  snoozeUntilByVersion: Readonly<Record<string, number>>,
  latestVersion: string,
  nowMs: number,
): boolean {
  if (!Object.hasOwn(snoozeUntilByVersion, latestVersion)) return false;
  const snoozedUntil = snoozeUntilByVersion[latestVersion];
  return nowMs < snoozedUntil;
}
