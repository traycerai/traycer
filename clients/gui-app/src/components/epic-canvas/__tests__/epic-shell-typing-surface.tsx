import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { useSyncExternalStore } from "react";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  EpicSessionPresentationContext,
} from "@/lib/registries/epic-session-registry";
import type { WaitRig } from "@/lib/registries/test-support/epic-session-wait-rig";

/** What the surface needs of a rig: the controller and the tab it renders. */
export type SurfaceRig = Pick<WaitRig, "controller" | "epicId" | "tabId">;

export function SessionSurface({ rig }: { readonly rig: SurfaceRig }) {
  const snapshot = useSyncExternalStore(
    (listener) => rig.controller.subscribe(listener),
    () => rig.controller.readTabSnapshot(rig.epicId, rig.tabId),
  );
  return (
    <EpicSessionContext.Provider value={snapshot.handle}>
      <EpicSessionHostClientContext.Provider value={snapshot.sessionHostClient}>
        <EpicSessionPresentationContext.Provider
          value={{
            ...snapshot.presentation,
            retry: () => rig.controller.retry(rig.epicId),
            openOnOriginalHost: () =>
              rig.controller.openOnOriginalHost(rig.epicId),
          }}
        >
          <EpicSurfaceActiveContext value={false}>
            <EpicShell epicId={rig.epicId} tabId={rig.tabId} />
          </EpicSurfaceActiveContext>
        </EpicSessionPresentationContext.Provider>
      </EpicSessionHostClientContext.Provider>
    </EpicSessionContext.Provider>
  );
}
