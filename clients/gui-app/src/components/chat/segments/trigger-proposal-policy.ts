import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import type { ProposalConfirmation } from "./trigger-proposal-context";
import {
  connectorCatalogueProvider,
  connectorOffered,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  validateTriggerProposal,
  type ConnectorTriggerDescriptor,
  type ConnectorTriggerDescriptors,
} from "@traycer/protocol/environment/connector-trigger-descriptors";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import type { BotBindingsList } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { eventKindWords, rowProvider } from "./trigger-row-words";

export type ProposedAccount = ConnectorTriggerDescriptor["installs"][number];
export type ProposalView =
  | { readonly action: "none"; readonly status: string }
  | {
      readonly action: "manage";
      readonly status: string;
      readonly edited: boolean;
      readonly binding: BotBindingsList["bindings"][number];
    }
  | { readonly action: "connect"; readonly status: string | null }
  | {
      readonly action: "allow";
      readonly status: null;
      readonly accounts: readonly ProposedAccount[];
      readonly requireChoice: boolean;
    };

interface ProposalRead {
  readonly blockId: string;
  readonly proposal: TriggerProposalStamp;
  readonly list: BotBindingsList | undefined;
  readonly descriptors: ConnectorTriggerDescriptors | undefined;
  readonly confirmed: ProposalConfirmation | null;
  readonly duplicateId: string | null;
}

/** The bot set another trigger in this one's place. */
export const REPLACED = "Replaced";
export const NEW_PROPOSAL_NEEDED = "Ask the bot to propose this trigger again.";
export const SCOPE_UNAVAILABLE =
  "No longer available. Ask the bot to propose this trigger again.";

/**
 * A proposed event in its provider's words ("Comment naming the bot"), where
 * `descriptors` has them, else its kind spelled out. A card the person can
 * no longer act on asks for no descriptors.
 */
export function proposedEventLabel(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
  descriptors: ConnectorTriggerDescriptors | undefined,
): string {
  const { catalogueId, eventKind } = proposal;
  const provider = connectorCatalogueProvider(catalogueId);
  const event = descriptors?.providers
    .find((row) => row.provider === provider)
    ?.bindingSchema.triggers.find((trigger) => trigger.kind === eventKind);
  if (event !== undefined) return event.label;
  return eventKindWords(eventKind);
}

/** Whether a person paused this trigger, and the bot asks to turn it on again. */
export function resumesTrigger(
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp,
): boolean {
  return "heldBecause" in proposal && proposal.heldBecause === "paused";
}

const unavailable: ProposalView = { action: "none", status: "Unavailable" };

/** The card expands "Disconnected" into directions to reconnect in Settings. */
function disconnectedTriggerStatus(catalogueId: string): string {
  return connectorOffered(catalogueId) ? "Disconnected" : "Not connected";
}

export function triggerProposalView(input: ProposalRead): ProposalView {
  const { list } = input;
  const decision = list?.proposalDecision;
  if (list === undefined || decision === undefined) return unavailable;
  switch (decision.state) {
    case "bound":
      return triggerView(input, list, decision);
    case "removed":
      if (decision.edited !== undefined)
        return triggerView(input, list, decision.edited);
      return {
        action: "none",
        status: decision.replaced === true ? REPLACED : "Removed",
      };
    case "disconnected":
      return {
        action: "none",
        status: disconnectedTriggerStatus(input.proposal.catalogueId),
      };
    case "unseen":
      return unseenView(input);
  }
}

function triggerView(
  input: ProposalRead,
  list: BotBindingsList,
  { bindingId, createdAt }: { bindingId: string; createdAt: string },
): ProposalView {
  const matches = list.bindings.filter((row) => row.id === bindingId);
  const binding = matches[0];
  if (matches.length !== 1 || binding.createdAt !== createdAt)
    return unavailable;
  const { proposal, descriptors, blockId } = input;
  const changed = list.proposalDecision?.state === "removed";
  // Adding an event keeps the receipt bound as long as the original event
  // still matches. A duplicate can point at somebody else's existing rule.
  const edited =
    rowProvider(proposal.catalogueId) === null &&
    (changed || (binding.originRef === blockId && binding.triggers.length > 1));
  if (
    edited &&
    changed &&
    // GitHub and Jira can still route an installed rule through an
    // account other than the one offered for new triggers.
    binding.provider !== "github" &&
    binding.provider !== "jira" &&
    !serviceUnread(descriptors, binding.provider)
  ) {
    const service = descriptors?.providers.find(
      ({ provider }) => provider === binding.provider,
    );
    if (
      service &&
      !service.installs.some(
        ({ installKey }) => installKey === binding.installKey,
      )
    )
      return {
        action: "none",
        status: disconnectedTriggerStatus(input.proposal.catalogueId),
      };
  }
  return {
    action: "manage",
    status: boundStatus(input, binding),
    binding,
    edited,
  };
}

function boundStatus(
  { proposal, blockId, duplicateId }: ProposalRead,
  binding: BotBindingsList["bindings"][number],
): string {
  if (binding.paused) return "Paused";
  if (resumesTrigger(proposal)) return "Trigger resumed";
  // A duplicate can have a manual origin or a different proposalRef.
  const duplicate =
    binding.id === duplicateId ||
    binding.origin === "manual" ||
    (binding.originRef !== null &&
      binding.originRef !== undefined &&
      binding.originRef !== blockId);
  return duplicate ? "Already added" : "Trigger added";
}

function withoutInstall(catalogueId: string): ProposalView {
  return connectorOffered(catalogueId)
    ? { action: "connect", status: null }
    : unavailable;
}

function unseenView({
  proposal,
  descriptors,
  confirmed,
}: ProposalRead): ProposalView {
  if (descriptors === undefined) return unavailable;
  const provider = connectorCatalogueProvider(proposal.catalogueId);
  const live = descriptors.providers.find(
    (entry) =>
      entry.provider === provider &&
      !serviceUnread(descriptors, entry.provider),
  );
  if (
    !live ||
    typeof validateTriggerProposal(proposal, descriptors) === "string"
  )
    return unavailable;
  if (live.installs.length === 0 && provider !== "github")
    return withoutInstall(proposal.catalogueId);
  const snapshot = proposal.installSnapshot;
  if (confirmed?.installKey === null)
    return { action: "connect", status: "Connection changed" };

  // A disconnected proposal needs its own Settings round trip even if the
  // service was connected in another window. A connected proposal can
  // never be redirected to a replacement installation.
  const connectedHere = new Set(
    confirmed === null ? [] : [confirmed.installKey],
  );
  const eligible =
    snapshot.state === "connected"
      ? new Set(snapshot.installKeys)
      : connectedHere;
  const chosen = confirmed?.github;
  const accounts = live.installs.filter(
    (row) =>
      eligible.has(row.installKey) &&
      (!chosen || row.installKey === chosen.installKey),
  );
  if (accounts.length > 0)
    return {
      action: "allow",
      status: null,
      accounts,
      requireChoice: needsAccountChoice(
        Boolean(chosen),
        eligible.size,
        live.installs.length,
      ),
    };
  if (
    snapshot.state === "connected" &&
    live.installs.some((row) => connectedHere.has(row.installKey))
  ) {
    return { action: "none", status: NEW_PROPOSAL_NEEDED };
  }
  return {
    action: "connect",
    status:
      snapshot.state === "connected" || confirmed !== null
        ? "Connection changed"
        : null,
  };
}

function needsAccountChoice(
  chosen: boolean,
  eligible: number,
  offered: number,
) {
  return !chosen && (eligible > 1 || offered > 1);
}
