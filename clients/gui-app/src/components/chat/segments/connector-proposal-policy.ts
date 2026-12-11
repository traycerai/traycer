import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";

/**
 * The chat the card is drawn in. `ownerUserId` stays null: this card does
 * not infer an environment from a person, a bot, or a task grouping.
 */
export interface ProposalEnvironmentQuery {
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerUserId: string | null;
}

export type ProposalEnvironmentAnswer =
  | { readonly kind: "environment"; readonly environmentId: string }
  | { readonly kind: "unavailable" };

/** The only production answer until a live task-to-environment resolver exists. */
export interface ProposalEnvironmentResolver {
  resolve(query: ProposalEnvironmentQuery): Promise<ProposalEnvironmentAnswer>;
}

export const closedProposalEnvironmentResolver: ProposalEnvironmentResolver = {
  resolve(query: ProposalEnvironmentQuery): Promise<ProposalEnvironmentAnswer> {
    void query;
    return Promise.resolve({ kind: "unavailable" });
  },
};

export type ProposalEnvironmentRead =
  | { readonly kind: "pending" }
  | ProposalEnvironmentAnswer;

/** One offered part of a connector. Anything other than `connected` is not connected. */
export interface ProposalConnectorPart {
  readonly status: string;
}

/** A row from the viewer's connector-services list. An omitted id is not a row. */
export interface ProposalListedConnector {
  readonly catalogueId: string;
  readonly tools: ProposalConnectorPart | null;
  readonly events: ProposalConnectorPart | null;
}

export type ProposalServicesRead =
  | { readonly kind: "idle" }
  | { readonly kind: "pending" }
  | { readonly kind: "closed" }
  | {
      readonly kind: "success";
      readonly connectors: readonly ProposalListedConnector[];
    };

export type ProposalCardView =
  | { readonly kind: "hidden" }
  | { readonly kind: "connected"; readonly name: string }
  | {
      readonly kind: "connect";
      readonly name: string;
      readonly connectEnabled: boolean;
    }
  | { readonly kind: "dismiss-only"; readonly name: string };

/** The catalogue's display name. An id the catalogue does not list has none. */
export function connectorCatalogueName(catalogueId: string): string | null {
  for (const entry of CONNECTOR_CATALOGUE) {
    if (entry.id === catalogueId) return entry.name;
  }
  return null;
}

function offeredConnectorConnected(entry: ProposalListedConnector): boolean {
  if (entry.tools === null && entry.events === null) return false;
  const toolsConnected =
    entry.tools === null || entry.tools.status === "connected";
  const eventsConnected =
    entry.events === null || entry.events.status === "connected";
  return toolsConnected && eventsConnected;
}

/**
 * What the card shows. The stamp's reason is not an input. A missing
 * catalogue name, a dismissal, or a successful list that omits the id
 * draws nothing. Until an environment and a successful list agree, the
 * card keeps the name and dismiss and offers neither Connect nor Connected.
 */
export function proposalCardView(input: {
  readonly catalogueId: string;
  readonly dismissed: boolean;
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
  if (offeredConnectorConnected(entry)) return { kind: "connected", name };
  return {
    kind: "connect",
    name,
    connectEnabled: input.connectReady,
  };
}
