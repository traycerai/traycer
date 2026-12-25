import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { connectorProviderIdSchema } from "@traycer/protocol/environment/connector-bindings";
import {
  heardPlace,
  heardPlaceFirst,
} from "@/components/chat/external-sender-label";
import { useOutsideBot } from "@/components/chat/outside-bot";
import type { CourierPlace } from "@/components/courier/courier-places";
import { openBotListening } from "@/components/task-bots/bot-settings-dialog-store";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { Button } from "@/components/ui/button";
import { listeningWords } from "@/components/task-bots/bot-channels/listening/listening-words";
import { displayTitle } from "@/lib/display-title";

/**
 * Where a bot gave a place outside to a worker or a thread, "#sentry-alerts →
 * Sentry triage", or what it hears there itself, "Mentions, all of #alerts":
 * one quiet row, which opens what the bot hears in that service.
 */
export function ConnectorPlaceLine(props: {
  readonly line: CourierPlace;
}): ReactNode {
  const { line } = props;
  const bot = useOutsideBot();
  const { data: provider } = connectorProviderIdSchema.safeParse(line.provider);
  const { receiver, thread, threadTitle } = line;
  const place = { ...line.place, thread, threadTitle };
  const words = (
    <>
      <ExternalProviderMark provider={line.provider} />
      <span className="min-w-0 truncate">
        {receiver === null ? (
          <>Mentions, all of {heardPlace(place, line.provider)}</>
        ) : (
          <>
            {heardPlaceFirst(place, line.provider)}{" "}
            <span aria-label="to">{listeningWords(line.provider).givenTo}</span>{" "}
            {displayTitle(receiver.name, "agent")}
          </>
        )}
      </span>
    </>
  );
  if (bot === null || provider === undefined) {
    return (
      <p className="m-0 flex min-w-0 items-center gap-2 px-1 py-1 text-ui-sm text-muted-foreground">
        {words}
      </p>
    );
  }
  return (
    <div className="flex min-w-0 justify-start">
      <Button
        type="button"
        variant="muted"
        size="activity-row"
        onClick={(event) => {
          openBotListening(
            bot.taskId,
            bot.botChatId,
            provider,
            event.currentTarget,
          );
        }}
      >
        {words}
        <ChevronRight className="size-3.5" aria-hidden />
      </Button>
    </div>
  );
}
