import { useSyncExternalStore } from "react";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  EpicSessionPresentationContext,
} from "@/lib/registries/epic-session-registry";
import type { WaitRig } from "@/lib/registries/test-support/epic-session-wait-rig";
const noop = (): void => undefined;

export function SessionSurface({
  rig,
}: {
  readonly rig: Pick<WaitRig, "epicId" | "tabId" | "controller">;
}) {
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
            openOnOriginalHost: noop,
          }}
        >
          <EpicShell epicId={rig.epicId} tabId={rig.tabId} active={false} />
        </EpicSessionPresentationContext.Provider>
      </EpicSessionHostClientContext.Provider>
    </EpicSessionContext.Provider>
  );
}
