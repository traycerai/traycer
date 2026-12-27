import { useEffect, useState, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChannelRowMenu } from "@/components/task-bots/bot-channels/channel-row";
import type { BotListeningPanelProps } from "@/components/task-bots/bot-channels/listening/bot-listening-panel";
import { fullRowName } from "@/components/task-bots/bot-channels/listening/listening-names";
import {
  settleBotListening,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { botConnectorRefusal } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotSetPlacesQuery,
  useBotServicePause,
  type PlacesProvider,
  type ServicePause,
} from "@/hooks/bot-connectors/use-bot-places";

interface ServiceListeningArgs {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  /** One of the Discord servers a bot is in. Null: all of the service. */
  readonly installKey: string | null;
  /** Whether the bot is in the service; null while that loads. */
  readonly connected: boolean | null;
  /** The levels show, and cannot be changed. */
  readonly locked: boolean;
}

/** Also used by services whose listening panel has a layout of its own. */
export function useServiceListening(args: ServiceListeningArgs) {
  const { bot, provider, installKey, locked } = args;
  const connected = args.connected === true;
  const places = useBotSetPlacesQuery(bot, provider, installKey, connected);
  const pause = useBotServicePause(
    bot,
    provider,
    connected && botConnectorRefusal(places.error) === null
      ? places.data
      : null,
    locked,
  );
  return { places, pause };
}

/**
 * "Listening in <service>" for that service's row in Channels: `menu` makes
 * the row open it, `panel` is what is open. Both are null where there is
 * nothing to hear, or on a server without the list.
 */
export function useBotListening(
  args: ServiceListeningArgs & {
    /** Discord keeps messages that mention no bot from Traycer. */
    readonly mentionsOnly: boolean;
    /** Opens when somebody asks for the service, where it has several rows. */
    readonly first: boolean;
    /** How many teams the bot is in. Null for a service without teams. */
    readonly teams: number | null;
    readonly disabled: boolean;
    /** The service still has a pause setting while the list cannot open. */
    readonly pauseOnly?: boolean;
    /** What else the panel sets there. With it the row opens on any server. */
    readonly settings?: ReactNode;
    /** Closes the editor's other panels, then runs `then`. */
    readonly leaveOthers: (then: () => void) => void;
  },
): {
  readonly menu: ChannelRowMenu | null;
  readonly pause: ServicePause | null;
  readonly panel: BotListeningPanelProps | null;
  /** Places where the bot hears everything, in the order the server gave them. */
  readonly everythingIn: readonly string[];
  readonly close: () => void;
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
  const { places, pause } = useServiceListening(args);
  // Jira's panel holds who can message and where, list or no list. Somebody
  // who may not edit the bot is refused all of it, so there is none to open.
  const absent =
    args.pauseOnly === true ||
    connected === false ||
    (provider === "jira"
      ? botConnectorRefusal(places.error) !== null
      : places.data === null && args.settings === undefined);
  // Asked for while the row was already here, say once it reconnected.
  if (requested && !absent && !open) setOpen(true);
  // A service the bot leaves and joins again does not bring the panel back.
  if (absent && open) setOpen(false);
  const close = () => setOpen(false);
  // Until the first answer nobody knows whether there is a list to open. A
  // read that failed has one, with its Retry.
  if (absent || connected === null || !places.isFetched)
    return { menu: null, pause, panel: null, everythingIn: [], close };
  const everythingIn = (places.data?.places ?? [])
    .filter((row) => row.level === "everything")
    .map((row) => fullRowName(row, provider));
  return {
    pause,
    menu: {
      pause,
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
          teams: args.teams,
          anchor,
          locked: args.locked,
          settings: args.settings,
          onClose: close,
        }
      : null,
    everythingIn,
    close,
  };
}
