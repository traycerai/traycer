import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import {
  botWindowUp,
  useBotSettingsDialogStore,
  type TriggersOpening,
} from "@/components/task-bots/bot-settings-dialog-store";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useEditableBots } from "@/hooks/bot-connectors/use-editable-bots-query";
import { subscribeBotChoice } from "@/stores/settings/connectors-page-store";
import { AddToBotPicker, type PickableBots } from "./add-to-bot-picker";
import { newBotMessage } from "./connector-list-model";
import { ADD_TO_A_BOT } from "./mcp-skills-copy";
import { useNewBotWindow } from "./new-bot-context";
import { useUsageBotLinks } from "./use-usage-bot-links";

/** Picks a bot and opens its triggers. */
export function AddToBotButton(props: {
  /** The picker's, from `addToBotTitle`. */
  readonly title: string;
  readonly environmentId: string;
  readonly catalogueId: string | null;
  /** The new-trigger form to open on, or null for the Triggers tab. */
  readonly triggersOn: TriggersOpening | null;
  readonly variant: "default" | "outline";
  readonly size: "default" | "sm";
  /** While its row is being written: it opens nothing. */
  readonly held: boolean;
}): ReactNode {
  const { environmentId, catalogueId } = props;
  const { editing, opened, edit } = useUsageBotLinks();
  const off = editing || props.held;
  const newBot = useNewBotWindow();
  const [open, setOpen] = useState(false);
  /** This button, once a pick from it opened a bot. */
  const [pickedFrom, setPickedFrom] = useState<HTMLElement | null>(null);
  const bots = pickable(useEditableBots(environmentId, open));
  const openChoice = useEffectEvent((): void => {
    // A pick does nothing while a bot is open, as the button is off then, and
    // the New bot window would be under the choice.
    if (
      botWindowUp(useBotSettingsDialogStore.getState().target) === null &&
      newBot?.opened !== true
    )
      setOpen(true);
  });
  useEffect(
    () => subscribeBotChoice(environmentId, catalogueId, () => openChoice()),
    [environmentId, catalogueId],
  );
  return (
    <AddToBotPicker
      title={props.title}
      open={open}
      onOpenChange={(next) => setOpen(next && !off)}
      bots={bots}
      onPick={(bot, button) => {
        setPickedFrom(button);
        edit(bot, "triggers", button, props.triggersOn);
      }}
      onNewBot={
        newBot === null
          ? null
          : (button) =>
              newBot.open({
                environmentId,
                message: newBotMessage(catalogueId),
                opener: button,
              })
      }
    >
      <Button
        type="button"
        size={props.size}
        variant={props.variant}
        // Not `disabled`, which would drop the focus until the bot is drawn.
        aria-disabled={off || undefined}
        className="aria-disabled:opacity-50"
      >
        {ADD_TO_A_BOT}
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
