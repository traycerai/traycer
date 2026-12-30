/**
 * Docs: see `src/components/settings/SETTINGS.md` § Search.
 *
 * Whether a settings row exists in THIS shell — one named predicate per gate.
 *
 * Each gated panel and the search-index entry that points into it call the
 * SAME function, so a gate is written exactly once: a row cannot render in a
 * shell where search withholds it, and search cannot offer a row the panel
 * will not draw. A result that navigates to a page and lights nothing reads
 * as "this takes me nowhere", which is worse than not offering it at all.
 *
 * No React here. The panels reach these through
 * `useSettingsAvailabilityContext()`, the search through the same hook in the
 * search box, and tests call them with a literal context.
 *
 * What a predicate may read is the SHELL: the runner host's bridges, the
 * desktop feature-settings bridge and the product identity — and only through
 * its context argument, never a global, so the context is the whole truth. It
 * never decides selected-host identity or a capability negotiated over host
 * RPC — a shell-level context has no stable answer to either, so rows gated
 * on them are not indexed and their enclosing page is. The existing bridge resolvers stay the source of truth for each
 * bridge; a predicate only names which bridge its row needs.
 *
 * Every member here is a fact about the shell, never a stored preference: a
 * preference has no shell-wide answer the moment it is per host or per
 * surface, and a predicate that reads one withholds a row from search while
 * its control is on screen. The one layout value that decides whether a
 * surface exists, `arrangement.mobileFooter`, is read by the layout form's
 * own rules (`components/layout-editor/regions/row-availability.ts`) rather
 * than by a predicate here.
 */
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { FeatureSettingsBridge } from "@/lib/desktop-feature-settings";
import {
  resolveDesktopAppUpdatesBridge,
  resolveDesktopPowerBridge,
  resolveDesktopZoomBridge,
} from "@/lib/windows/desktop-capabilities";

export interface SettingsAvailabilityContext {
  /** `null` in host-less shells, where every bridge-gated row is absent. */
  readonly runnerHost: IRunnerHost | null;
  /**
   * `getFeatureSettingsBridge()`, read by the caller at call time. It lives on
   * the window global rather than the runner host, so the caller resolves it
   * and a predicate never reads the global itself.
   */
  readonly featureSettings: FeatureSettingsBridge | null;
  /**
   * `isMobileApp()`, read by the caller at call time. Never captured at
   * module init: the Capacitor entry sets it before first render, and a module
   * evaluated earlier than that would freeze the wrong answer.
   */
  readonly mobileApp: boolean;
  /** `isWebApp()`, read by the caller at call time like `mobileApp`. */
  readonly webApp: boolean;
  /**
   * Whether the shell draws its PHONE layout right now: `useIsMobileViewport()`,
   * the same predicate every renderer that swaps layouts reads. Always true in
   * the installed app; in a browser tab it follows the window below 768px; the
   * desktop app's 960px window floor keeps it false there. The one viewport
   * fact here, because a layout row's availability keys on it (the form and
   * the surface it describes must agree), and search has to agree with both.
   */
  readonly phoneLayout: boolean;
  /**
   * `soundtrackOffered()`, read by the caller at call time: whether this build
   * has anything to play, which is a fact of the build and not a preference.
   */
  readonly soundtrackOffered: boolean;
  /**
   * `desktopRecordingChannel() !== null`, read by the caller at call time:
   * whether this shell can save a recording of the music.
   */
  readonly soundtrackRecordingOffered: boolean;
  /** `soundtrackEnabled`, subscribed: a row that needs Music on follows it. */
  readonly soundtrackOn: boolean;
  /** `tracyEnabled`, subscribed: Tracy's layout choices follow her switch. */
  readonly tracyOn: boolean;
}

/** Rendered in every shell. */
export function alwaysAvailable(
  _context: SettingsAvailabilityContext,
): boolean {
  return true;
}

/**
 * Offered by no shell: a page the sidebar no longer lists
 * (`RETIRED_SETTINGS_SECTION_IDS`), whose route still resolves. Search must
 * not lead anyone to it either.
 */
export function neverOffered(_context: SettingsAvailabilityContext): boolean {
  return false;
}

/**
 * Voice input — the mobile app dictates through its own recognizer or not at
 * all (`useDictationAvailability`), so without one the toggle would control
 * nothing.
 */
export function isVoiceInputRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return (
    !context.mobileApp || (context.runnerHost?.deviceDictation ?? null) !== null
  );
}

/**
 * Opening behavior › Links — the installed mobile app and the website send a
 * clicked web link to the person's own browser (`lib/links/open-link.ts`):
 * their browser tile only views a host's browser and brings none of the
 * person's sign-ins. Neither reads the stored choice, so the rows would decide
 * nothing there.
 */
export function isLinkOpenRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return !context.mobileApp && !context.webApp;
}

/**
 * Sounds › Soundtrack — a build with nothing to play has nothing to set, and on
 * the phone its background audio and autoplay are still to be settled.
 */
