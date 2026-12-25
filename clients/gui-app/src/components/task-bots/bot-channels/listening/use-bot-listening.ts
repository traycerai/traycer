import { useEffect, useState, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChannelRowMenu } from "@/components/task-bots/bot-channels/channel-row";
import type { BotListeningPanelProps } from "@/components/task-bots/bot-channels/listening/bot-listening-panel";
import {
  settleBotListening,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  useBotSetPlacesQuery,
  type PlacesProvider,
} from "@/hooks/bot-connectors/use-bot-places";

/**
 * "Listening in <service>" for that service's row in Channels: `menu` makes
 * the row open it, `panel` is what is open. Both are null where there is
 * nothing to hear, or on a server without the list.
 */
export function useBotListening(args: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  /** Whether the bot is in the service; null while that loads. */
  readonly connected: boolean | null;
  readonly disabled: boolean;
  /** The levels show, and cannot be changed. */
  readonly locked: boolean;
  /** What else the panel sets there. With it the row opens on any server. */
  readonly settings?: ReactNode;
  /** Closes the editor's other panels, then runs `then`. */
  readonly leaveOthers: (then: () => void) => void;
}): {
  readonly menu: ChannelRowMenu | null;
  readonly panel: BotListeningPanelProps | null;
} {
  const { bot, provider, connected } = args;
  const requested = useBotSettingsDialogStore(
    (state) => state.target?.listening === provider,
  );
  const [open, setOpen] = useState(requested);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (requested) settleBotListening();
  }, [requested]);
  const places = useBotSetPlacesQuery(bot, provider, connected === true);
  const absent =
    connected === false ||
    (places.data === null && args.settings === undefined);
  // A service the bot leaves and joins again does not bring the panel back.
  if (absent && open) setOpen(false);
  // Until the first answer nobody knows whether there is a list to open. A
  // read that failed has one, with its Retry.
  if (absent || connected === null || !places.isFetched)
    return { menu: null, panel: null };
  return {
    menu: {
      expanded: open,
      disabled: args.disabled,
      setAnchor,
      onPress: () => args.leaveOthers(() => setOpen(!open)),
    },
    panel: open
      ? {
          bot,
          provider,
          anchor,
          locked: args.locked,
          settings: args.settings,
          onClose: () => setOpen(false),
        }
      : null,
  };
}
