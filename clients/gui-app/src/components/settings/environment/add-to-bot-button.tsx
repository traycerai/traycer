import { useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import { Button } from "@/components/ui/button";
import { useEditableBots } from "@/hooks/bot-connectors/use-editable-bots-query";
import { AddToBotPicker, type PickableBots } from "./add-to-bot-picker";
import { useOpenNewBot } from "./new-bot-context";
import { useUsageBotLinks } from "./use-usage-bot-links";

/** Picks a bot and opens its triggers. */
export function AddToBotButton(props: {
  /** The picker's, from `addToBotTitle`. */
  readonly title: string;
  readonly environmentId: string;
  /** The first message written for the person, or empty. */
  readonly newBotMessage: string;
  readonly variant: "default" | "outline";
  readonly size: "default" | "sm";
}): ReactNode {
  const { editing, edit } = useUsageBotLinks();
  const openNewBot = useOpenNewBot();
  const [open, setOpen] = useState(false);
  const bots = pickable(useEditableBots(props.environmentId));
  return (
    <AddToBotPicker
      title={props.title}
      open={open}
      onOpenChange={setOpen}
      bots={bots}
      onPick={(bot, button) => edit(bot, "triggers", button)}
      onNewBot={
        openNewBot === null
          ? null
          : (button) =>
              openNewBot({
                environmentId: props.environmentId,
                message: props.newBotMessage,
                opener: button,
              })
      }
    >
      <Button
        type="button"
        size={props.size}
        variant={props.variant}
        disabled={editing}
      >
        Add to a bot
      </Button>
    </AddToBotPicker>
  );
}

function pickable(
  read: UseQueryResult<readonly ConnectorEditableBot[]>,
): PickableBots {
  const bots = read.data ?? [];
  if (bots.length > 0) return { kind: "ready", bots };
  // An open picker acts on "none", so that may not be an old answer.
  if (read.isPending || read.isFetching) return { kind: "loading" };
  return read.isError
    ? { kind: "failed", retry: () => void read.refetch() }
    : { kind: "ready", bots };
}
