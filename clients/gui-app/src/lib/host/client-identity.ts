import {
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  type FirstPartyClientIdentity,
  type FirstPartyClientKind,
} from "@traycer/protocol/framework/index";
import { getClientAppVersion } from "@/lib/app-version";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";

/**
 * Use a recognizable low version for unstamped development builds. Admission
 * still uses the real compatibility epoch. An unstamped release must report a
 * missing version even if it bypasses the desktop packaging check for a strict
 * SemVer DESKTOP_VERSION.
 */
export const LOCAL_CLIENT_APP_VERSION = "0.0.0-local";

/**
 * THE GUI's client identity - one reviewed value, read by every transport this
 * renderer builds (local unary, local stream, remote mux).
 *
 * A function rather than a module constant for exactly one reason: `kind`
 * depends on `isMobileApp()` and `isWebApp()`, which the shell's entry sets
 * AFTER the static import graph (this module included) has evaluated - a
 * constant would be decided before the shell had said who it is. Every member
 * is still a process constant: the shell flag is set once before first render,
 * the epoch is a reviewed source-level decision, and the build version is
 * baked at bundle time. The first call happens no earlier than transport
 * construction, well after the entry ran, so every call returns the same
 * values - which is what lets the remote-session cache leave the identity out
 * of its key.
 */
export function getGuiClientIdentity(): FirstPartyClientIdentity {
  return {
    kind: guiClientKind(),
    compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
    appVersion:
      getClientAppVersion() ??
      (import.meta.env.DEV ? LOCAL_CLIENT_APP_VERSION : null),
  };
}

function guiClientKind(): FirstPartyClientKind {
  if (isMobileApp()) return "mobile";
  if (isWebApp()) return "web";
  return "desktop";
}
