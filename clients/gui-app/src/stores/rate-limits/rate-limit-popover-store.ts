import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  providerIdSchema,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";
import { preferenceStorage } from "@/lib/persist/preference-storage";

/**
 * The Overview tab, one tab per connected host-RPC provider, and - when the
 * account is eligible - the GUI-sourced "traycer" tab. `"traycer"` is a
 * subscription entry with its own account query, outside the adapter inventory.
 */
export type RateLimitPopoverTab = "overview" | ProviderId;

interface RateLimitPopoverSize {
  readonly widthPx: number;
  readonly heightPx: number;
}

/**
 * One profile card the panel should bring into view on its next paint: the
 * strip's deep link from a segment to the account it describes. `profileId`
 * is `null` for the provider's ambient card.
 */
export interface RateLimitPopoverRevealTarget {
  readonly providerId: RateLimitProviderId;
  readonly profileId: string | null;
}

interface RateLimitPopoverStoreState {
  readonly activeTab: RateLimitPopoverTab;
  readonly size: RateLimitPopoverSize | null;
  /**
   * Session-only, never persisted: a reveal is a gesture, and a panel that
   * scrolled to last week's card on every open would be answering a click
   * nobody made.
   */
  readonly revealProfile: RateLimitPopoverRevealTarget | null;
  readonly setActiveTab: (tab: RateLimitPopoverTab) => void;
  readonly setSize: (size: RateLimitPopoverSize | null) => void;
  /**
   * Arms a reveal AND selects the provider's tab, since the card can only be
   * in view on the tab that draws it. The card consumes the reveal once it
   * has scrolled (`clearRevealProfile`).
   */
  readonly requestRevealProfile: (target: RateLimitPopoverRevealTarget) => void;
  readonly clearRevealProfile: () => void;
}

const RATE_LIMIT_POPOVER_PERSIST_KEY = persistKey(STORE_KEYS.rateLimitPopover);

function persistedActiveTab(persistedState: unknown): RateLimitPopoverTab {
  if (typeof persistedState !== "object" || persistedState === null) {
    return "overview";
  }
  if (!("activeTab" in persistedState)) return "overview";
  const activeTab = persistedState.activeTab;
  if (activeTab === "overview" || activeTab === "traycer") return activeTab;
  const result = providerIdSchema.safeParse(activeTab);
  return result.success ? result.data : "overview";
}

function persistedSize(persistedState: unknown): RateLimitPopoverSize | null {
  if (typeof persistedState !== "object" || persistedState === null)
    return null;
  if (!("size" in persistedState)) return null;
  const size = persistedState.size;
  if (typeof size !== "object" || size === null) return null;
  if (!("widthPx" in size) || !("heightPx" in size)) return null;
  const { widthPx, heightPx } = size;
  if (
    typeof widthPx !== "number" ||
    !Number.isFinite(widthPx) ||
    widthPx <= 0 ||
    typeof heightPx !== "number" ||
    !Number.isFinite(heightPx) ||
    heightPx <= 0
  ) {
    return null;
  }
  return { widthPx, heightPx };
}

export const useRateLimitPopoverStore = create<RateLimitPopoverStoreState>()(
  persistRouted(
    (set, get) => ({
      activeTab: "overview",
      size: null,
      revealProfile: null,
      setActiveTab: (activeTab) => {
        if (get().activeTab === activeTab) return;
        set({ activeTab });
      },
      requestRevealProfile: (target) => {
        set({ activeTab: target.providerId, revealProfile: target });
      },
      clearRevealProfile: () => {
        if (get().revealProfile === null) return;
        set({ revealProfile: null });
      },
      setSize: (size) => {
        const currentSize = get().size;
        if (
          currentSize?.widthPx === size?.widthPx &&
          currentSize?.heightPx === size?.heightPx
        ) {
          return;
        }
        set({ size });
      },
    }),
    {
      ...basePersistOptions(RATE_LIMIT_POPOVER_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      merge: (persistedState, currentState) => ({
        ...currentState,
        activeTab: persistedActiveTab(persistedState),
        size: persistedSize(persistedState),
        revealProfile: null,
      }),
      partialize: (state) => ({
        activeTab: state.activeTab,
        size: state.size,
      }),
    },
  ),
);
