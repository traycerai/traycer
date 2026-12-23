import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type {
  DesktopAppUpdatesBridge,
  DesktopGlobalShortcutsBridge,
  DesktopHostControllerStatusBridge,
  DesktopMenuBridge,
  DesktopMenuPopupBridge,
  DesktopPowerBridge,
  DesktopSupportBridge,
  DesktopTrackpadScrollPhaseBridge,
  DesktopWindowsBridge,
  DesktopZoomBridge,
} from "@/lib/windows/types";

/** Preload platform identity; browser user agents are not a desktop capability. */
export function resolveDesktopPlatform(
  runnerHost: IRunnerHost,
): "darwin" | "win32" | "linux" | null {
  const menu: unknown = Reflect.get(runnerHost, "menu");
  if (!isRecord(menu)) return null;
  const platform = menu.platform;
  return platform === "darwin" || platform === "win32" || platform === "linux"
    ? platform
    : null;
}

export function resolveDesktopMenuBridge(
  runnerHost: IRunnerHost,
): DesktopMenuBridge | null {
  const value: unknown = Reflect.get(runnerHost, "menu");
  return isDesktopMenuBridge(value) ? value : null;
}

export function resolveDesktopMenuPopupBridge(
  runnerHost: IRunnerHost,
): DesktopMenuPopupBridge | null {
  const value: unknown = Reflect.get(runnerHost, "menu");
  return isDesktopMenuPopupBridge(value) ? value : null;
}

export function resolveDesktopSupportBridge(
  runnerHost: IRunnerHost,
): DesktopSupportBridge | null {
  const value: unknown = Reflect.get(runnerHost, "support");
  return isDesktopSupportBridge(value) ? value : null;
}

export function resolveDesktopAppUpdatesBridge(
  runnerHost: IRunnerHost,
): DesktopAppUpdatesBridge | null {
  const value: unknown = Reflect.get(runnerHost, "appUpdates");
  return isDesktopAppUpdatesBridge(value) ? value : null;
}

export function resolveDesktopPowerBridge(
  runnerHost: IRunnerHost,
): DesktopPowerBridge | null {
  const value: unknown = Reflect.get(runnerHost, "power");
  return isDesktopPowerBridge(value) ? value : null;
}

export function resolveDesktopZoomBridge(
  runnerHost: IRunnerHost,
): DesktopZoomBridge | null {
  const value: unknown = Reflect.get(runnerHost, "zoom");
  return isDesktopZoomBridge(value) ? value : null;
}

export function resolveDesktopTrackpadScrollPhaseBridge(
  runnerHost: IRunnerHost,
): DesktopTrackpadScrollPhaseBridge | null {
  const value: unknown = Reflect.get(runnerHost, "trackpadScrollPhase");
  return isDesktopTrackpadScrollPhaseBridge(value) ? value : null;
}

export function resolveDesktopHostControllerStatusBridge(
  runnerHost: IRunnerHost,
): DesktopHostControllerStatusBridge | null {
  const value: unknown = Reflect.get(runnerHost, "hostControllerStatus");
  return isDesktopHostControllerStatusBridge(value) ? value : null;
}

export function resolveDesktopGlobalShortcutsBridge(
  runnerHost: IRunnerHost,
): DesktopGlobalShortcutsBridge | null {
  const value: unknown = Reflect.get(runnerHost, "globalShortcuts");
  return isDesktopGlobalShortcutsBridge(value) ? value : null;
}

function isDesktopMenuBridge(value: unknown): value is DesktopMenuBridge {
  return isRecord(value) && typeof value.onCommand === "function";
}

function isDesktopMenuPopupBridge(
  value: unknown,
): value is DesktopMenuPopupBridge {
  return (
    isRecord(value) &&
    typeof value.openTopLevel === "function" &&
    typeof value.getSnapshot === "function" &&
    typeof value.executeItem === "function" &&
    typeof value.onChange === "function"
  );
}

function isDesktopSupportBridge(value: unknown): value is DesktopSupportBridge {
  return (
    isRecord(value) &&
    typeof value.getSnapshot === "function" &&
    typeof value.revealLog === "function" &&
    typeof value.submitReport === "function"
  );
}

