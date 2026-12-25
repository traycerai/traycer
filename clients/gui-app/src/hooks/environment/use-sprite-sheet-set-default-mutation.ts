import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { SPRITE_SHEETS_LIST_METHOD } from "@/hooks/environment/use-sprite-sheet-queries";
import { useHostMutation } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

export const SPRITE_SHEETS_SET_DEFAULT_METHOD =
  "environment.configuration.spriteSheets.setDefault";

const SET_DEFAULT_FAILED = "Couldn't change the avatar sheet for new bots.";

/**
 * `environment.configuration.spriteSheets.setDefault` on `client`'s
 * computer: the sheet a task's new bots take their avatars from, or none for
 * a `null` file name. Every list of sheets is read again afterwards, as the
 * choice rides in it; a write the computer did not save says so.
 */
export function useSpriteSheetSetDefault(
  client: HostClient<HostRpcRegistry> | null,
) {
  const queryClient = useQueryClient();
  return useHostMutation<
    HostRpcRegistry,
    typeof SPRITE_SHEETS_SET_DEFAULT_METHOD
  >({
    client,
    method: SPRITE_SHEETS_SET_DEFAULT_METHOD,
    mapVariables: (variables) => variables,
    options: {
      onSuccess: (data) => {
        if (data.outcome !== "saved") toast.error(SET_DEFAULT_FAILED);
        void queryClient.invalidateQueries({
          predicate: (query) =>
            hostQueryKeys.matchesMethodOnAnyHost(
              query.queryKey,
              SPRITE_SHEETS_LIST_METHOD,
            ),
        });
      },
      onError: (error) => {
        toastFromHostError(error, SET_DEFAULT_FAILED);
      },
    },
  });
}
