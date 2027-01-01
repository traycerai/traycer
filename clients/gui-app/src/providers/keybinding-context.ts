/**
 * Three leader dimensions, tracked independently:
 *  - **Primary leader** (`mod`, default ⌘/Ctrl): drives the active Epic
 *    group's tab strip via `tab.switch.byDigit`, or whichever overlay scope
 *    currently owns `mod` (e.g. the model picker's provider rail).
 *  - **Sub-leader** (`alt`, default ⌥): drives the header tab strip via
 *    `epic.switch.byDigit`, the active settings sub-section via
 *    `app.settings.section.byDigit`, or an overlay scope that owns `alt`
 *    (e.g. the model picker's reasoning footer).
 *  - **Shifted primary leader** (`modShift`, default ⌘⇧): a third, disjoint
 *    index space - today only the model picker's profile dropdown owns it
 *    (`model.profile.byDigit`). Kept fully separate from `mod` so adding a
 *    profile can never shift the provider rail's digits, and vice versa.
 *
 * Ownership is resolved through the leader-scope stack (see
 * `lib/keybindings/leader-scope.ts`): `modOwnerScopeId` / `altOwnerScopeId` /
 * `modShiftOwnerScopeId` name the scope whose action currently owns each
 * modifier's visible hint. A clean bare `mod` or `alt` hold also publishes the
 * other ordinary leader's owner when a DIFFERENT scope owns it, so two sibling
 * app scopes (canvas tabs + header tabs) show `⌘` and `⌥` bindings together.
 * `modShift` is exact-owner-only, so an unowned Cmd+Shift hold cannot reveal
 * ordinary leader badges. Consumer hooks still gate their badges on their own
 * scope id, so badges only light up on the surface that handles the chord.
 *
 * This context exposes visual hint eligibility, not raw physical key state.
 * Digit shortcuts still dispatch immediately from the global listener.
 */
import { createContext, use } from "react";
import {
  LEADER_SCOPE_CANVAS_TABS,
  LEADER_SCOPE_HEADER_TABS,
  LEADER_SCOPE_MODEL_PICKER,
  LEADER_SCOPE_SETTINGS,
} from "@/lib/keybindings/leader-scope";

// Exported so the model picker's profile dropdown (and Settings' reuse of the
// same component) can cap its displayed ⌘⇧-digit shortcut hints at exactly the
// range `model.profile.byDigit` actually dispatches - one shared limit, no
// duplicated magic number to drift out of sync.
export const SINGLE_DIGIT_LEADER_INDEX_LIMIT = 10;
export const PICKER_REASONING_LEADER_INDEX_LIMIT = 9;
const CANVAS_TAB_LEADER_INDEX_LIMIT = 9;

/**
 * Match dispatch and picker shortcuts. Keys 1–9 select indices 0–8 and
 * 0 selects index 9. Using index + 1 would advertise an untypable "10".
 */
export function singleDigitLeaderDigitFor(index: number): string {
  return index === SINGLE_DIGIT_LEADER_INDEX_LIMIT - 1
    ? "0"
    : String(index + 1);
}

export type LeaderModifier = "mod" | "alt" | "modShift";

export interface LeaderState {
  /** True while the primary-leader owner is qualified and visible. */
  readonly modHeld: boolean;
  /** True while the sub-leader owner is qualified and visible. */
  readonly altHeld: boolean;
  /** True while the ⌘⇧ profile-digit owner is qualified and visible. */
  readonly modShiftHeld: boolean;
  /** Each owner ID is null unless its corresponding hint is visible. */
  readonly modOwnerScopeId: string | null;
  readonly altOwnerScopeId: string | null;
  readonly modShiftOwnerScopeId: string | null;
}

const DEFAULT_LEADER_STATE: LeaderState = {
  modHeld: false,
  altHeld: false,
  modShiftHeld: false,
  modOwnerScopeId: null,
  altOwnerScopeId: null,
  modShiftOwnerScopeId: null,
};

export const LeaderHeldContext =
  createContext<LeaderState>(DEFAULT_LEADER_STATE);

