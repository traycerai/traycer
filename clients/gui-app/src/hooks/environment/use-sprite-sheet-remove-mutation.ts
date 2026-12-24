import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { SPRITE_SHEETS_LIST_METHOD } from "@/hooks/environment/use-sprite-sheet-queries";
import { useHostMutation } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

export const SPRITE_SHEETS_REMOVE_METHOD =
  "environment.configuration.spriteSheets.remove";

const REMOVE_FAILED = "Couldn't remove the avatar sheet.";

/**
 * `environment.configuration.spriteSheets.remove` on `client`'s computer.
 * Every list of sheets is read again afterwards, which is also what a
 * `not_found` answer needs: the sheet was gone before the press. A removal
 * the computer did not make says so.
 */
export function useSpriteSheetRemove(
  client: HostClient<HostRpcRegistry> | null,
) {
  const queryClient = useQueryClient();
  return useHostMutation<HostRpcRegistry, typeof SPRITE_SHEETS_REMOVE_METHOD>({
    client,
    method: SPRITE_SHEETS_REMOVE_METHOD,
    mapVariables: (variables) => variables,
    options: {
      onSuccess: (data) => {
        if (data.outcome === "not_served" || data.outcome === "not_saved") {
          toast.error(REMOVE_FAILED);
        }
        void queryClient.invalidateQueries({
          predicate: (query) =>
            hostQueryKeys.matchesMethodOnAnyHost(
              query.queryKey,
              SPRITE_SHEETS_LIST_METHOD,
            ),
        });
      },
      onError: (error) => {
        toastFromHostError(error, REMOVE_FAILED);
      },
    },
  });
}
