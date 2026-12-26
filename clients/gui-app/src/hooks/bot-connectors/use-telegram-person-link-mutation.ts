import type { UseMutationResult } from "@tanstack/react-query";
import { startTelegramPersonLink } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { environmentMutationKeys } from "@/lib/query-keys";

/**
 * The link into a bot's Telegram chat for the person who pressed: Start there
 * tells the bot who they are. Takes the install's key.
 */
export function useTelegramPersonLinkMutation(): UseMutationResult<
  string,
  Error,
  string
> {
  const source = useEnvironmentCloud();
  return usePressCapturedMutation<string, Error, string, EnvironmentCloud>(
    () => {
      if (source === null)
        throw new EnvironmentCloudError(
          "no_response",
          NEEDS_CONNECTION_MESSAGE.settings,
        );
      return source();
    },
    {
      mutationKey: environmentMutationKeys.telegramPersonLink(),
      mutationFn: (installKey, cloud) =>
        startTelegramPersonLink(cloud, installKey),
    },
  );
}
