import type { QueryClient } from "@tanstack/react-query";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import { ringHoldsFor } from "@/hooks/host/use-cloud-recovery-ring";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";

/** Share the host's doorbell only while a visible caller has a verified session. */
export function holdConnectedDoorbell(
  client: QueryClient,
  hostId: string,
  onRing: () => void,
): () => void {
  let release: (() => void) | null = null;
  const sync = () => {
    if (isDocumentVisible() && hasReadyRemoteSession(hostId)) {
      release ??= ringHoldsFor(client).hold(hostId, onRing);
    } else {
      release?.();
      release = null;
    }
  };
  const offSession = subscribeRemoteSessionReadiness(sync);
  const offVisibility = subscribeDocumentVisibility(sync);
  sync();
  return () => {
    offSession();
    offVisibility();
    release?.();
    release = null;
  };
}
