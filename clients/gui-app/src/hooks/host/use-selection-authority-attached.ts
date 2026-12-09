import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * Whether this window's selection kernel has attached and published a snapshot.
 *
 * `useEffectiveHostId()` answers `null` while nobody has answered YET, and
 * only this flag tells that apart from an answer: `false` is the store's
 * DETACHED default, before `mountSelectionAuthorityBridge` pushes its first
 * kernel snapshot, while `true` alongside a null host is an answer - Traycer
 * cloud serves (`useServedByCloud()`), or nothing can (the window-modal case).
 *
 * Any surface that presents a FAILURE on a null effective host must gate on
 * this. The bridge mounts in an effect, and React runs child effects before
 * parent ones, so a consumer that skips the gate reliably renders its failure
 * state once during its own bootstrap, before the authority has spoken.
 */
export function useSelectionAuthorityAttached(): boolean {
  return useSelectionAuthorityStore((state) => state.attached);
}
