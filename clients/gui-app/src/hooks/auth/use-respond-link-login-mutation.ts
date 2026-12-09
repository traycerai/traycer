import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useServiceWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import type { UseMutationResult } from "@tanstack/react-query";
import { useAuthService } from "@/lib/host";
import { authMutationKeys } from "@/lib/query-keys";

export interface RespondLinkLoginInput {
  readonly approve: boolean;
}

export type RespondLinkLoginOutcome =
  | "ok"
  | "already-decided"
  | "gone"
  | "failed";

/**
 * The Link mobile app panel's approve/reject decision on a claimed code.
 * Outcomes are returned rather than thrown — the panel reconciles
 * `already-decided`/`gone` against its own state machine inline.
 */
export function useRespondLinkLoginMutation(
  readCode: () => string,
  clearCodeInput: () => void,
): UseMutationResult<RespondLinkLoginOutcome, Error, RespondLinkLoginInput> {
  const auth = useAuthService();
  const press = useServiceWritePress();
  return usePressCapturedMutation(press, {
    mutationKey: authMutationKeys.respondLinkLogin(),
    onSettled: clearCodeInput,
    mutationFn: (input: RespondLinkLoginInput, write: WritePress) =>
      onWritePress(
        write,
        "linkLogin.respond",
        null,
        async (): Promise<RespondLinkLoginOutcome> => {
          const result = await auth.respondLinkLogin(readCode(), input.approve);
          if (result.kind === "ok") {
            return "ok";
          }
          if (result.kind === "already-decided") {
            return "already-decided";
          }
          if (result.kind === "gone") {
            return "gone";
          }
          return "failed";
        },
      ),
  });
}
