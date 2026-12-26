import type { ConnectorSettingsIntent } from "@/stores/tabs/settings-open-intent-store";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorCatalogueIdForProvider } from "@traycer/protocol/environment/connector-catalogue";
import type { SurfaceGroupId } from "@/components/layout-editor/regions/region-grammar";
import type { RegionId } from "@/lib/layout/region-id";
import type { SettingsSectionId } from "@/lib/settings-sections";
import {
  useSettingsSearchStore,
  type LayoutLandingTarget,
  type SettingsRevealRequest,
} from "@/stores/settings/settings-search-store";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { settingsSectionPath } from "@/stores/tabs/kinds/settings";
import { useTabsStore } from "@/stores/tabs/store";

/**
 * Move the Settings surface to `sectionId`, whichever surface it is.
 *
 * Settings renders in two places — a modal overlay and a system tab — and a
 * panel has no way to tell which one is hosting it. The modal bridge does:
 * with the overlay up it swaps the section in place, and otherwise
 * `openSettings` focuses an existing settings TAB at that section (or opens
 * the modal if there is none). Callers therefore get correct behaviour in both
 * modes without reaching for router hooks, which the modal — or a unit test —
 * may not have.
 *
 * Three callers now: the keybinding router adapter, and the two halves of the
 * Providers <-> Fallback cross-link - the Fallback panel's profile-step hint
 * pointing at Providers, and Providers ▸ Profiles & Limits pointing back. The
 * panel pair is why the indirection exists: a router `Link` is wrong in a
 * panel, because under the modal overlay it navigates the router BEHIND the
 * overlay rather than moving the section the user is looking at.
 *
 * Returns whether a Settings surface was actually reached. It is `false` only
 * when the bridge has not published an API yet - a cold launch behind
 * `HostReadyGate` - and a caller whose whole gesture is this navigation (the
 * layout editor's width-gate redirect) has to say something rather than look
 * like a dead press. Every caller that navigates AS PART of something else
 * ignores it, which is why this is a return value and not a throw.
 */
export function navigateToSettingsSection(
  sectionId: SettingsSectionId,
): boolean {
  return moveSettingsTo(sectionId, null);
}

/**
 * As {@link navigateToSettingsSection}, and runs `onSettled` once Settings is up
 * on the section or has turned out not to open.
 */
export function openSettingsSection(
  sectionId: SettingsSectionId,
  onSettled: () => void,
): boolean {
  return moveSettingsTo(sectionId, {
    onShown: onSettled,
    onRejected: onSettled,
  });
}

interface SettingsMoveOutcome {
  /** Settings is up on the section. */
  readonly onShown: () => void;
  /** Settings turned out not to open after all. */
  readonly onRejected: () => void;
}

function moveSettingsTo(
  sectionId: SettingsSectionId,
  outcome: SettingsMoveOutcome | null,
): boolean {
  const api = getSystemTabModalApi();
  if (api === null) return false;
  if (api.isOverlayActive("settings")) {
    api.setSection(sectionId);
    outcome?.onShown();
    return true;
  }
  api.openSettings({
    section: sectionId,
    resetToGeneral: false,
    tab: null,
    draft: null,
    hostId: null,
    ...outcome,
  });
  return true;
}

/**
 * Dismiss whichever system overlay is up, if any. No-op when none is.
 *
 * The Settings and History modals are portalled dialogs over the whole app, so
 * a surface that takes the app over - the layout editor - has to put them away
 * rather than open behind them (L-91).
 *
 * The `active` guard is the load-bearing half: `close()` walks the router's
 * history back when the entry it would pop is an overlay entry, and with no
 * overlay open that test can still pass, which would turn "customize this
 * layout" into "go back".
 */
export function closeSystemOverlay(): void {
  const api = getSystemTabModalApi();
  if (api === null || api.active === null) return;
  api.close();
}

/**
 * Move the Settings surface to `sectionId` and land on the row carrying
 * `anchor`, or at the page's top for `null`.
 */
export function navigateToSettingsAnchor(
  sectionId: SettingsSectionId,
  anchor: string | null,
): boolean {
  return navigateToRequest(
    useSettingsSearchStore.getState().requestReveal(sectionId, anchor),
  );
}

/**
 * Move the Settings surface to Customization's Layout tab AND say where on
 * it to land: a region's row, or an area.
 *
 * The companion to {@link navigateToSettingsAnchor}, for the places no anchor
 * names. Two of its callers are the layout editor's: its width-gate redirect,
 * which below 1100px sends the user to the region they asked for instead of
 * opening a canvas (A.5), and its exit, which returns a session opened from
 * this page to the area it was opened from.
 */
export function navigateToLayoutRegion(regionId: RegionId): boolean {
  return navigateToLayoutPlace({ kind: "region", regionId });
}

/**
 * One list row inside a region's own section, by its `data-sortable-id`: the
 * controller a reason names when that is not the region itself (a provider
 * in Usage limits' Profiles list, U5).
 */
export function navigateToLayoutRegionRow(
  regionId: RegionId,
  row: string,
): boolean {
  return navigateToLayoutPlace({ kind: "region-row", regionId, row });
}

/** `null` is Layout presets. */
export function navigateToLayoutArea(area: SurfaceGroupId | null): boolean {
  return navigateToLayoutPlace({ kind: "area", area });
}

function navigateToLayoutPlace(place: LayoutLandingTarget): boolean {
  return navigateToRequest(
    useSettingsSearchStore.getState().requestPlace("appearance", place),
  );
}

/**
 * The navigation half of a landing, once its `request` is in the store. Asked
 * for first, so a page the navigation renders at once already finds it, and
 * dropped when no Settings surface is reached, now or once the navigation has
 * run its course: nothing is coming to land it, and neither it nor the section
 * a kept Settings tab already moved to for it may greet whoever opens Settings
 * later.
 */
function navigateToRequest(request: SettingsRevealRequest): boolean {
  const drop = (): void => {
    useSettingsSearchStore.getState().clearReveal(request);
    useAppearancePageStore.getState().takeBack(request);
  };
  const own = (): void => {
    // The person asked for where the page is now, so no older landing, and no
    // leaving the retired page's link, takes it back.
    const page = useAppearancePageStore.getState();
    if (request.section === "appearance") page.setSection(page.section);
  };
  const reached = moveSettingsTo(request.section, {
    onShown: own,
    onRejected: drop,
  });
  if (!reached) drop();
  return reached;
}

/**
 * Move the Settings TAB's own section without activating anything.
 *
 * `navigateToSettingsSection` is a command: it focuses the Settings tab, which
 * in a split takes the partner's focus and route. This is for the caller that
 * has to change what Settings shows while Settings is not the focused surface -
 * Settings is only remembering where it is, and the section it draws follows
 * that remembered path whenever a split partner owns the route.
 */
export function rememberSettingsTabSection(sectionId: SettingsSectionId): void {
  useTabsStore
    .getState()
    .rememberSystemTabPath("settings", settingsSectionPath(sectionId));
}

/** The visit is held at the opener, so closing it never navigates the task away. */
export function connectorSettingsIntent(
  provider: ConnectorProviderId,
  returnTo: ConnectorSettingsIntent["returnTo"],
): ConnectorSettingsIntent {
  const catalogueId = connectorCatalogueIdForProvider(provider);
  if (catalogueId === null) throw new Error("Unknown connector");
  return { catalogueId, returnTo };
}
