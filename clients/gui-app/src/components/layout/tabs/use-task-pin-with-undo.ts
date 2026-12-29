import { useCallback } from "react";
import { toast } from "sonner";
import {
  epicPinDispatchAdmitted,
  type SetEpicPinnedVariables,
  useEpicSetPinned,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import { useHostClient } from "@/lib/host";

/** Each confirmation belongs to its own press, even after the row leaves the list. */
export function useTaskPinWithUndo() {
  const hostClient = useHostClient();
  const { mutate, mutateAsync } = useEpicSetPinned();
  return useCallback(
    (variables: SetEpicPinnedVariables, title: string) => {
      if (!epicPinDispatchAdmitted(variables, hostClient.getActiveHostId()))
        return;
      void mutateAsync(variables).then(
        () => {
          const message = variables.pinned
            ? `Pinned “${title}”`
            : `Unpinned “${title}”`;
          toast.success(message, {
            action: {
              label: "Undo",
              onClick: () => {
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
    [hostClient, mutate, mutateAsync],
  );
}
