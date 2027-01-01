import { useEffect, useMemo } from "react";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { resolvePoolTierHostClient } from "@/lib/host/binding-host-client";
import { useOptionalHostClient } from "@/lib/host/runtime";
import {
  ARTIFACT_TITLES_METHOD,
  createArtifactTitleReader,
} from "@/lib/notifications/artifact-title-reader";
import { useArtifactTitleReaderStore } from "@/stores/notifications/artifact-title-reader-store";

/**
 * Publishes how artifact titles are read, for the notification list and the
 * toasts. The method is optional: until a peer that has it is ready, nobody is
 * asked and comment notifications show no title.
 */
export function ArtifactTitleReaderBridge(): null {
  const appClient = useOptionalHostClient();
  const client = useMemo(
    () => (appClient === null ? null : resolvePoolTierHostClient(appClient)),
    [appClient],
  );
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const { hostId, canExecute } = useReactiveHostReadiness(client);
  const supported =
    useHostMethodSupport(hostId, ARTIFACT_TITLES_METHOD) === true;
  const readable =
    supported && canExecute && cloudAuthorized && viewerUserId.length > 0;

  useEffect(() => {
    useArtifactTitleReaderStore.setState({
      viewerUserId,
      read:
        readable && client !== null
          ? createArtifactTitleReader(client, viewerUserId)
          : null,
    });
    return () => {
      useArtifactTitleReaderStore.setState({ viewerUserId: "", read: null });
    };
  }, [client, readable, viewerUserId]);

  return null;
}
