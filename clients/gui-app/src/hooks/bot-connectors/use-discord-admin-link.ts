import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { readDiscordAdminMessage } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { DiscordAdminLinkCreate } from "@traycer/protocol/environment/connector-discord-pages";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { environmentQueryKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/** Far shorter than the link lives, and asking again answers the same one. */
const MESSAGE_STALE_MS = 60 * 60 * 1_000;

/**
 * The message to a server's admin, for a bot that waits for them. Read as its
 * row shows, not at the press: a browser refuses the clipboard to a press that
 * had to wait for an answer first.
 */
export function useDiscordAdminMessageQuery(
  waiting: DiscordAdminLinkCreate,
): UseQueryResult<string> {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return useQuery(
    // `source` is the sign-in of the viewer the key already names; adding it
    // would refetch on its identity alone.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<string>({
      queryKey: environmentQueryKeys.discordAdminMessage(viewerId, waiting),
      meta: signInReadMeta(viewerId, null),
      queryFn: () => {
        if (source === null)
          throw new EnvironmentCloudError(
            "no_response",
            NEEDS_CONNECTION_MESSAGE.settings,
          );
        return readDiscordAdminMessage(source(), waiting);
      },
      enabled: source !== null && viewerId.length > 0 && authorized,
      staleTime: MESSAGE_STALE_MS,
    }),
  );
}
