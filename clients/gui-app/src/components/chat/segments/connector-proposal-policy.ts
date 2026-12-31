import {
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
  connectorCatalogueName as catalogueName,
  connectorOffered,
} from "@traycer/protocol/environment/connector-catalogue";
import {
  connectorServiceConnection,
  type EnvironmentConnectorSummary,
  type GithubConnectorAccount,
  type GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { ConnectorProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import {
  linearNeed,
  type LinearNeed,
} from "@traycer/protocol/environment/linear-standing";
import {
  connectorApprovalEnded,
  connectorLost,
  connectorApprovalWait,
  type ConnectorApprovalWait,
} from "@/components/settings/environment/connector-approval";
import { wantsSharedConnection } from "@/components/settings/environment/connector-selection";

/**
 * The chat an injected answer is about. `ownerUserId` stays null: this card
 * does not infer an environment from a person, a bot, or a task grouping.
 * Production passes no resolver and reads the computer the chat is on.
 */
export interface ProposalEnvironmentQuery {
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerUserId: string | null;
}

export type ProposalEnvironmentAnswer =
  | { readonly kind: "environment"; readonly environmentId: string }
  | { readonly kind: "unavailable" };

/** An answer a test or a caller already holds. Production does not pass one. */
export interface ProposalEnvironmentResolver {
  resolve(query: ProposalEnvironmentQuery): Promise<ProposalEnvironmentAnswer>;
}

export type ProposalEnvironmentRead =
  | { readonly kind: "pending" }
  | ProposalEnvironmentAnswer;

export type ProposalServicesRead =
  | { readonly kind: "idle" }
  | { readonly kind: "pending" }
  | { readonly kind: "closed" }
  | {
      readonly kind: "success";
      /** The viewer's connector-services list. An omitted id is not a row. */
      readonly connectors: readonly EnvironmentConnectorSummary[];
      /** When it was read. */
      readonly readAt: number;
    };

/** What Linear waits for in Linear itself, where no Connect helps. */
export type LinearCardNeed = Extract<
  LinearNeed,
  { readonly kind: "admin" | "teams" }
>;

export type ProposalCardView =
  | { readonly kind: "hidden" }
  | { readonly kind: "connected"; readonly name: string }
  | {
      readonly kind: "connect";
      readonly name: string;
      readonly connectEnabled: boolean;
      /** A part of the service is connected already. */
      readonly reconnect: boolean;
      /** It is connected, and is to be connected again to add notes. */
      readonly forNotes: boolean;
      /** The service's own admin has to approve it first. */
      readonly approval: ConnectorApprovalWait | null;
    }
  | {
      readonly kind: "linear";
      readonly name: string;
      readonly need: LinearCardNeed;
    }
  | { readonly kind: "dismiss-only"; readonly name: string };

/** The display name for a connector that can be proposed for an environment. */
export function connectorCatalogueName(catalogueId: string): string | null {
  const service = CONNECTOR_SERVICE_ONLY_CATALOGUE.find(
    (entry) => entry.id === catalogueId,
  );
  return service?.connectScope === "bot" ? null : catalogueName(catalogueId);
}

/** An approval that ended is asked for again with Connect, so it is none. */
function linearCardNeed(
  entry: EnvironmentConnectorSummary,
  readAt: number,
): LinearCardNeed | null {
  const need = linearNeed(entry, readAt);
  return need?.kind === "approval" ? null : need;
}

/** The connected account of `owner`, whichever way its name is cased. */
export function connectedGithubAccount(
  { github }: GithubConnectorSummary,
  owner: string,
): GithubConnectorAccount | null {
  return (
    github.accounts.find(
      ({ status, accountLogin }) =>
        status === "connected" &&
        accountLogin?.toLowerCase() === owner.toLowerCase(),
    ) ?? null
  );
}

/** Bots that are in Jira by themselves need its tools alone. */
function isConnected(entry: EnvironmentConnectorSummary): boolean {
  return (
    connectorServiceConnection(entry) === "connected" ||
    (entry.tools?.status === "connected" && !wantsSharedConnection(entry))
  );
}

/** Whether the service works for what the card asks for. */
function worksFor(
  entry: EnvironmentConnectorSummary,
  githubOwner: string | null,
): boolean {
  return (
    isConnected(entry) &&
    !connectorApprovalEnded(entry) &&
    (githubOwner === null ||
      !("github" in entry) ||
      connectedGithubAccount(entry, githubOwner) !== null)
  );
}

/**
 * Whether a connected service still may not do what the proposal is for. A
 * server that doesn't say so asks nobody to connect again.
 */
function lacksNotes(
  entry: EnvironmentConnectorSummary,
  purpose: ConnectorProposalStamp["purpose"],
): boolean {
  return (
    purpose === "notes" &&
    entry.events?.installs.some(
      (install) =>
        install.status === "connected" && install.addsNotes === false,
    ) === true
  );
}

/**
 * What the card shows. The stamp's reason is not an input. A missing
 * catalogue name, a dismissal, or a successful list that omits the id
 * draws nothing. Until an environment and a successful list agree, the
 * card keeps the name and dismiss and offers neither Connect nor Connected.
 */
export function proposalCardView(input: {
  readonly catalogueId: string;
  readonly purpose: ConnectorProposalStamp["purpose"];
  readonly dismissed: boolean;
  /** The GitHub account the card needs. Null: any connection will do. */
  readonly githubOwner: string | null;
  readonly environment: ProposalEnvironmentRead;
  readonly services: ProposalServicesRead;
  readonly connectReady: boolean;
}): ProposalCardView {
  const name = connectorCatalogueName(input.catalogueId);
  if (name === null || input.dismissed) return { kind: "hidden" };
  if (input.environment.kind !== "environment") {
    return { kind: "dismiss-only", name };
  }
  if (input.services.kind !== "success") {
    return { kind: "dismiss-only", name };
  }
  const entry = input.services.connectors.find(
    (connector) => connector.catalogueId === input.catalogueId,
  );
  if (entry === undefined || (entry.tools === null && entry.events === null)) {
    return { kind: "hidden" };
  }
  if (entry.catalogueId === "github" && !("github" in entry)) {
    return { kind: "dismiss-only", name };
  }
  const need = linearCardNeed(entry, input.services.readAt);
  if (need !== null) return { kind: "linear", name, need };
  return serviceCardView(entry, name, input);
}

function serviceCardView(
  entry: EnvironmentConnectorSummary,
  name: string,
  input: {
    readonly githubOwner: string | null;
    readonly purpose: ConnectorProposalStamp["purpose"];
    readonly connectReady: boolean;
  },
): ProposalCardView {
  const connection = connectorServiceConnection(entry);
  if (
    connection === "not_connected" &&
    !connectorOffered(entry.catalogueId) &&
    !connectorLost(entry)
  )
    return { kind: "hidden" };
  const connected = worksFor(entry, input.githubOwner);
  const forNotes = connected && lacksNotes(entry, input.purpose);
  if (connected && !forNotes) return { kind: "connected", name };
  const approval = connectorApprovalWait(entry);
  return {
    kind: "connect",
    name,
    connectEnabled: input.connectReady,
    // A request that waits is not an account that was connected.
    reconnect:
      connectorApprovalEnded(entry) ||
      (!("github" in entry) &&
        approval === null &&
        connection === "partly_connected"),
    forNotes,
    approval,
  };
}
