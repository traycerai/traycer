import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { skillStoreMutationKeys, skillStoreQueryKeys } from "@/lib/query-keys";
import { writeTraycerSkillSetting } from "@/lib/skill-store/skill-store-call";
import { useSkillStoreViewer } from "./use-skill-store-reads";
import {
  removeFailure,
  restoreFailure,
  useSkillWriteOnItsWay,
} from "./use-skill-store-writes";

/** What a write on one of Traycer's skills is keyed by: it has a name in each environment and no id. */
export function traycerSkillWriteId(
  environmentId: string,
  name: string,
): string {
  return `traycer:${environmentId}:${name}`;
}

/**
 * Removes one of Traycer's skills from the environment (`false`) or brings it
 * back (`true`), which anyone in the environment may do. It stays pending until
 * the list is read again, so the page tells the person's own removal from
 * someone else's.
 */
export function useTraycerSkillChange(
  environmentId: string,
  name: string,
): UseMutationResult<void, Error, boolean> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: skillStoreMutationKeys.write(
      traycerSkillWriteId(environmentId, name),
      "change",
    ),
    mutationFn: async (enabled: boolean) => {
      if (auth === null || userId === null) throw new Error("Sign in again.");
      await writeTraycerSkillSetting(
        { auth, environmentId, userId },
        name,
        enabled,
      );
    },
    onSuccess: (_written, enabled) => {
      toast.success(enabled ? "Restored" : "Removed");
      return queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(userId, environmentId),
      });
    },
    onError: (error, enabled) => {
      // The account changed before an answer: nothing here is this person's
      // failure, and the change is not sent again.
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(
        error,
        enabled ? restoreFailure(name) : removeFailure(name),
      );
    },
  });
}

/** Whether a change of one of Traycer's skills is on its way, from whichever control sent it. */
export function useTraycerSkillChanging(
  environmentId: string,
  name: string,
): boolean {
  return useSkillWriteOnItsWay(traycerSkillWriteId(environmentId, name));
}
