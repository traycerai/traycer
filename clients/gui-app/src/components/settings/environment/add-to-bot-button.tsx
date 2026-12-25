import { useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { toast } from "sonner";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type { TriggersOpening } from "@/components/task-bots/bot-settings-dialog-store";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useEditableBots } from "@/hooks/bot-connectors/use-editable-bots-query";
import {
  useAddTrigger,
  type NewTrigger,
} from "@/hooks/bot-triggers/use-add-trigger";
import {
  AddToBotPicker,
  type PickableBot,
  type PickableBots,
} from "./add-to-bot-picker";
import { triggersAtOnce, type AddingBots } from "./connector-added-bot";
import { useUsageBotLinks } from "./use-usage-bot-links";

/**
 * Picks a bot and opens its triggers, or adds the one obvious trigger at once
 * where the service has one and the bot doesn't use it yet.
 */
export function AddToBotButton(props: {
  /** The picker's, from `addToBotTitle`. */
  readonly title: string;
  readonly environmentId: string;
  /** The new-trigger form to open on, or null for the Triggers tab. */
  readonly triggersOn: TriggersOpening | null;
  /** The bots that use the connector already. */
  readonly using: readonly ConnectorUsageBot[];
  /** Null in a row that can't show what a pick added. */
  readonly adding: AddingBots | null;
  readonly variant: "default" | "outline";
  readonly size: "default" | "sm";
}): ReactNode {
  const { triggersOn, using, adding } = props;
  const { editing, opened, edit } = useUsageBotLinks();
  const [open, setOpen] = useState(false);
  /** This button, once a pick from it opened a bot. */
  const [pickedFrom, setPickedFrom] = useState<HTMLElement | null>(null);
  const bots = pickable(useEditableBots(props.environmentId, open));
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
    edit(bot, "triggers", button, triggersOn);
  };
  const opening = pickedFrom !== null && opened?.opener === pickedFrom;
  return (
    <AddToBotPicker
      title={props.title}
      open={open}
      onOpenChange={setOpen}
      bots={bots}
      onPick={pick}
      onNewBot={null}
    >
      <Button
        type="button"
        size={props.size}
        variant={props.variant}
        disabled={editing || add.isPending}
      >
        Add to a bot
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
