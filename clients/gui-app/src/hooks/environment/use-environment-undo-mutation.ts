import { useQueryClient } from "@tanstack/react-query";
import {
  undoNotice,
  type UndoOutcome,
} from "@traycer-clients/shared/environment/environment-review";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import {
  invalidateEnvironmentReads,
  onPressedSignIn,
  useCloudSavePress,
  useAwaitedEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { endEnvironmentKeptSaves } from "@/lib/environment/kept-saves";
import { environmentCloudHostError } from "@/lib/environment/environment-cloud-calls";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { toastFromHostError } from "@/lib/host-error-toast";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { environmentMutationKeys } from "@/lib/query-keys";

const METHOD = "environment.undo";

const UNDO_READS = [
  "environment.notices",
  "environment.status",
  "config.env.list",
  "providers.list",
] as const;

export function useEnvironmentUndoMutation() {
  const queryClient = useQueryClient();
  const press = useCloudSavePress();
  const handOver = useAwaitedEnvironmentHandOver();
  const viewerId = useCloudChatViewerId();
  const { environmentId } = usePersonalEnvironment(true);
  return usePressCapturedMutation<
    UndoOutcome,
    HostRpcError,
    { readonly noticeId: string },
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.undo(),
    mutationFn: ({ noticeId }, pressed) =>
      onPressedSignIn(pressed, METHOD, null, (cloud) =>
        withHostQueryErrorBoundary(METHOD, async () => {
          cloudVerdictPreflight(METHOD)();
          if (cloud === null || environmentId === null)
            throw hostClientUnavailableError(METHOD);
          try {
            const undone = await undoNotice(cloud, environmentId, noticeId);
            if (undone.outcome === "saved") {
              endEnvironmentKeptSaves(environmentId, viewerId);
              await handOver(environmentId);
            }
            return undone;
          } catch (error) {
            throw environmentCloudHostError(METHOD, error);
          }
        }),
      ),
    onSettled: () => {
      void invalidateEnvironmentReads(queryClient, UNDO_READS);
    },
    onError: (error) => {
      toastFromHostError(error, "Couldn't undo.");
    },
  });
}
