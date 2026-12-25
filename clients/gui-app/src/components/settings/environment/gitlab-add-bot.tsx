import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useGitlabBotAddMutation } from "@/hooks/bot-connectors/use-bot-gitlab";
import { useEditableBotsQuery } from "@/hooks/bot-connectors/use-editable-bots-query";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  AddToBotPicker,
  type PickableBot,
  type PickableBots,
} from "./add-to-bot-picker";
import { botsStopping, type ConnectorListing } from "./connector-list-model";
import type { ConnectorListPage } from "./connector-settled-row";
import { useOpenUsageBot } from "./use-open-usage-bot";

/**
 * Adds the first bot to a connected GitLab, and opens the bot's Channels,
 * where the rest of the adding shows.
 */
export function GitlabAddBot(props: {
  readonly listing: ConnectorListing;
  readonly service: EnvironmentConnectorSummary;
  readonly environmentId: string;
  readonly page: ConnectorListPage;
}): ReactNode {
  const { listing, service, environmentId, page } = props;
  const { name, standing } = listing;
  const { catalogueId } = service;
  const { firstBotPicker: picker, onIssue } = page;
  const add = useGitlabBotAddMutation(environmentId);
  const slot = useWriteSlot<"add">();
  const openBot = useOpenUsageBot();
  const adding = slot.holder !== null;
  const open = picker.openFor === catalogueId;
  const bots = botsStopping(service, page.usage);
  // Reading again must not take the picker from the person.
  const first = adding || (bots === null ? open : bots.length === 0);
  const shown = page.canEdit && standing === "connected" && first;
  const editable = useEditableBotsQuery(environmentId, shown);
  if (!shown) return null;
  const pick = (bot: PickableBot, button: HTMLElement | null): void => {
    const release = slot.take("add");
    if (release === null) return;
    const { taskId, botOwnerKey, botChatId } = bot;
    onIssue(null);
    add.mutate(
      { taskId, botOwnerKey, botChatId },
      {
        onSuccess: () => openBot(bot, "channels", button),
        onError: () =>
          onIssue({
            kind: "refused",
            line: COPY.addBotFailed(bot.title, name),
          }),
        onSettled: release,
      },
    );
  };
  return (
    <AddToBotPicker
      title={COPY.addBotTo(name)}
      bots={pickable(editable)}
      open={open}
      onOpenChange={(next) => picker.onOpenFor(next ? catalogueId : null)}
      onPick={pick}
      onNewBot={null}
    >
      <Button type="button" disabled={page.held || adding}>
        {COPY.addBot}
        {adding ? <MutedAgentSpinner /> : null}
      </Button>
    </AddToBotPicker>
  );
}

function pickable(
  read: UseQueryResult<readonly ConnectorEditableBot[]>,
): PickableBots {
  if (read.data !== undefined) return { kind: "ready", bots: read.data };
  return read.isError
    ? { kind: "failed", retry: () => void read.refetch() }
    : { kind: "loading" };
}
