import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { spriteSheetGridOf } from "@traycer/protocol/host/environment/sprite-sheets";
import { SPRITE_SHEETS_LIST_METHOD } from "@/hooks/environment/use-sprite-sheet-queries";
import { useHostMutation } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { SPRITE_SHEET_MAX_SIZE } from "@/lib/task-bots/sprite-sheet-draft";

export const SPRITE_SHEETS_ADD_METHOD =
  "environment.configuration.spriteSheets.add";

export const SPRITE_SHEET_ADD_FAILED = "Couldn't add the avatar sheet.";

/**
 * `environment.configuration.spriteSheets.add` on `client`'s computer: saves
 * an image as one of the environment's sheets, or over the one of its name.
 * Each answer is told, and every list of sheets is read again afterwards: an
 * `exists` answer means the list this was pressed from was behind.
 */
export function useSpriteSheetAdd(client: HostClient<HostRpcRegistry> | null) {
  const queryClient = useQueryClient();
  return useHostMutation<HostRpcRegistry, typeof SPRITE_SHEETS_ADD_METHOD>({
    client,
    method: SPRITE_SHEETS_ADD_METHOD,
    mapVariables: (variables) => variables,
    options: {
      onSuccess: (data, variables) => {
        const title =
          spriteSheetGridOf(variables.fileName)?.title ?? variables.fileName;
        switch (data.outcome) {
          case "saved":
            toast.success(
              variables.replace
                ? `Replaced the avatar sheet "${title}".`
                : `Added the avatar sheet "${title}".`,
            );
            break;
          case "exists":
            toast.error(`There is already an avatar sheet named "${title}".`);
            break;
          case "invalid":
            toast.error(
              `"${title}" isn't an image, or is larger than ${SPRITE_SHEET_MAX_SIZE}.`,
            );
            break;
          case "not_served":
          case "not_saved":
            toast.error(SPRITE_SHEET_ADD_FAILED);
            break;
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
        toastFromHostError(error, SPRITE_SHEET_ADD_FAILED);
      },
    },
  });
}
