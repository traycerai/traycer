import { use, useState, type ReactNode } from "react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { useBotConnectorRight } from "@/components/task-bots/bot-channels/use-bot-mentions";
import { openBotTriggers } from "@/components/task-bots/bot-settings-dialog-store";
import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import {
  useBindingsReadFor,
  useBotConnectorBindings,
  type BotBindingsList,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useTriggerChanges } from "@/hooks/bot-triggers/use-trigger-changes";
import { OFFER_BY_RIGHT, type Offer } from "./answer-offer";
import { BotHostLine } from "./bot-host-line";
import { OfferedButton } from "./offered-button";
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
  /**
   * What set the trigger this card is about. One that takes its place keeps
   * the binding's id and has another. Undefined where nobody noted it.
   */
  readonly originRef: string | null | undefined;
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
 * is gone, or was replaced, keeps the words it was set with, and nothing to
 * press.
 */
export function TriggerWatchCard(props: WatchProps): ReactNode {
  const session = use(TriggerProposalContext);
  const canEdit = useCanEditProposals();
  if (session === null) return <GoneTrigger {...props} />;
  return canEdit ? (
    <EditorsTrigger {...props} session={session} />
  ) : (
    <ListedTrigger {...props} session={session} offer="gone" />
  );
}

/** Only for someone who can edit the bot is the connector right read. */
function EditorsTrigger(props: SessionProps): ReactNode {
  const right = useBotConnectorRight(props.session.bot);
  return <ListedTrigger {...props} offer={OFFER_BY_RIGHT[right]} />;
}

function GoneTrigger(props: WatchProps): ReactNode {
  return drawRow(props, { line: props.line, week: null }, false, null);
}

function drawRow(
  { provider, findUnitId, draw }: WatchProps,
  words: TriggerRowWords,
  paused: boolean,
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
        replaces={null}
        findUnitId={findUnitId}
        paused={paused}
        end={end}
      />
    ),
  });
}

interface SessionProps extends WatchProps {
  readonly session: TriggerProposalSession;
}

interface ListedProps extends SessionProps {
  /** The buttons that change it, by whether the server takes that. */
  readonly offer: Offer;
}

function ListedTrigger(props: ListedProps): ReactNode {
  const { bot } = props.session;
  const list = useBotConnectorBindings(bot);
  const listed = list.data?.bindings.find(({ id }) => id === props.bindingId);
  const binding = triggerOf(listed, props);
  // Also while the card has it from a read of its own: the list still gives an
  // older card the trigger that this one took the place of.
  const inList = listed !== undefined && binding === listed;
  // One the list had and lacks now was replaced or removed since.
  const [known, setKnown] = useState(false);
  if (inList && !known) setKnown(true);
  const missing = list.data !== undefined && !inList && !known;
  useBindingsReadFor(bot, list, missing ? (props.originRef ?? null) : null);
  return binding === null ? (
    <GoneTrigger {...props} />
  ) : (
    <LiveTrigger {...props} binding={binding} />
  );
}

/** The trigger the card is about, of what the bot's list has under its id. */
function triggerOf(
  listed: Binding | undefined,
  { originRef, found }: WatchProps,
): Binding | null {
  if (listed === undefined) return found;
  if (originRef === undefined || (listed.originRef ?? null) === originRef)
    return listed;
  // The list can also be from before this trigger took the other one's place.
  return found !== null &&
    Date.parse(found.updatedAt) > Date.parse(listed.updatedAt)
    ? found
    : null;
}

function LiveTrigger(
  props: ListedProps & { readonly binding: Binding },
): ReactNode {
  const { session, binding, provider } = props;
  const { paused } = binding;
  const words = useTriggerRowWords({
    bot: session.bot,
    provider,
    installKey: binding.installKey,
    row: binding,
    named: [],
    counted: !paused,
  });
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {drawRow(
        props,
        words ?? { line: props.line, week: null },
        paused,
        props.offer === "gone" ? null : (
          <WatchActions
            session={session}
            binding={binding}
            offer={props.offer}
          />
        ),
      )}
      {paused ? null : <BotHostLine session={session} waiting="Incidents" />}
    </div>
  );
}

/** Edit and Pause; for a paused trigger, Resume alone. */
function WatchActions(props: {
  readonly session: TriggerProposalSession;
  readonly binding: Binding;
  readonly offer: Offer;
}): ReactNode {
  const {
    session: { bot },
    binding: { id, paused },
    offer,
  } = props;
  const { applyTriggerChange, pending, failed } = useTriggerChanges(bot);
  return (
    <>
      {failed.has(id) ? (
        <FailedLine text="Couldn't save" className={undefined} />
      ) : null}
      {paused ? null : (
        <OfferedButton
          offer={offer}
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
        </OfferedButton>
      )}
      <OfferedButton
        offer={offer}
        size="sm"
        variant={paused ? "default" : "outline"}
        aria-busy={pending.has(id)}
        onClick={() =>
          void applyTriggerChange({
            op: paused ? "resume" : "pause",
            bindingIds: [id],
          })
        }
      >
        {paused ? "Resume" : "Pause"}
      </OfferedButton>
    </>
  );
}
