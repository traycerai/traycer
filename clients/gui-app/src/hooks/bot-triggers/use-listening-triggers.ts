import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import {
  useBotSetPlacesQuery,
  type PlacesProvider,
} from "@/hooks/bot-connectors/use-bot-places";
import { isBotKey } from "@/hooks/bot-triggers/bot-trigger-model";
import { UNKEYED_BOT } from "@/hooks/bot-triggers/use-bot-connector-bindings";

export interface ListeningTriggersRead {
  readonly rows: readonly ConnectorPlaceRow[];
  /** The bot is known to hear no such place, not merely unread. */
  readonly none: boolean;
  readonly failed: boolean;
  readonly fetching: boolean;
  readonly retry: () => void;
}

/**
 * The places and threads of `provider` where a post reaches the bot without
 * its name in it.
 */
export function useListeningTriggers(
  bot: ConnectorBotKey | null,
  provider: PlacesProvider,
): ListeningTriggersRead {
  const saved = bot !== null && isBotKey(bot);
  const { data, isError, isFetching, refetch } = useBotSetPlacesQuery(
    bot ?? UNKEYED_BOT,
    provider,
    null,
    saved,
  );
  const rows = data
    ? [...data.places, ...data.threads].filter(
        (row) => row.level === "everything" || row.level === "replies",
      )
    : [];
  return {
    rows,
    none: rows.length === 0 && (!saved || data !== undefined),
    failed: isError,
    fetching: isFetching,
    retry: () => void refetch(),
  };
}
