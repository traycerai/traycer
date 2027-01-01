import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  isPoolHostDirectoryEntry,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mayAskComputer } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { useOptionalHostClient } from "@/lib/host/runtime";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import {
  ARTIFACT_TITLES_METHOD,
  createArtifactTitleRequest,
} from "@/lib/notifications/artifact-title-request";
import { artifactTitles } from "@/lib/notifications/artifact-titles";
import { watchTasksMaybeLost } from "@/lib/notifications/tasks-maybe-lost";

/**
 * Connects this window's artifact titles to who reads them and to the peer
 * that answers. The method is optional, and a computer is asked only once it
 * is known to be the person's own: until such a peer is ready nobody is asked,
 * and comment notifications show no title. A hidden window asks nobody.
 */
export function ArtifactTitlesBridge(): null {
  const appClient = useOptionalHostClient();
  const client = useMemo(
    () => (appClient === null ? null : resolvePoolTierHostClient(appClient)),
    [appClient],
  );
  const userId = useCloudChatViewerId();
  const verified = useCloudChatHasCloudAuthorization();
  const viewerUserId = verified && userId.length > 0 ? userId : null;
  const { hostId, canExecute } = useReactiveHostReadiness(client);
  // Whose a computer is can be learned after all else about it. Following both
  // rows reads the answers below again when it is.
  const target = useHostDirectoryEntry(hostId);
  useHostDirectoryEntry(useServingPeerHostId());
  const offered =
    useHostMethodSupport(hostId, ARTIFACT_TITLES_METHOD) === true &&
    isAskable(target);
  const windowVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    isDocumentVisible,
  );
  const askable = offered && canExecute && windowVisible;

  // Before the next paint: a title must not outlive its viewer's session.
  useLayoutEffect(() => {
    artifactTitles.connect(
      viewerUserId,
      askable && client !== null && viewerUserId !== null
        ? createArtifactTitleRequest(client, viewerUserId)
        : null,
    );
  }, [askable, client, viewerUserId]);
  useLayoutEffect(() => () => artifactTitles.connect(null, null), []);

  useEffect(
    () =>
      viewerUserId === null
        ? undefined
        : watchTasksMaybeLost(viewerUserId, (epicId) =>
            artifactTitles.taskMayBeLost(epicId),
          ),
    [viewerUserId],
  );

  return null;
}

/** The pool has no row of its own in the directory. */
function isAskable(target: HostDirectoryEntry | null): boolean {
  return (
    target === null ||
    isPoolHostDirectoryEntry(target) ||
    mayAskComputer(ARTIFACT_TITLES_METHOD, target)
  );
}
