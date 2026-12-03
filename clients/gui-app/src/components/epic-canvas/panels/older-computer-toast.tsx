import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useOpenHostUpdate } from "@/components/epic-canvas/renderers/use-chat-tile-host-update";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  HOST_UPDATE_SKEW_COPY,
  hostAppVersionFromDirectoryEntry,
} from "@/lib/host/version-skew-copy";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";

const subscribeToSessions = (listener: () => void) =>
  getEpicSessionController().subscribe(listener);

/**
 * Says that the task stays on the pool because the person's computer is too
 * old for one of its documents, with the way to that computer's update.
 */
export function OlderComputerToast(props: { readonly epicId: string }) {
  const { epicId } = props;
  const hostId = useSyncExternalStore(subscribeToSessions, () =>
    getEpicSessionController().readOlderComputer(epicId),
  );
  return hostId === null ? null : <ToastForComputer hostId={hostId} />;
}

function ToastForComputer(props: { readonly hostId: string }) {
  const { hostId } = props;
  const version = hostAppVersionFromDirectoryEntry(
    useHostDirectoryEntry(hostId),
  );
  const openHostUpdate = useOpenHostUpdate(hostId);
  useEffect(() => {
    if (!getEpicSessionController().claimOlderComputerNotice(hostId, version))
      return;
    toast(HOST_UPDATE_SKEW_COPY.title, {
      id: `older-computer:${hostId}`,
      action: { label: HOST_UPDATE_SKEW_COPY.action, onClick: openHostUpdate },
    });
  }, [hostId, version, openHostUpdate]);
  return null;
}
