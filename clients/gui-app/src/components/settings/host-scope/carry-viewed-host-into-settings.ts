import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

/**
 * A watching surface's host travels with a jump into Settings.
 *
 * Without this, scoping Usage (or the resource monitor) to host B and pressing
 * a Settings CTA opens controls for whatever host Settings last showed — the
 * action was invoked FROM B's numbers, so changes made next would target the
 * wrong machine.
 *
 * Carry even a followed host because Settings may hold a stale pin.
 *
 * The target stays pending until Settings can resolve its environment.
 */
export function carryViewedHostIntoSettingsScope(
  displayedHostId: string | null,
): void {
  // Traycer cloud is no computer: a surface it serves carries none.
  if (displayedHostId === null || displayedHostId === POOL_HOST_ID) return;
  useSettingsHostScopeStore.getState().requestHost(displayedHostId);
}
