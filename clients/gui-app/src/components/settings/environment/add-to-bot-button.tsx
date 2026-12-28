import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import {
  botWindowUp,
  useBotSettingsDialogStore,
  type TriggersOpening,
} from "@/components/task-bots/bot-settings-dialog-store";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useAddTrigger,
  type NewTrigger,
} from "@/hooks/bot-triggers/use-add-trigger";
import { subscribeBotChoice } from "@/stores/settings/connectors-page-store";
import { beginTeamsAdding } from "@/stores/task-bots/teams-adding-store";
import { AddToBotPicker, type PickableBot } from "./add-to-bot-picker";
import { triggersAtOnce, type AddingBots } from "./connector-added-bot";
import { newBotMessage } from "@/lib/new-bot-message";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { FirstBotPicker } from "./use-first-bot-picker";
import { useNewBotWindow } from "./new-bot-context";
import { usePickableBots } from "./use-pickable-bots";
import { useUsageBotLinks } from "./use-usage-bot-links";

/**
 * Picks a bot and opens its triggers, or for Teams its channels. Where the
 * service has one obvious trigger and the bot doesn't use it yet, it is added
 * at once.
 */
export function AddToBotButton(props: {
  /** The picker's, from `addToBotTitle`. */
  readonly title: string;
  readonly environmentId: string;
  readonly catalogueId: string | null;
  readonly place?: string | null;
  /** The new-trigger form to open on, or null for the Triggers tab. */
  readonly triggersOn: TriggersOpening | null;
  /** The bots that use the connector already. */
  readonly using: readonly ConnectorUsageBot[];
  /** Null in a row that can't show what a pick added. */
  readonly adding: AddingBots | null;
  readonly picker?: FirstBotPicker | undefined;
  /** While its row is being written: it opens nothing. */
  readonly held: boolean;
}): ReactNode {
  const { environmentId, catalogueId, triggersOn, using, adding } = props;
  const { editing, opened, edit } = useUsageBotLinks();
  const newBot = useNewBotWindow();
  const [localOpen, setLocalOpen] = useState(false);
  const { picker } = props;
  const open =
    picker === undefined
      ? localOpen
      : picker.openFor !== null && picker.openFor === catalogueId;
  const setOpen = (next: boolean): void => {
    if (picker === undefined) setLocalOpen(next);
    else picker.onOpenFor(next ? catalogueId : null);
  };
  /** This button, once a pick from it opened a bot. */
  const [pickedFrom, setPickedFrom] = useState<HTMLElement | null>(null);
  const bots = usePickableBots(environmentId, open);
  const add = useAddTrigger();
  const addAtOnce = async (
    bot: PickableBot,
    trigger: NewTrigger,
    setAdded: AddingBots["setAdded"],
  ): Promise<void> => {
    try {
      const bindingId = await add.mutateAsync(trigger);
      setAdded({ botKey: usageBotKey(bot), bindingId });
    } catch {
      toast.error(
        `Couldn't add ${connectorProviderLabel(trigger.provider)} to ${bot.title}. Try again.`,
      );
    }
  };
  const pick = (bot: PickableBot, button: HTMLElement | null): void => {
    const trigger = triggerFor(bot, triggersOn, using);
    if (trigger !== null && adding !== null) {
      void addAtOnce(bot, trigger, adding.setAdded);
      return;
    }
    setPickedFrom(button);
    // A bot is added to Teams on its Channels, not by a trigger.
    const teams = catalogueId === "teams";
    if (teams) beginTeamsAdding(environmentId, bot);
    edit(bot, teams ? "channels" : "triggers", button, triggersOn);
  };
  const busy = editing || add.isPending || props.held;
  const opening = pickedFrom !== null && opened?.opener === pickedFrom;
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
      onOpenChange={(next) => setOpen(next && !busy)}
      bots={bots}
      taken={addsAtOnce(triggersOn) ? new Set(using.map(usageBotKey)) : null}
      onPick={pick}
      onNewBot={
        newBot === null
          ? null
          : (button) =>
              newBot.open({
                environmentId,
                message: newBotMessage(catalogueId, props.place ?? null),
                opener: button,
              })
      }
    >
      <Button
        data-connector-add=""
        type="button"
        variant="outline"
        // Not `disabled`, which would drop the focus until the bot is drawn.
        aria-disabled={busy || undefined}
        className="aria-disabled:opacity-50"
      >
        {COPY.addBot}
        {opening || add.isPending ? (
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

/** Whether a pick adds the service with no form, which a bot takes once. */
function addsAtOnce(triggersOn: TriggersOpening | null): boolean {
  return (
    triggersOn?.kind === "new" && triggersAtOnce(triggersOn.provider) !== null
  );
}

function triggerFor(
  bot: PickableBot,
  triggersOn: TriggersOpening | null,
  using: readonly ConnectorUsageBot[],
): NewTrigger | null {
  if (triggersOn?.kind !== "new") return null;
  const { provider, installKey } = triggersOn;
  const triggers = triggersAtOnce(provider);
  const key = usageBotKey(bot);
  if (triggers === null || using.some((one) => usageBotKey(one) === key))
    return null;
  const { taskId, botOwnerKey, botChatId } = bot;
  return {
    bot: { taskId, botOwnerKey, botChatId },
    provider,
    installKey,
    triggers,
  };
}
