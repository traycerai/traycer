import type { HostLifecycleView } from "@traycer-clients/shared/platform/runner-host";

/**
 * Main's live admittedAs identifies terminal runs (`traycer host start`).
 * Service mode does not govern them. Explain the terminal run and disable
 * stop, restart and update. A missing supervisor or older CLI can leave
 * admittedAs null, so keep ordinary controls then. The CLI still refuses
 * desktop attempts on foreground runs with E_HOST_NOT_SERVICE_RUN.
 */
export function isForegroundHostRun(
  view: HostLifecycleView | undefined,
): boolean {
  return view !== undefined && view.applied.admittedAs === "foreground";
}
