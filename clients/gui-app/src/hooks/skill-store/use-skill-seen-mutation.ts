import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { skillStoreMutationKeys } from "@/lib/query-keys";
import { writeSkillsSeen } from "@/lib/skill-store/skill-store-call";
import {
  skillActivitySeenQueryOptions,
  useSkillStoreViewer,
} from "./use-skill-store-reads";

/** Where the seen moment moves: an environment, up to an activity answer's `readAt`. */
export interface SkillSeenMove {
  readonly environmentId: string;
  readonly upTo: number;
}

/**
 * The control that moves the seen moment: the bell's line, a waiting row's
 * tick or the row itself, its header's Mark all read or Clear, or the
 * Activity tab.
 * Each shows only its own moves as on their way.
 */
export type SkillSeenFrom =
  | "bell-line"
  | "bell-waiting"
  | "bell-mark-all"
  | "bell-clear"
  | "activity";

/**
 * Moves the person's seen moment, then reads again what is new after it, so
 * the bell's line and the Activity tab's dot go wherever this window shows
 * them, and on the person's other devices at their next read. A failed move
 * says so, and what was new stays new until the person looks again.
 */
export function useSkillSeenMutation(
  from: SkillSeenFrom,
): UseMutationResult<void, Error, SkillSeenMove> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: skillStoreMutationKeys.seen(userId, from),
    mutationFn: async ({ environmentId, upTo }: SkillSeenMove) => {
      if (auth === null || userId === null) throw new Error();
      await writeSkillsSeen({ auth, environmentId, userId }, upTo);
    },
    onSuccess: async (_written, { environmentId }) => {
      const seen = skillActivitySeenQueryOptions(auth, userId, environmentId);
      // A read sent before the move would answer with what it cleared. The
      // read runs whoever is watching: the bell only holds the entry.
      await queryClient.cancelQueries({ queryKey: seen.queryKey, exact: true });
      await queryClient.prefetchQuery({ ...seen, staleTime: 0, retry: false });
    },
    onError: (error) => {
      // The account changed before an answer: nothing here is this move's
      // failure.
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, "Couldn't mark these changes as read.");
    },
  });
}
