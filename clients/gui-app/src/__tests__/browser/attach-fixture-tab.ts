import type { ArtifactIndexLaneSource } from "@/lib/registries/artifact-index-seam";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import {
  markEpicCreatedThisSession,
  unmarkEpicCreatedThisSession,
} from "@/lib/epics/session-created-epics";
import {
  getEpicSessionController,
  installEpicSessionControllerEnvironment,
} from "@/lib/registries/epic-session-controller";

/**
 * These pages mount the session contexts directly. Let the controller adopt
 * the same registered session for the tab, so a drag can check its source
 * even after the row that started it has scrolled away.
 */
export function attachFixtureTab(
  epicId: string,
  tabId: string,
  hostId: string,
  client: HostClient<HostRpcRegistry>,
): void {
  attachFixtureSession({
    epicId,
    tabId,
    hostId,
    client,
    artifactIndexLane: null,
  });
}

export function attachFixtureSession({
  epicId,
  tabId,
  hostId,
  client,
  artifactIndexLane,
}: {
  epicId: string;
  tabId: string;
  hostId: string;
  client: HostClient<HostRpcRegistry>;
  artifactIndexLane: ArtifactIndexLaneSource | null;
}): void {
  installEpicSessionControllerEnvironment({
    openTransport: () => {
      throw new Error("The fixture session is already open");
    },
    resolveHostClient: (id) => (id === hostId ? client : null),
    hostListed: (id) => id === hostId,
    revalidateAuth: () => undefined,
    queryClient: null,
    attemptSharedSession: null,
    artifactIndexLane,
  });
  const controller = getEpicSessionController();
  // A standalone page has no host picker. Supply the task's original host
  // just while the controller creates the tab entry.
  markEpicCreatedThisSession(epicId, hostId);
  try {
    controller.syncOpenTabs(new Map([[epicId, [tabId]]]));
  } finally {
    unmarkEpicCreatedThisSession(epicId);
  }
  controller.attachSurface(epicId, tabId);
}