export function useLeaderState(): LeaderState {
  return use(LeaderHeldContext);
}

/**
 * Show a held modifier only for its owning scope and below any index cap.
 * Preserve its literal type so callers need handle only their own modifier.
 */
function useLeaderModifierForScope<M extends LeaderModifier>(
  scopeId: string,
  modifier: M,
  index: number,
  indexLimit: number | null,
): M | null {
  const leader = use(LeaderHeldContext);
  if (indexLimit !== null && index >= indexLimit) return null;
  if (modifier === "mod") {
    return leader.modHeld && leader.modOwnerScopeId === scopeId
      ? modifier
      : null;
  }
  if (modifier === "alt") {
    return leader.altHeld && leader.altOwnerScopeId === scopeId
      ? modifier
      : null;
  }
  return leader.modShiftHeld && leader.modShiftOwnerScopeId === scopeId
    ? modifier
    : null;
}

/**
 * Primary-leader badge for the active Epic group's tab strip. Lights up only
 * when the canvas-tab scope owns `mod`, and only for the active pane whose tabs
 * the shortcut will actually switch.
 */
export function useCanvasTabLeaderModifierForIndex(
  index: number,
  enabled: boolean,
): "mod" | null {
  const modifier = useLeaderModifierForScope(
    LEADER_SCOPE_CANVAS_TABS,
    "mod",
    index,
    CANVAS_TAB_LEADER_INDEX_LIMIT,
  );
  return enabled ? modifier : null;
}

/**
 * Sub-leader badge for the header tab strip. Lights up only when the header tab
 * scope owns `alt` - settings and overlay scopes suppress these badges while
 * they own the same modifier.
 */
export function useTabLeaderModifierForIndex(index: number): "alt" | null {
  return useLeaderModifierForScope(
    LEADER_SCOPE_HEADER_TABS,
    "alt",
    index,
    null,
  );
}

/**
 * Sub-leader badge for the Settings sidebar. The settings scope only owns `alt`
 * while its settings-section action is active (settings route or modal), so
 * gating on `alt` ownership by the settings scope captures that scoping.
 */
export function useSettingsLeaderModifierForIndex(index: number): "alt" | null {
  return useLeaderModifierForScope(
    LEADER_SCOPE_SETTINGS,
    "alt",
    index,
    SINGLE_DIGIT_LEADER_INDEX_LIMIT,
  );
}

export function usePickerProviderLeaderForIndex(index: number): "mod" | null {
  return useLeaderModifierForScope(
    LEADER_SCOPE_MODEL_PICKER,
    "mod",
    index,
    SINGLE_DIGIT_LEADER_INDEX_LIMIT,
  );
}

/**
 * Sub-leader badge for the model picker's reasoning footer. Callers also gate
 * disabled levels. Zero is reserved for Fast, leaving levels 1–9.
 */
export function usePickerReasoningLeaderForIndex(index: number): "alt" | null {
  return useLeaderModifierForScope(
    LEADER_SCOPE_MODEL_PICKER,
    "alt",
    index,
    PICKER_REASONING_LEADER_INDEX_LIMIT,
  );
}

/** Fast's zero badge shares the model settings modifier, even without levels. */
export function usePickerFastModeLeader(): "alt" | null {
  return useLeaderModifierForScope(LEADER_SCOPE_MODEL_PICKER, "alt", 0, null);
}

/**
 * Third-tier hint-visibility signal for the model picker's `modShift` (⌘⇧
 * profile) dimension. Non-null only while the picker scope owns `modShift`
 * (picker open AND the active provider has 2+ profiles) - a distinct index
 * space from the provider rail's `mod` and the reasoning footer's `alt`.
 */
export function usePickerProfileLeaderForIndex(
  index: number,
): "modShift" | null {
  return useLeaderModifierForScope(
    LEADER_SCOPE_MODEL_PICKER,
    "modShift",
    index,
    SINGLE_DIGIT_LEADER_INDEX_LIMIT,
  );
}
