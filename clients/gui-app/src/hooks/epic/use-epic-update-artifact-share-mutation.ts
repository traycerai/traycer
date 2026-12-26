import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { UpdateArtifactShareRequest } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { artifactShareQueryKey } from "@/hooks/epic/use-epic-artifact-share-query";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { captureEpicCollaboratorsCacheOwner } from "@/hooks/epics/epic-collaborators-query-key";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { ARTIFACT_SHARE_REFUSALS } from "@/lib/artifacts/artifact-share-copy";
import { toastFromHostError } from "@/lib/host-error-toast";
import { cloudReadRefusedWithoutVerdict } from "@/lib/host/cloud-verdict-preflight";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { epicMutationKeys } from "@/lib/query-keys";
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

/** What to change of an artifact's sharing; whatever is left out stays. */
export type ArtifactShareChange = Partial<
  Omit<UpdateArtifactShareRequest, "epicId" | "artifactId">
>;

export interface ArtifactShareTarget {
  readonly epicId: string;
  readonly artifactId: string;
}

/**
 * Changes one artifact's sharing on the host that serves the task.
 *
 * What a change answers is as old as the change: by the time it arrives,
 * another window or computer can have changed the sharing again. So the answer
 * is never shown as the artifact's sharing. However a change ends, the sharing
 * is read again, and the change is pending until that read is done. The
 * artifact's changes run one after another, whichever dialog sent them.
 */
export function useEpicUpdateArtifactShare(target: ArtifactShareTarget) {
  const { epicId, artifactId } = target;
  const client = useEpicSessionHostClient();
  const queryClient = useQueryClient();
  const mutationKey = epicMutationKeys.changeArtifactSharing(
    epicId,
    artifactId,
  );
  return useHostMutation({
    client,
    method: "epic.updateArtifactShare",
    mapVariables: (
      change: ArtifactShareChange,
    ): UpdateArtifactShareRequest => ({
      publicLink: null,
      commentingEnabled: null,
      addInvites: [],
      removeInvites: [],
      ...change,
      epicId,
      artifactId,
    }),
    // The panel can outlast the sign-in it was opened on.
    prepareRequest: (request) =>
      authorizesCloudCapability(useAuthStore.getState().status)
        ? Promise.resolve(request)
        : Promise.reject(
            cloudReadRefusedWithoutVerdict("epic.updateArtifactShare"),
          ),
    options: {
      mutationKey,
      scope: { id: mutationKey.join(":") },
      onMutate: () => captureEpicCollaboratorsCacheOwner(client),
      onSuccess: (data) => {
        if (data.audience === "none")
          toast.error("Sharing wasn't changed.", {
            description: ARTIFACT_SHARE_REFUSALS[data.reason],
          });
      },
      onError: (error, _change, owner) => {
        if (hostWriteFailureOutcome(error, owner?.hostId ?? null) === "unknown")
          toastIndeterminateHostWrite();
        else toastFromHostError(error, shareFailureMessage(error));
      },
      onSettled: async (_data, _error, _change, owner) => {
        if (owner === undefined || owner.hostId === null) return;
        // Also ends a read sent before the change, whose answer is too old.
        await queryClient.invalidateQueries({
          queryKey: artifactShareQueryKey({
            hostId: owner.hostId,
            viewerUserId: owner.viewerUserId,
            epicId,
            artifactId,
          }),
          exact: true,
        });
      },
    },
  });
}

/** Whether any change to an artifact's sharing is pending, whoever sent it. */
export function useArtifactShareChanging(target: ArtifactShareTarget): boolean {
  return (
    useIsMutatingOf({
      mutationKey: epicMutationKeys.changeArtifactSharing(
        target.epicId,
        target.artifactId,
      ),
      exact: true,
    }) > 0
  );
}