function isDesktopAppUpdatesBridge(
  value: unknown,
): value is DesktopAppUpdatesBridge {
  return (
    isRecord(value) &&
    typeof value.getSnapshot === "function" &&
    typeof value.checkForUpdates === "function" &&
    typeof value.setAllowPrerelease === "function" &&
    typeof value.downloadUpdate === "function" &&
    typeof value.installUpdate === "function" &&
    typeof value.resolveCompatRecovery === "function" &&
    typeof value.onChange === "function"
  );
}

function isDesktopPowerBridge(value: unknown): value is DesktopPowerBridge {
  return isRecord(value) && typeof value.setSleepBlocked === "function";
}

function isDesktopTrackpadScrollPhaseBridge(
  value: unknown,
): value is DesktopTrackpadScrollPhaseBridge {
  return isRecord(value) && typeof value.onEvent === "function";
}

function isDesktopZoomBridge(value: unknown): value is DesktopZoomBridge {
  return (
    isRecord(value) &&
    Array.isArray(value.ladder) &&
    typeof value.get === "function" &&
    typeof value.set === "function" &&
    typeof value.stepIn === "function" &&
    typeof value.stepOut === "function" &&
    typeof value.reset === "function" &&
    typeof value.onChange === "function"
  );
}

function isDesktopGlobalShortcutsBridge(
  value: unknown,
): value is DesktopGlobalShortcutsBridge {
  return (
    isRecord(value) &&
    typeof value.getSnapshot === "function" &&
    typeof value.set === "function" &&
    typeof value.onChange === "function"
  );
}

function isDesktopHostControllerStatusBridge(
  value: unknown,
): value is DesktopHostControllerStatusBridge {
  return isRecord(value) && typeof value.onChange === "function";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function resolveDesktopWindowsBridge(
  runnerHost: IRunnerHost,
): DesktopWindowsBridge | null {
  const value: unknown = Reflect.get(runnerHost, "windows");
  return isDesktopWindowsBridge(value) ? value : null;
}

function hasFunctions(
  value: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): boolean {
  for (const key of keys) {
    if (typeof value[key] !== "function") return false;
  }
  return true;
}

// `requestOpenDraftInNewWindow` is intentionally NOT listed: it is optional and
// capability-probed at its call site (`use-draft-open-in-new-window`), for the
// same skew reason as `perWindowState.clear` below - requiring it would fail
// the whole bridge guard against a preload built before draft moves existed.
const ROOT_FN_KEYS = [
  "list",
  "onChange",
  "requestNew",
  "requestFocus",
  "requestClose",
  "requestOpenEpicInNewWindow",
] as const;
const OWNERSHIP_FN_KEYS = ["snapshot", "claim", "release", "onChange"] as const;
// `clear` is intentionally NOT listed here. It is an optional, capability-probed
// method (see `DesktopWindowsBridge.perWindowState.clear?` in lib/windows/types).
// Requiring it in this guard would make an older preload (built before the
// per-window `clear` RPC existed) fail the WHOLE bridge guard on a
// renderer/preload version skew -> silent fallback to web-mode localStorage,
// reverting canvas/landing-draft persistence. It is probed at the wipe call site
// (`typeof perWindowState.clear === "function"`) instead.
const PER_WINDOW_FN_KEYS = ["get", "update", "onChange"] as const;
const AUTH_FN_KEYS = ["get", "set", "onChange"] as const;

function isDesktopWindowsBridge(value: unknown): value is DesktopWindowsBridge {
  if (!isRecord(value)) return false;
  if (typeof value.windowId !== "string") return false;
  if (!hasFunctions(value, ROOT_FN_KEYS)) return false;
  if (!isRecord(value.ownership) || !isRecord(value.perWindowState)) {
    return false;
  }
  if (!isRecord(value.authSession)) return false;
  return (
    hasFunctions(value.ownership, OWNERSHIP_FN_KEYS) &&
    hasFunctions(value.perWindowState, PER_WINDOW_FN_KEYS) &&
    hasFunctions(value.authSession, AUTH_FN_KEYS)
  );
}
