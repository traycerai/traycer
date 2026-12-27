import { use, useLayoutEffect, useState, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createStore, useStore, type StoreApi } from "zustand";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { useBotConnectorRight } from "@/components/task-bots/bot-channels/use-bot-mentions";
import { openBotTriggers } from "@/components/task-bots/bot-settings-dialog-store";
import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { sharedValues } from "@/hooks/bot-triggers/shared-trigger-filters";
import {
  chosenPlaces,
  namedPlaces,
  type NamedPlace,
} from "@/hooks/bot-triggers/shared-trigger-places";
import { triggerServiceForm } from "@/hooks/bot-triggers/trigger-form-services";
import { idsToName } from "@/hooks/bot-triggers/trigger-row-text";
import {
  useBindingsReadFor,
  useBotConnectorBindings,
  type BotBindingsList,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import {
  useBotTriggerScopeOptions,
  useNextPages,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { useTriggerChanges } from "@/hooks/bot-triggers/use-trigger-changes";
import { useTaskAgentName } from "@/hooks/factory-dashboard/use-task-agent-name";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { OFFER_BY_RIGHT, type Offer } from "./answer-offer";
import { OfferedButton } from "./offered-button";
import {
  TriggerProposalContext,
  useCanEditProposals,
  type TriggerProposalSession,
} from "./trigger-proposal-context";
import { TriggerRow } from "./trigger-row";
import {
  hasServiceName,
  PLACE_KIND,
  triggerRowLine,
} from "./trigger-row-words";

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
  return drawRow(props, props.line, false, null);
}

function drawRow(
  { provider, findUnitId, draw }: WatchProps,
  line: string,
  paused: boolean,
  end: ReactNode,
): ReactNode {
  const name = connectorProviderLabel(provider);
  return draw({
    text: `${name} · ${line}`,
    content: (
      <TriggerRow
        catalogueId={provider}
        heading={name}
        name={name}
        words={{ line, week: null }}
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

// Remember a confirmed replacement when scrolling takes its card off screen.
const taggedCards = new WeakMap<QueryClient, StoreApi<ReadonlySet<string>>>();

function taggedCardsFor(client: QueryClient): StoreApi<ReadonlySet<string>> {
  const existing = taggedCards.get(client);
  if (existing !== undefined) return existing;
  const cards = createStore<ReadonlySet<string>>(() => new Set<string>());
  taggedCards.set(client, cards);
  return cards;
}

// An older host left no origin on its card, even when the server kept one.
// Only a card matching that origin proves the binding has a newer card.
function useReplacedLegacyCard(
  { session: { bot }, bindingId, originRef }: ListedProps,
  listed: Binding | undefined,
): boolean {
  const cards = taggedCardsFor(useQueryClient());
  const viewer = useBotConnectorViewer();
  const key = hashAppQueryKey([
    ...botConnectorQueryKeys.bindings(viewer, bot),
    bindingId,
  ]);
  const matched =
    typeof originRef === "string" && listed?.originRef === originRef;
  useLayoutEffect(() => {
    if (matched && !cards.getState().has(key)) {
      cards.setState((seen) => new Set(seen).add(key), true);
    }
  }, [cards, key, matched]);
  return useStore(cards, (seen) => originRef === undefined && seen.has(key));
}

function ListedTrigger(props: ListedProps): ReactNode {
  const { bot } = props.session;
  const list = useBotConnectorBindings(bot);
  const listed = list.data?.bindings.find(({ id }) => id === props.bindingId);
  const { originRef } = props;
  const replaced = useReplacedLegacyCard(props, listed);
  const inList =
    listed !== undefined &&
    (originRef === undefined
      ? !replaced
      : (listed.originRef ?? null) === originRef);
  // Once the list has seen this trigger, its absence means removal or replacement.
  const [known, setKnown] = useState(false);
  if (inList && !known) setKnown(true);
  const { binding, readFor } = currentTrigger(listed, props, inList, known);
  const confirmed = useBindingsReadFor(
    bot,
    list,
    list.data === undefined ? null : readFor,
  );
  return binding === null || (!inList && confirmed) ? (
    <GoneTrigger {...props} />
  ) : (
    <LiveTrigger {...props} binding={binding} />
  );
}

function currentTrigger(
  listed: Binding | undefined,
  { found, originRef }: WatchProps,
  inList: boolean,
  known: boolean,
): { binding: Binding | null; readFor: string | null } {
  if (!inList && known) return { binding: null, readFor: null };
  // A proposal reads afresh on open. Even the same trigger in the cached
  // list may predate a pause or edit. Refresh the version the buttons use too.
  const newer =
    found !== null &&
    (listed === undefined ||
      Date.parse(found.updatedAt) > Date.parse(listed.updatedAt));
  if (newer)
    return {
      binding: found,
      readFor: JSON.stringify([found.id, found.updatedAt]),
    };
  if (!inList) return { binding: null, readFor: originRef ?? null };
  return { binding: listed ?? null, readFor: null };
}

const serviceNames = new Intl.ListFormat("en-GB", { type: "conjunction" });

interface LiveProps extends ListedProps {
  readonly binding: Binding;
}

function useWatchedPlaces(
  { session: { bot }, binding, provider }: LiveProps,
  watching: boolean,
) {
  const { scopeKey, triggers, installKey } = binding;
  const { shared } = triggerServiceForm(provider);
  const places =
    !watching || shared === undefined
      ? null
      : chosenPlaces(shared, scopeKey, sharedValues(shared, triggers));
  const ids = watching ? (places ?? []) : idsToName(shared, binding).places;
  const byName = ids.length > 0 && (!watching || ids.length <= 3);
  const services = useBotTriggerScopeOptions({
    bot,
    provider,
    installKey,
    scopeKind: PLACE_KIND,
    enabled: byName,
  });
  const saved = { key: scopeKey, label: binding.scopeName ?? "" };
  const options = services.whole ?? services.options;
  const list = {
    options: byName ? [saved, ...options].filter(hasServiceName) : [],
    whole: null,
  };
  const named = byName ? namedPlaces(PLACE_KIND, ids, list) : null;
  useNextPages(services, byName && named === null);
  return { places, named, list };
}

function useWatchLine(props: LiveProps): string {
  const {
    session: { bot },
    binding,
    provider,
    line,
  } = props;
  const { paused, triggers, receiverChatId } = binding;
  const watching = provider === "pagerduty" && !paused;
  const { places, named, list } = useWatchedPlaces(props, watching);
  const descriptors = useBotTriggerDescriptorsQuery(bot, !watching);
  const receiver =
    receiverChatId === bot.botChatId ? null : (receiverChatId ?? null);
  const agent = useTaskAgentName(receiver);
  if (!watching) {
    return (
      triggerRowLine(provider, binding, {
        descriptor:
          descriptors.data?.providers.find(
            (entry) => entry.provider === provider,
          )?.bindingSchema ?? null,
        list,
        priorities: null,
      }) ?? line
    );
  }
  const events = triggers.some(({ kind }) => kind === "incident.triggered")
    ? "New incidents"
    : "Incident updates";
  const destination =
    receiver === null ? "appear here" : `go to ${agent ?? "another agent"}`;
  return `Watching ${watchedServices(places, named)}. ${events} ${destination}.`;
}

function LiveTrigger(props: LiveProps): ReactNode {
  const line = useWatchLine(props);
  const { session, binding, offer } = props;
  return drawRow(
    props,
    line,
    binding.paused,
    offer === "gone" ? null : (
      <WatchActions session={session} binding={binding} offer={offer} />
    ),
  );
}

function watchedServices(
  places: readonly string[] | null,
  named: readonly NamedPlace[] | null,
): string {
  if (places === null) return "all PagerDuty services";
  if (named !== null)
    return serviceNames.format(named.map(({ label }) => label));
  return places.length === 1
    ? "1 PagerDuty service"
    : `${places.length} PagerDuty services`;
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
