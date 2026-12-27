import type { ReactNode } from "react";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useGitlabBotAddMutation } from "@/hooks/bot-connectors/use-bot-gitlab";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { AddToBotPicker, type PickableBot } from "./add-to-bot-picker";
import {
  connectorBots,
  listedBots,
  takesBots,
  type ConnectorListing,
} from "./connector-list-model";
import type { ConnectorListPage } from "./connector-settled-row";
import { usePickableBots } from "./use-pickable-bots";
import { useUsageBotLinks } from "./use-usage-bot-links";

/**
 * Adds a bot to a connected GitLab, and opens the bot's Channels,
 * where the rest of the adding shows.
 */
export function GitlabAddBot(props: {
  readonly listing: ConnectorListing;
  readonly service: EnvironmentConnectorSummary;
  readonly environmentId: string;
  readonly page: ConnectorListPage;
  /** While the row or the page is being written. */
  readonly held: boolean;
}): ReactNode {
  const { listing, service, environmentId, page } = props;
  const { name, standing } = listing;
  const { catalogueId } = service;
  const { firstBotPicker: picker, onIssue } = page;
  const add = useGitlabBotAddMutation(environmentId);
  const slot = useWriteSlot<"add">();
  const { edit } = useUsageBotLinks();
  const adding = slot.holder !== null;
  const open = picker.openFor === catalogueId;
  const bots = listedBots(connectorBots(service, page.usage));
  // Reading again must not take the picker from the person.
  const shown =
    page.canEdit &&
    standing === "connected" &&
    takesBots(service) &&
    (bots !== null || open || adding);
  const pickable = usePickableBots(environmentId, open);
  if (!shown) return null;
  const taken = new Set(bots?.bots.map(usageBotKey));
  const pick = (bot: PickableBot, button: HTMLElement | null): void => {
    const release = slot.take("add");
    if (release === null) return;
    onIssue(null);
    add.mutate(bot, {
      onSuccess: () => edit(bot, "channels", button, null),
      onError: () =>
        onIssue({
          kind: "refused",
          line: COPY.addBotFailed(bot.title, name),
        }),
      onSettled: release,
    });
  };
  return (
    <AddToBotPicker
      title={COPY.addBotTo(name)}
      bots={
        pickable.kind === "ready"
          ? {
              kind: "ready",
              bots: pickable.bots.filter((bot) => !taken.has(usageBotKey(bot))),
            }
          : pickable
      }
      taken={null}
      open={open}
      onOpenChange={(next) => picker.onOpenFor(next ? catalogueId : null)}
      onPick={pick}
      onNewBot={null}
    >
      <Button
        data-connector-add=""
        type="button"
        variant="outline"
        disabled={props.held || adding}
      >
        {COPY.addBot}
        {adding ? <MutedAgentSpinner /> : null}
      </Button>
    </AddToBotPicker>
  );
}
