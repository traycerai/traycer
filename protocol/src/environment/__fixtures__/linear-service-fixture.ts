import type {
  ConnectorServiceActionSnapshot,
  EnvironmentConnectorSummary,
} from "../connector-installs";

export interface LinearState {
  /** The status of the install, which the bots' part reports too. */
  readonly status: "connected" | "awaiting_approval" | "disconnected";
  readonly reason: string | null;
  readonly wait: { readonly expiresAt: string; readonly mine: boolean } | null;
  /** Null where the bots' approval brings the tools too, so none are offered. */
  readonly tools: boolean | null;
  readonly toolsServerHidden?: true;
}

export const LINEAR_LINK_LATER = "2099-01-01T00:00:00.000Z";

export const LINEAR_CONNECTED: LinearState = {
  status: "connected",
  reason: null,
  wait: null,
  tools: true,
};

export const LINEAR_NO_TEAMS: LinearState = {
  ...LINEAR_CONNECTED,
  reason: "linear_no_teams",
};

export const LINEAR_ADMIN_NEEDED: LinearState = {
  status: "awaiting_approval",
  reason: "linear_admin_needed",
  wait: null,
  tools: false,
};

export const LINEAR_ASKED_MINE: LinearState = {
  ...LINEAR_ADMIN_NEEDED,
  wait: { expiresAt: LINEAR_LINK_LATER, mine: true },
};

export const LINEAR_ASKED_THEIRS: LinearState = {
  ...LINEAR_ADMIN_NEEDED,
  wait: { expiresAt: LINEAR_LINK_LATER, mine: false },
};

export const LINEAR_PERSON_ENDED: LinearState = {
  status: "disconnected",
  reason: "linear_person_ended",
  wait: null,
  tools: null,
};

export const LINEAR_REVOKED: LinearState = {
  status: "disconnected",
  reason: "credential_revoked",
  wait: null,
  tools: false,
};

/** Linear signed the team out. Its tools row still guards the next action. */
export const LINEAR_TEAM_REMOVED: LinearState = {
  ...LINEAR_REVOKED,
  tools: null,
  toolsServerHidden: true,
};

/** The app is gone from the workspace; the person's own approval stands. */
export const LINEAR_APP_REMOVED: LinearState = {
  ...LINEAR_REVOKED,
  tools: true,
};

export const LINEAR_SIGN_IN_REFUSED: LinearState = {
  ...LINEAR_REVOKED,
  reason: "sign_in_refused",
};

/** What differs between the apps that read Linear. */
export interface LinearReport {
  readonly environmentId: string;
  readonly tools: NonNullable<ConnectorServiceActionSnapshot["tools"]>;
  readonly install: NonNullable<ConnectorServiceActionSnapshot["install"]>;
}

function toolsPart(
  { tools }: LinearReport,
  state: LinearState["tools"],
): EnvironmentConnectorSummary["tools"] {
  if (state === null) return null;
  return state
    ? { status: "connected", serverId: tools.serverId }
    : { status: "disconnected", serverId: null };
}

/** Linear as the server reports it in `state`. */
export function linearService(
  report: LinearReport,
  state: LinearState,
): EnvironmentConnectorSummary {
  const { status, reason, wait, tools } = state;
  return {
    catalogueId: "linear",
    linear: { workspaceUrlKey: "acme", adminWait: wait },
    tools: toolsPart(report, tools),
    ...(state.toolsServerHidden && { toolsServerHidden: true as const }),
    events: {
      status,
      installs: [
        {
          id: report.install.installKey,
          environmentId: report.environmentId,
          provider: "linear",
          vendorAccountId: "workspace-1",
          vendorAccountLabel: "Acme",
          botAddress: null,
          status,
          statusReason: reason,
        },
      ],
    },
    actionSnapshot: {
      tools: tools || state.toolsServerHidden ? report.tools : null,
      install: report.install,
    },
  };
}
