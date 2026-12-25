import { useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import type { TriggersOpening } from "@/components/task-bots/bot-settings-dialog-store";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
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
  /** The new-trigger form to open on, or null for the Triggers tab. */
  readonly triggersOn: TriggersOpening | null;
  readonly variant: "default" | "outline";
  readonly size: "default" | "sm";
}): ReactNode {
  const { editing, opened, edit } = useUsageBotLinks();
  const openNewBot = useOpenNewBot();
  const [open, setOpen] = useState(false);
  /** This button, once a pick from it opened a bot. */
  const [pickedFrom, setPickedFrom] = useState<HTMLElement | null>(null);
  const bots = pickable(useEditableBots(props.environmentId, open));
  return (
    <AddToBotPicker
      title={props.title}
      open={open}
      onOpenChange={(next) => setOpen(next && !editing)}
      bots={bots}
      onPick={(bot, button) => {
        setPickedFrom(button);
        edit(bot, "triggers", button, props.triggersOn);
      }}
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
        // Not `disabled`, which would drop the focus until the bot is drawn.
        aria-disabled={editing || undefined}
        className="aria-disabled:opacity-50"
      >
        Add to a bot
        {pickedFrom !== null && opened?.opener === pickedFrom ? (
          <AgentSpinningDots
            className={undefined}
            testId="add-to-bot-opening"
            variant={undefined}
          />
        ) : null}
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
