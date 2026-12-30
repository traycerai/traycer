import { useCallback } from "react";
import { toast } from "sonner";
import {
  epicPinDispatchAdmitted,
  type SetEpicPinnedVariables,
  useEpicSetPinned,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import { pressSignIn } from "@/lib/auth/press-sign-in";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useHostBinding, useHostClient } from "@/lib/host";

/** Each confirmation belongs to its own press, even after the row leaves the list. */
export function useTaskPinWithUndo() {
  const auth = useHostBinding()?.auth ?? null;
  const hostClient = useHostClient();
  const { mutate, mutateAsync } = useEpicSetPinned();
  return useCallback(
    (variables: SetEpicPinnedVariables, title: string) => {
      if (!epicPinDispatchAdmitted(variables, hostClient.getActiveHostId()))
        return;
      const viewer = signedInUserId(useAuthStore.getState());
      const signIn = auth === null ? null : pressSignIn(auth);
      const stillCurrent = () =>
        viewer === signedInUserId(useAuthStore.getState()) &&
        (signIn === null || signIn.isCurrent());
      void mutateAsync(variables).then(
        () => {
          if (!stillCurrent()) return;
          const message = variables.pinned
            ? `Pinned “${title}”`
            : `Unpinned “${title}”`;
          toast.success(message, {
            action: {
              label: "Undo",
              onClick: () => {
                if (!stillCurrent()) return;
                // Keep the original host, but check permission and negotiation again.
                const undo = { ...variables, pinned: !variables.pinned };
                if (epicPinDispatchAdmitted(undo, hostClient.getActiveHostId()))
                  mutate(undo);
              },
            },
          });
        },
        // The mutation already rolls back and reports the failure.
        () => undefined,
      );
    },
    [auth, hostClient, mutate, mutateAsync],
  );
}
