import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";

/**
 * THE app-wide host: the computer that serves this app, which every following
 * (`null`) surface resolves against and every window-global consumer
 * re-points on.
 *
 * Read from the authority's projection rather than from the bound
 * `HostClient`: the authority can name a host whose directory row has not
 * arrived, and the client's answer there is `null` - the same answer it gives
 * for "no host at all". `null` here means no computer serves: Traycer cloud
 * does (`useServedByCloud()`), or nothing does yet. Computer work then reads
 * `computerNeeded` from its query rather than waiting.
 *
 * The derivation's own pick, which can be a computer still connecting while
 * the cloud or another computer serves, is {@link useDerivedEffectiveHostId}.
 */
export function useEffectiveHostId(): string | null {
  return useSelectionAuthorityStore(servingComputerHostIdOf);
}

/**
 * The selection authority's derived effective computer, serving or not. For
 * readers of the derivation itself - window narration, a door cover, the
 * account menu's checked row - never for choosing where work is sent.
 */
export function useDerivedEffectiveHostId(): string | null {
  return useSelectionAuthorityStore((state) => state.effectiveHostId);
}
