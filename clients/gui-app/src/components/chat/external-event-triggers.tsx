import { use, type ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  TriggerProposalContext,
  useCanEditProposals,
} from "@/components/chat/segments/trigger-proposal-context";
import type { ExternalEvent } from "@/components/chat/external-sender-label";
import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import { Button } from "@/components/ui/button";
import {
  useBotConnectorBindings,
  type BotBindingsList,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useTriggerChanges } from "@/hooks/bot-triggers/use-trigger-changes";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";

type Binding = BotBindingsList["bindings"][number];

interface TriggerProps {
  readonly triggers: ExternalEvent["triggers"];
}

/**
 * The triggers that brought an event, with one press to pause or resume all
 * of them. Only in the bot's own chat: a worker or a thread was given the
 * event, and has no trigger of its own.
 */
export function ExternalEventTriggers({ triggers }: TriggerProps): ReactNode {
  const ownChat = useTileChatTitleKind() === "bot";
  return ownChat && triggers.length > 0 ? (
    <TriggerLines triggers={triggers} />
  ) : null;
}

function TriggerLines({ triggers }: TriggerProps): ReactNode {
  const canEdit = useCanEditProposals();
  const bot = use(TriggerProposalContext)?.bot ?? null;
  const { data } = useBotConnectorBindings(bot);
  // One that was removed since is in no list, and can't be paused.
  const bindings = (data?.bindings ?? []).filter((binding) =>
    triggers.some(({ bindingId }) => bindingId === binding.id),
  );
  return (
    <div
      // Live state, which Find doesn't count.
      data-find-skip=""
      className="flex min-h-10 min-w-0 flex-wrap items-center gap-2.5 border-t border-border pt-2.5"
    >
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5 text-ui-xs wrap-anywhere text-muted-foreground">
        {triggers.map(({ bindingId, line }) => (
          <span key={bindingId}>
            {bindings.some(({ id, paused }) => id === bindingId && paused)
              ? "Trigger paused"
              : "Trigger"}{" "}
            · {line}
          </span>
        ))}
      </div>
      {canEdit && bot !== null && bindings.length > 0 ? (
        <PauseTriggers bot={bot} bindings={bindings} />
      ) : null}
    </div>
  );
}

/** Pauses what still runs, or resumes all when everything is paused. */
function PauseTriggers(props: {
  readonly bot: ConnectorBotKey;
  readonly bindings: ReadonlyArray<Binding>;
}): ReactNode {
  const { applyTriggerChange, pending, failed } = useTriggerChanges(props.bot);
  const running = props.bindings.filter((binding) => !binding.paused);
  const op = running.length > 0 ? "pause" : "resume";
  const bindingIds = (op === "pause" ? running : props.bindings).map(
    ({ id }) => id,
  );
  return (
    <>
      {bindingIds.some((id) => failed.has(id)) ? (
        <FailedLine text="Couldn't save" className={undefined} />
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="ml-auto @max-md:min-h-11"
        aria-busy={bindingIds.some((id) => pending.has(id))}
        onClick={() => void applyTriggerChange({ op, bindingIds })}
      >
        {op === "pause" ? "Pause" : "Resume"}
      </Button>
    </>
  );
}
