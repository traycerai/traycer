import { use, type ReactNode } from "react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { openBotTriggers } from "@/components/task-bots/bot-settings-dialog-store";
import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import { Button } from "@/components/ui/button";
import {
  useBotConnectorBindings,
  type BotBindingsList,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useTriggerChanges } from "@/hooks/bot-triggers/use-trigger-changes";
import { BotHostLine } from "./bot-host-line";
import {
  TriggerProposalContext,
  useCanEditProposals,
  type TriggerProposalSession,
} from "./trigger-proposal-context";
import { TriggerRow } from "./trigger-row";
import type { TriggerRowWords } from "./trigger-row-words";
import { useTriggerRowWords } from "./use-trigger-row-words";

type Binding = BotBindingsList["bindings"][number];

export interface WatchedRow {
  /** The row in one line. */
  readonly text: string;
  readonly content: ReactNode;
}

interface WatchProps {
  readonly provider: ConnectorProviderId;
  readonly bindingId: string;
  /** Its words when it was set, for one that is gone or can't be read. */
  readonly line: string;
  /** The trigger as the read that found it had it, until the bot's list does. */
  readonly found: Binding | null;
  readonly findUnitId: string;
  /** The card around the row. */
  readonly draw: (row: WatchedRow) => ReactNode;
}

/**
 * A trigger the bot has, open in its chat for as long as it has it: what it
 * listens to now, and Edit and Pause for someone who may change it. One that
 * is gone keeps the words it was set with, and nothing to press.
 */
export function TriggerWatchCard(props: WatchProps): ReactNode {
  const session = use(TriggerProposalContext);
  return session === null ? (
    <GoneTrigger {...props} />
  ) : (
    <ListedTrigger {...props} session={session} />
  );
}

function GoneTrigger(props: WatchProps): ReactNode {
  return drawRow(props, { line: props.line, week: null }, null);
}

function drawRow(
  { provider, findUnitId, draw }: WatchProps,
  words: TriggerRowWords,
  end: ReactNode,
): ReactNode {
  const name = connectorProviderLabel(provider);
  return draw({
    text: `${name} · ${words.line}`,
    content: (
      <TriggerRow
        catalogueId={provider}
        heading={name}
        name={name}
        words={words}
        findUnitId={findUnitId}
        end={end}
      />
    ),
  });
}

interface SessionProps extends WatchProps {
  readonly session: TriggerProposalSession;
}

function ListedTrigger(props: SessionProps): ReactNode {
  const { data } = useBotConnectorBindings(props.session.bot);
  const binding =
    data?.bindings.find(({ id }) => id === props.bindingId) ?? props.found;
  return binding === null ? (
    <GoneTrigger {...props} />
  ) : (
    <LiveTrigger {...props} binding={binding} />
  );
}

function LiveTrigger(
  props: SessionProps & { readonly binding: Binding },
): ReactNode {
  const { session, binding, provider } = props;
  const canEdit = useCanEditProposals();
  const { paused } = binding;
  const words = useTriggerRowWords({
    bot: session.bot,
    provider,
    installKey: binding.installKey,
    row: binding,
    named: [],
    counted: !paused,
  });
  let end: ReactNode = null;
  if (canEdit) end = <WatchActions session={session} binding={binding} />;
  else if (paused) end = <PausedWord />;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {drawRow(props, words ?? { line: props.line, week: null }, end)}
      {paused ? null : <BotHostLine session={session} waiting="Incidents" />}
    </div>
  );
}

function PausedWord(): ReactNode {
  return <span className="text-ui-xs text-muted-foreground">Paused</span>;
}

/** Edit and Pause; for a paused trigger, that it is, and Resume. */
function WatchActions(props: {
  readonly session: TriggerProposalSession;
  readonly binding: Binding;
}): ReactNode {
  const {
    session: { bot },
    binding: { id, paused },
  } = props;
  const { applyTriggerChange, pending, failed } = useTriggerChanges(bot);
  return (
    <>
      {failed.has(id) ? (
        <FailedLine text="Couldn't save" className={undefined} />
      ) : null}
      {paused ? (
        <PausedWord />
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={(press) =>
            openBotTriggers(bot.taskId, bot.botChatId, press.currentTarget, {
              kind: "trigger",
              bindingId: id,
            })
          }
        >
          Edit
        </Button>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-busy={pending.has(id)}
        onClick={() =>
          void applyTriggerChange({
            op: paused ? "resume" : "pause",
            bindingIds: [id],
          })
        }
      >
        {paused ? "Resume" : "Pause"}
      </Button>
    </>
  );
}