export function isSoundtrackRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return !context.mobileApp && context.soundtrackOffered;
}

/**
 * Sounds › Soundtrack › Record session — only a staging desktop build
 * can save one, and says so through its bridge.
 */
export function isSoundtrackRecordingRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return (
    isSoundtrackRowAvailable(context) && context.soundtrackRecordingOffered
  );
}

/**
 * Sounds › Soundtrack › Playback controls, and the buttons it turns on: they
 * move music, so with Music off there is nothing for them to do. Their setting
 * stays as it was.
 */
export function isPlaybackControlsRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return isSoundtrackRowAvailable(context) && context.soundtrackOn;
}

/**
 * Layout › Top bar ▸ Tracy: with Tracy off there is no row of hers to place.
 * The choice made for it stays as it was.
 */
export function isTracyTabRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return context.tracyOn;
}

/**
 * Prevent sleep — its only consumer holds an OS power-save blocker through
 * the desktop power bridge, so the row exists only where that bridge does.
 */
export function isPreventSleepRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return (
    context.runnerHost !== null &&
    resolveDesktopPowerBridge(context.runnerHost) !== null
  );
}

/**
 * Layout › Usage and resources ▸ "Status bar on small screens" (L-51): the
 * switch the phone layout's footer mounts from (`useStatusBarVisible`), so it
 * exists wherever that layout is drawn - the installed app, and a browser tab
 * below 768px - and nowhere else.
 */
export function isMobileFooterRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return context.phoneLayout;
}

/**
 * Layout rows the installed app can never draw, whatever its window: it
 * always draws its own header and no tab strip or sidebar, so the tab
 * strip's placement, view and overflow, the sidebar's side, the readings on
 * agent rows (the phone's switcher lists draw none), the reading width (a
 * phone is narrower than even the Comfortable column) and the minimap's edge
 * rail (its minimap is the tile bar's drawer, which ignores the region) have
 * no effect there. A narrow BROWSER tab keeps them: widening the window is
 * the way back, which the form says (`wideLayoutRow`).
 */
export function isDesktopLayoutRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return !context.mobileApp;
}

/**
 * Layout › Composer ▸ Access: the phone layout's composer draws Access one
 * way, so there the row would have nothing to choose.
 */
export function isAccessRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return !context.phoneLayout;
}

/**
 * Layout › Customize layout - the canvas editor, and every door that offers it
 * by name. It needs a window wider than the phone layout ever draws
 * (`LAYOUT_EDITOR_MIN_WIDTH`), and the installed app is a phone-layout product
 * on every device, so there it can never open. A narrow DESKTOP window keeps
 * it: widening the window is the way in, and the page says so.
 */
export function isLayoutEditorAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return !context.mobileApp;
}

/**
 * Start page & tools › Diff viewer ▸ Diff layout: the phone layout draws every
 * diff in one column whatever is chosen, so there the row would decide nothing.
 */
export function isDiffLayoutRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return !context.phoneLayout;
}

/** General › Agent feedback — the desktop feature-settings bridge. */
export function isAgentFeedbackRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return context.featureSettings !== null;
}

/**
 * General › When you quit Traycer — the desktop's host lifecycle bridge.
 * Present in every desktop launch, including one with no local host (where
 * it is the only way back), and absent on the phone and in the browser.
 */
export function isHostLifecycleRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return (
    !context.mobileApp &&
    context.runnerHost !== null &&
    context.runnerHost.hostLifecycle !== null
  );
}

/** Appearance › Zoom — the desktop zoom bridge. */
export function isZoomRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return (
    context.runnerHost !== null &&
    resolveDesktopZoomBridge(context.runnerHost) !== null
  );
}

/** Alerts › System › OS notifications — the OS notification-settings pointer. */
export function isSystemNotificationsRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return (
    context.runnerHost !== null &&
    context.runnerHost.notifications.systemSettings !== null
  );
}

/** Alerts › System › Push notifications — the OS push permission of a phone shell. */
export function isPushPermissionRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return (
    context.runnerHost !== null && context.runnerHost.pushPermission !== null
  );
}

/** Alerts › System › Browser alerts — the website's browser permission. */
export function isBrowserAlertsRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return (
    context.runnerHost !== null &&
    context.runnerHost.notifications.browserPermission !== null
  );
}

/** Alerts › System — drawn where any of its rows is. */
export function isAlertsSystemGroupAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return (
    isSystemNotificationsRowAvailable(context) ||
    isBrowserAlertsRowAvailable(context) ||
    isPushPermissionRowAvailable(context)
  );
}

/**
 * General › Traycer Desktop — the desktop app's own version and update check /
 * download / restart controls (`DesktopAppUpdatesBridge`). Absent on mobile and
 * web shells; `traycer-host` versions remain on Host Overview.
 */
export function isDesktopAppUpdatesRowAvailable(
  context: SettingsAvailabilityContext,
): boolean {
  return (
    !context.mobileApp &&
    context.runnerHost !== null &&
    resolveDesktopAppUpdatesBridge(context.runnerHost) !== null
  );
}
