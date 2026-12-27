import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { PagerDutyServiceChoice } from "@/components/task-bots/bot-triggers/pagerduty-service-choice";
import { pagerDutyTriggers } from "@/hooks/bot-triggers/trigger-form-services";
import { useIsMobileViewportWhen } from "@/hooks/ui/use-mobile-viewport";
import { useWriteSlot } from "@/hooks/use-write-slot";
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
import { useAddTrigger } from "@/hooks/bot-triggers/use-add-trigger";
import { subscribeBotChoice } from "@/stores/settings/connectors-page-store";
import { beginTeamsAdding } from "@/stores/task-bots/teams-adding-store";
import { AddToBotPicker, type PickableBot } from "./add-to-bot-picker";
import { newBotMessage } from "@/lib/new-bot-message";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { useLiveFlag } from "./configuration-source";
import type { AddingBots } from "./connector-added-bot";
import type { FirstBotPicker } from "./use-first-bot-picker";
import { useNewBotWindow } from "./new-bot-context";
import { usePickableBots } from "./use-pickable-bots";
import { useUsageBotLinks } from "./use-usage-bot-links";

function pagerDutyAccount(opening: TriggersOpening | null): string | null {
  return opening?.kind === "new" && opening.provider === "pagerduty"
    ? opening.installKey
    : null;
}

/**
 * Picks a bot and opens its triggers, its Teams channels or the choice of
 * PagerDuty service to add.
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
  const [open, setOpen] = usePickerOpen(props.picker, catalogueId);
  /** This button, once a pick from it opened a bot. */
  const [pickedFrom, setPickedFrom] = useState<HTMLElement | null>(null);
  const bots = usePickableBots(environmentId, open);
  const add = useAddTrigger();
  const slot = useWriteSlot<"add">();
  const busy = editing || slot.holder !== null || props.held;
  const installKey = pagerDutyAccount(triggersOn);
  const taken = installKey === null ? null : new Set(using.map(usageBotKey));
  // A sheet replacing a popover mounts a new picker. It needs a new press.
  const phone = useIsMobileViewportWhen(open && installKey !== null);
  const [choice, setChoice] = useState<{
    phone: boolean;
    bot: PickableBot;
    installKey: string;
    environmentId: string;
  } | null>(null);
  const chosen = choice?.bot;
  const available = stillAvailable();
  function stillAvailable(): boolean {
    return (
      open &&
      choice !== null &&
      adding !== null &&
      choice.phone === phone &&
      choice.installKey === installKey &&
      choice.environmentId === environmentId &&
      !taken?.has(usageBotKey(choice.bot)) &&
      bots.kind === "ready" &&
      bots.bots.some((bot) => usageBotKey(bot) === usageBotKey(choice.bot))
    );
  }
  if (!available && choice !== null) setChoice(null);
  const mayAdd = useLiveFlag(available && !props.held && !editing);
  const isOpen = useLiveFlag(open);
  const addAtOnce = async (serviceId: string | null): Promise<void> => {
    if (!mayAdd() || !chosen || installKey === null || adding === null) return;
    const release = slot.take("add");
    if (!release) return;
    const { taskId, botOwnerKey, botChatId } = chosen;
    try {
      const bindingId = await add
        .mutateAsync({
          bot: { taskId, botOwnerKey, botChatId },
          provider: "pagerduty",
          installKey,
          triggers: pagerDutyTriggers(serviceId),
          mayAdd,
        })
        .finally(release);
      adding.setAdded({ botKey: usageBotKey(chosen), bindingId, serviceId });
      // Closed while it was adding, another service's picker may be open.
      if (isOpen()) setOpen(false);
    } catch {
      toast.error(`Couldn't add PagerDuty to ${chosen.title}. Try again.`);
    }
  };
  const pick = (bot: PickableBot, button: HTMLElement | null): void => {
    if (installKey !== null && adding !== null) {
      if (!busy && !taken?.has(usageBotKey(bot)))
        setChoice({ bot, installKey, environmentId, phone });
      return;
    }
    setPickedFrom(button);
    // A bot is added to Teams on its Channels, not by a trigger.
    const teams = catalogueId === "teams";
    if (teams) beginTeamsAdding(environmentId, bot);
    edit(bot, teams ? "channels" : "triggers", button, triggersOn);
  };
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
  const step = () => {
    if (installKey === null || adding === null) return undefined;
    if (!available || !chosen) return null;
    const { taskId, botOwnerKey, botChatId } = chosen;
    return (
      <PagerDutyServiceChoice
        bot={{ taskId, botOwnerKey, botChatId }}
        installKey={installKey}
        saving={busy}
        onBack={() => setChoice(null)}
        onPick={addAtOnce}
      />
    );
  };
  return (
    <AddToBotPicker
      title={props.title}
      open={open}
      onOpenChange={(next) => setOpen(next && !busy)}
      bots={bots}
      taken={taken}
      next={step()}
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
        {opening || slot.holder !== null ? (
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

/** Its own state, unless the row shares its picker with its settings link. */
function usePickerOpen(
  picker: FirstBotPicker | undefined,
  catalogueId: string | null,
): readonly [boolean, (next: boolean) => void] {
  const [localOpen, setLocalOpen] = useState(false);
  if (picker === undefined) return [localOpen, setLocalOpen];
  return [
    picker.openFor !== null && picker.openFor === catalogueId,
    (next) => picker.onOpenFor(next ? catalogueId : null),
  ];
}
