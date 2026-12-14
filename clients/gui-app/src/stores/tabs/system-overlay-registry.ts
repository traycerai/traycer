/**
 * Registry for system overlay kinds (history | settings).
 *
 * On a wide window:
 *  - URL `?settingsOverlay=` / `?historyOverlay=` query param → MODAL
 *  - URL `/epics` path                                         → STRIP TAB
 * Settings is only ever the modal there: a `/settings/...` path is the
 * phone's Settings page, and a wide window shows it as the modal instead.
 *
 * This file centralises all overlay-specific dispatch so consumer code
 * can call `renderOverlayBody(active, onClose)` instead of switching on
 * `active.kind`.
 */
import type { ComponentType, ReactNode } from "react";
import type { TabNavigationIntent } from "@/lib/tab-navigation/intents";
import type {
  OpenSettingsModalOpts,
  SystemModalActive,
  SystemOverlayKind,
} from "@/stores/tabs/system-overlay-types";
import { historyOverlayModule } from "@/stores/tabs/overlays/history";
import { settingsOverlayModule } from "@/stores/tabs/overlays/settings";

const SYSTEM_OVERLAYS = {
  history: historyOverlayModule,
  settings: settingsOverlayModule,
} as const;

// ---------------------------------------------------------------------------
// Module shape
// ---------------------------------------------------------------------------

export interface SystemOverlayModule<K extends SystemOverlayKind> {
  readonly kind: K;
  /** Display label shown in the modal header. */
  readonly label: string;
  /** Lucide icon component shown next to the label. */
  readonly Icon: ComponentType<{ className: string | undefined }>;
  /**
   * Renders the body component for this overlay kind.
   * The dispatch helpers guarantee `active.kind === kind` at call time.
   */
  readonly renderBody: (
    active: SystemModalActive,
    onClose: () => void,
  ) => ReactNode;
  /**
   * Returns `true` when `pathname` matches this overlay's strip-tab
   * route (used to light up the header trigger even when on the tab
   * rather than the modal).
   */
  readonly isOverlayPath: (pathname: string) => boolean;
  /**
   * Offered every Escape that would close the modal, before it does. Returns
   * `true` when the body consumed the key for itself (the modal then stays
   * open), `false` to let the modal close. It runs from the dialog's own
   * document-level capture listener, ahead of any handler inside the body,
   * so it is the only place a body can keep Escape from closing the frame.
   */
  readonly consumeEscape: () => boolean;
  /**
   * How the modal becomes its strip tab ("Open as tab"), or `null` for an
   * overlay that is only ever a modal (Settings).
   */
  readonly promotion: SystemOverlayPromotion | null;
}

export interface SystemOverlayPromotion {
  /**
   * Runs just before the modal is promoted into its strip tab, while the
   * modal's body is still mounted — for state that has to survive the body
   * unmounting and the tab's body mounting later.
   */
  readonly prepare: () => void;
  /**
   * Runs when a promotion that `prepare` prepared for is refused (the tab
   * navigation's `onRejected`): the modal stays open, and no tab will arrive
   * to take what was handed over, so any handoff marked there must end here -
   * or it would outlive the modal's real close.
   */
  readonly abandon: () => void;
}

// ---------------------------------------------------------------------------
// Dispatch helpers
// ---------------------------------------------------------------------------

/**
 * Renders the modal body component for the currently active overlay.
 * Eliminates `if (kind === "settings") / else` switches in the modal host.
 */
export function renderOverlayBody(
  active: SystemModalActive,
  onClose: () => void,
): ReactNode {
  switch (active.kind) {
    case "settings":
      return SYSTEM_OVERLAYS.settings.renderBody(active, onClose);
    case "history":
      return SYSTEM_OVERLAYS.history.renderBody(active, onClose);
  }
}

/**
 * Returns the label and Icon for the active overlay kind.
 * Used by the modal header to avoid per-kind switches in the component.
 */
export function overlayMeta(active: SystemModalActive): {
  readonly label: string;
  readonly Icon: ComponentType<{ className: string | undefined }>;
} {
  return SYSTEM_OVERLAYS[active.kind];
}

/** Whether the active overlay's body consumed an Escape the modal received. */
export function overlayConsumesEscape(active: SystemModalActive): boolean {
  return SYSTEM_OVERLAYS[active.kind].consumeEscape();
}

/** How the active overlay becomes its strip tab, or `null` when it cannot. */
export function overlayPromotion(
  active: SystemModalActive,
): SystemOverlayPromotion | null {
  return SYSTEM_OVERLAYS[active.kind].promotion;
}

/**
 * Attempts to route a system-tab `intent` through the modal bridge API.
 * Returns `true` when the intent was handled (the API is live and the
 * intent kind is a known overlay kind); `false` when the caller should
 * fall through to direct TanStack navigation.
 *
 * `api.openSettings` receives `section` extracted from the intent;
 * `api.openHistory` receives no arguments.
 */
export function routeIntentViaModalBridge(
  intent: TabNavigationIntent,
  api: {
    readonly openHistory: () => void;
    readonly openSettings: (opts: OpenSettingsModalOpts) => void;
  },
): boolean {
  if (intent.kind === "history") {
    api.openHistory();
    return true;
  }
  if (intent.kind === "settings") {
    api.openSettings({
      section: intent.section,
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
    return true;
  }
  return false;
}
