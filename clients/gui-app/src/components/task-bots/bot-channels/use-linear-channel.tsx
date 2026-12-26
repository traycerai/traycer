import { useState, type ReactNode } from "react";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import { useBotChatServicesQuery } from "@/hooks/bot-connectors/use-bot-chat-services";
import type { AddableService } from "./add-services";
import {
  LinearChannelRow,
  LinearRequestRow,
  type LinearChannelArgs,
} from "./linear-row";
import { whomToAsk } from "./slack-row-model";

type LinearChannel =
  | { readonly provider: "linear"; readonly row: ReactNode }
  | AddableService;

function linearService(
  services: readonly ChatService[] | null | undefined,
): ChatService | null {
  return services?.find(({ provider }) => provider === "linear") ?? null;
}

/**
 * Linear among a bot's channels: its row once the bot is there, or its tile.
 * Null where it is neither there nor offered.
 */
export function useLinearChannel(
  args: LinearChannelArgs,
): LinearChannel | null {
  const { bot, mentions } = args;
  const linear = mentions.services.find(
    ({ provider }) => provider === "linear",
  );
  const services = useBotChatServicesQuery(bot, linear !== undefined);
  const [asked, setAsked] = useState(false);
  if (linear === undefined) return null;
  const service = linearService(services.data?.services);
  const { choice } = linear;
  if (choice !== null && choice.state !== "removed")
    return {
      provider: "linear",
      row: <LinearChannelRow {...args} linear={linear} service={service} />,
    };
  if (args.sandboxRemoved) return null;
  const toAsk = service === null ? null : whomToAsk(service, "Linear");
  if (asked && toAsk !== null)
    return {
      provider: "linear",
      row: (
        <LinearRequestRow
          line={toAsk}
          text={service?.requestText ?? null}
          onDismiss={() => setAsked(false)}
        />
      ),
    };
  return {
    provider: "linear",
    disabled:
      (choice === null || toAsk !== null ? args.connectLocked : args.locked) ||
      mentions.pending ||
      mentions.names.opening,
    onPress: () => {
      if (toAsk !== null) setAsked(true);
      else if (choice !== null) mentions.toggle(linear, true);
      else args.onConnect();
    },
  };
}
