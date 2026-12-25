import { useEffect, useState } from "react";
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
  /** One of the Discord servers a bot is in. Null: all of the service. */
  readonly installKey: string | null;
  /** Discord keeps messages that mention no bot from Traycer. */
  readonly mentionsOnly: boolean;
  /** Opens when somebody asks for the service, where it has several rows. */
  readonly first: boolean;
  /** Whether the bot is in the service; null while that loads. */
  readonly connected: boolean | null;
  readonly disabled: boolean;
  /** The levels show, and cannot be changed. */
  readonly locked: boolean;
  /** Closes the editor's other panels, then runs `then`. */
  readonly leaveOthers: (then: () => void) => void;
}): {
  readonly menu: ChannelRowMenu | null;
  readonly panel: BotListeningPanelProps | null;
} {
  const { bot, provider, installKey, connected, first } = args;
  const requested = useBotSettingsDialogStore(
    (state) => first && state.target?.listening === provider,
  );
  const [open, setOpen] = useState(requested);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (requested) settleBotListening();
  }, [requested]);
  const places = useBotSetPlacesQuery(
    bot,
    provider,
    installKey,
    connected === true,
  );
  const absent = connected === false || places.data === null;
  // Asked for while the row was already here, say once it reconnected.
  if (requested && !absent && !open) setOpen(true);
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
          installKey,
          mentionsOnly: args.mentionsOnly,
          anchor,
          locked: args.locked,
          onClose: () => setOpen(false),
        }
      : null,
  };
}
