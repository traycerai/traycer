import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { skillStoreMutationKeys, skillStoreQueryKeys } from "@/lib/query-keys";
import type { NewSkillsMode } from "@/lib/skill-store/skill-store-answers";
import { writeNewSkillsSetting } from "@/lib/skill-store/skill-store-call";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import {
  useSkillStoreViewer,
  type SkillListAnswer,
} from "./use-skill-store-reads";

/**
 * Sets the mode new skills in the environment start on. The store refuses
 * anyone but the environment's reviewer. The
 * change stays pending until the list is read again, so the menu ticks what
 * the store holds rather than what was pressed.
 */
export function useNewSkillsSettingChange(
  environmentId: string,
): UseMutationResult<NewSkillsMode, Error, NewSkillsMode> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: skillStoreMutationKeys.newSkills(userId, environmentId),
    mutationFn: async (mode: NewSkillsMode) => {
      if (auth === null || userId === null) throw new Error("Sign in again.");
      return writeNewSkillsSetting(
        { auth, environmentId, userId },
        { mode, createdIn: undefined },
      );
    },
    onSuccess: (mode) => {
      toast.success(`New skills start ${skillModeLabel(mode)}`);
      const listKey = skillStoreQueryKeys.list(userId, environmentId);
      // The store's answer is what it now holds, so the tick follows it even
      // when the list's next read fails.
      queryClient.setQueryData<SkillListAnswer>(listKey, (list) =>
        list === undefined || list === null
          ? list
          : { ...list, newSkillsMode: mode },
      );
      return queryClient.invalidateQueries({ queryKey: listKey });
    },
    onError: (error) => {
      // The account changed before an answer: nothing here is this person's
      // failure, and the change is not sent again.
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, "Couldn't change how new skills start.");
    },
  });
}

/**
 * Whether a New skills setting change for this environment is in flight.
 * Counted by key so an in-flight write stays locked across pick switches.
 */
export function useNewSkillsSettingChanging(environmentId: string): boolean {
  const { userId } = useSkillStoreViewer();
  return (
    useIsMutatingOf({
      mutationKey: skillStoreMutationKeys.newSkills(userId, environmentId),
    }) > 0
  );
}
