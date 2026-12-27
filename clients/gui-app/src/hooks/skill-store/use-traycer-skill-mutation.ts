import {
  useMutation,
  useQueryClient,
  type UseMutateFunction,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { skillStoreMutationKeys, skillStoreQueryKeys } from "@/lib/query-keys";
import { failedLine, turnTraycerSkill } from "@/lib/skill-store/skill-write";
import { useSkillStoreViewer } from "./use-skill-store-reads";
import {
  useSkillWriteOnItsWay,
  writeOnItsWayOn,
} from "./use-skill-store-writes";

/** What a write on one of Traycer's skills is keyed by: it has a name in each environment and no id. */
export function traycerSkillWriteId(
  environmentId: string,
  name: string,
): string {
  return `traycer:${environmentId}:${name}`;
}

/**
 * Turns one of Traycer's skills on (`true`) or off for the environment, which
 * anyone in the environment may do. It stays pending until the list is read
 * again, so its switch never shows the state from before the press.
 */
export function useTraycerSkillChange(
  environmentId: string,
  name: string,
): UseMutationResult<void, Error, boolean> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const writeId = traycerSkillWriteId(environmentId, name);
  const written = useMutation({
    mutationKey: skillStoreMutationKeys.write(writeId, "change"),
    mutationFn: async (enabled: boolean) => {
      if (auth === null || userId === null) throw new Error("Sign in again.");
      await turnTraycerSkill(
        { auth, environmentId, userId },
        name,
        enabled,
        null,
      );
    },
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(userId, environmentId),
      }),
    onError: (error, enabled) => {
      // The account changed before an answer: nothing here is this person's
      // failure, and the change is not sent again.
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(
        error,
        failedLine(error, `Couldn't turn ${name} ${enabled ? "on" : "off"}.`),
      );
    },
  });
  // As on every skill: a second press can come before the switch is drawn off.
  const mutate: UseMutateFunction<void, Error, boolean> = (
    enabled,
    options,
  ) => {
    if (!writeOnItsWayOn(queryClient, writeId))
      written.mutate(enabled, options);
  };
  return { ...written, mutate };
}

/** Whether a change of one of Traycer's skills is on its way, from whichever control sent it. */
export function useTraycerSkillChanging(
  environmentId: string,
  name: string,
): boolean {
  return useSkillWriteOnItsWay(traycerSkillWriteId(environmentId, name));
}
