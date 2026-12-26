import { useQueryClient } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { artifactShareQueryKey } from "@/hooks/epic/use-epic-artifact-share-query";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import {
  captureEpicCollaboratorsCacheOwner,
  type EpicCollaboratorsCacheOwner,
} from "@/hooks/epics/epic-collaborators-query-key";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { toastFromHostError } from "@/lib/host-error-toast";
import { cloudReadRefusedWithoutVerdict } from "@/lib/host/cloud-verdict-preflight";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { toastIndeterminateHostWrite } from "@/lib/owner-host-write-error-toast";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

function shareFailureMessage(error: HostRpcError): string {
  switch (error.code) {
    case "ARTIFACT_SHARE_LINK_UNAVAILABLE":
      return "Public links aren't available right now. You can still invite people by email.";
    case "ARTIFACT_SHARE_INVITE_INVALID":
      return "One of these email addresses isn't valid. Nobody was invited.";
    case "ARTIFACT_SHARE_INVITE_LIMIT":
      return "An artifact can have up to 50 invitations. Nobody was invited.";
    case "TASK_CHANGED":
      return "This task changed, so its sharing wasn't updated.";
    default:
      return "Couldn't update sharing.";
  }
}

/**
 * Changes one artifact's sharing on the host that serves the task. Its answer
 * replaces what the panel shows. Any other end (a refusal, or a change that
 * may have gone through) reads the sharing again.
 */
export function useEpicUpdateArtifactShare() {
  const client = useEpicSessionHostClient();
  const queryClient = useQueryClient();
  const shareEntry = (
    owner: EpicCollaboratorsCacheOwner | undefined,
    target: { readonly epicId: string; readonly artifactId: string },
  ) =>
    owner === undefined || owner.hostId === null
      ? null
      : {
          queryKey: artifactShareQueryKey({
            hostId: owner.hostId,
            viewerUserId: owner.viewerUserId,
            epicId: target.epicId,
            artifactId: target.artifactId,
          }),
          exact: true,
        };
  return useHostMutation({
    client,
    method: "epic.updateArtifactShare",
    mapVariables: (variables) => variables,
    // The panel can outlast the sign-in it was opened on.
    prepareRequest: (request) =>
      authorizesCloudCapability(useAuthStore.getState().status)
        ? Promise.resolve(request)
        : Promise.reject(
            cloudReadRefusedWithoutVerdict("epic.updateArtifactShare"),
          ),
    options: {
      onMutate: () => captureEpicCollaboratorsCacheOwner(client),
      onSuccess: async (data, variables, owner) => {
        const entry = shareEntry(owner, variables);
        if (entry === null) return;
        // A read sent before the change would put the old sharing back.
        await queryClient.cancelQueries(entry, { revert: true });
        if (data.audience === "personal")
          queryClient.setQueryData(entry.queryKey, data);
        else await queryClient.invalidateQueries(entry);
      },
      onError: (error, variables, owner) => {
        if (hostWriteFailureOutcome(error, owner?.hostId ?? null) === "unknown")
          toastIndeterminateHostWrite();
        else toastFromHostError(error, shareFailureMessage(error));
        const entry = shareEntry(owner, variables);
        if (entry !== null) void queryClient.invalidateQueries(entry);
      },
    },
  });
}
