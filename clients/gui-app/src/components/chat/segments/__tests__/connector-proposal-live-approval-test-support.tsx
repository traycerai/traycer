import { vi, type Mock } from "vitest";
import {
  SENTRY_APPROVAL_ENDED,
  type ConnectorApproval,
  type EnvironmentConnectorSummary,
  type SentryWaitingReason,
} from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { sentryServiceRow } from "@/components/settings/environment/__tests__/environment-connectors-plain-row-support";
import { EMPTY_ACTION_SNAPSHOT } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  DIRECTORY_URL,
  installOwnEnvironmentTransport,
  jsonResponse,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import type { UnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
import {
  ENVIRONMENT_ID,
  environmentAnswer,
  harness,
  renderLive,
  servicesAnswer,
  type LiveRender,
} from "./connector-proposal-live-test-support";

/** The environment's own name; Sentry's organization is called "Acme". */
export const TEAM_LABEL = "Acme Team";
export const APPROVAL_LINK = `https://platform.example.test/sentry/approve/${"a".repeat(43)}`;

export type TeamRole = "editor" | "viewer";

/**
 * Whose chat the card is in: the person's own, a team bot's they may write in,
 * one the window's computer holds as another's, or one they only read.
 */
export type TeamChat = "own" | "team" | "foreign" | "read";

export function teamDirectory(role: TeamRole): EnvironmentListResponseV11 {
  return {
    environments: [
      {
        environmentId: ENVIRONMENT_ID,
        ownerKind: "organization",
        ownerId: "team-1",
        roomId: "room-team",
        label: TEAM_LABEL,
        effectiveRole: role,
        kind: "team",
        hostCount: 1,
        providerHandle: "acme",
      },
    ],
  };
}

export function approvalFor(
  reason: SentryWaitingReason,
  yours: boolean,
): ConnectorApproval {
  const offsetMs = reason === "sentry_admin_requested" ? 60_000 : -60_000;
  return {
    url: reason === "sentry_admin_requested" ? APPROVAL_LINK : null,
    endsAt:
      reason === "sentry_admin_approved"
        ? null
        : new Date(Date.now() + offsetMs).toISOString(),
    yours,
  };
}

/** Sentry's row while its admin has a say; `approval` goes to people who may change connectors. */
export function sentryWaiting(
  reason: SentryWaitingReason,
  approval: ConnectorApproval | null,
): EnvironmentConnectorSummary {
  return sentryServiceRow({
    status: "awaiting_approval",
    statusReason: reason,
    approval,
    tools: null,
  });
}

/** Sentry's row once connected, with only the approval that names its bots gone. */
export const SENTRY_APPROVAL_GONE = sentryServiceRow({
  status: "connected",
  statusReason: SENTRY_APPROVAL_ENDED,
  approval: null,
  tools: null,
});

export const SENTRY_CONNECTED = sentryServiceRow({
  status: "connected",
  statusReason: null,
  approval: null,
  tools: null,
});

/** Sentry as a person finds it before anyone connected it. */
export const SENTRY_UNCONNECTED: EnvironmentConnectorSummary = {
  catalogueId: "sentry",
  tools: null,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: EMPTY_ACTION_SNAPSHOT,
};

/** The read that answers with Sentry's row. */
export function sentryRead(row: EnvironmentConnectorSummary): () => Response {
  return () => jsonResponse(200, { connectors: [row] });
}

export interface TeamCardWorld {
  readonly live: LiveRender;
  readonly connect: Mock<UnifiedConnectorConnect>;
  /** What the next read of the connectors answers. */
  show(next: () => Response): void;
  /** Every later read of the environments fails, until they are served again. */
  failEnvironments(): void;
  serveEnvironments(): void;
  cancels(): number;
}

/**
 * A chat card for `catalogueId` as `role` sees the environment, over a read
 * that answers `first`. Cancelling the request answers `cancel`.
 */
export function mountTeamCard(input: {
  readonly catalogueId: string;
  readonly role: TeamRole;
  readonly chat?: TeamChat;
  /** The chat's computer has no way to dismiss a proposal. */
  readonly noDismiss?: boolean;
  /** The environments, and so the person's right, aren't read until then. */
  readonly untilRight?: Promise<void>;
  readonly first: () => Response;
  readonly cancel: () => Response | Promise<Response>;
}): TeamCardWorld {
  let read = input.first;
  let cancels = 0;
  let environmentsDown = false;
  const directory = teamDirectory(input.role);
  const environmentPath = `/api/v3/environments/${ENVIRONMENT_ID}`;
  harness.transport?.restore();
  harness.transport = installOwnEnvironmentTransport((request) => {
    const { pathname } = request.url;
    if (request.url.toString() === DIRECTORY_URL) {
      const answer = () =>
        environmentsDown ? jsonResponse(503, {}) : jsonResponse(200, directory);
      return input.untilRight === undefined
        ? answer()
        : input.untilRight.then(answer);
    }
    if (
      request.method === "POST" &&
      pathname === `${environmentPath}/connector-installs/sentry/request/cancel`
    ) {
      cancels += 1;
      return input.cancel();
    }
    if (request.method === "GET" && pathname === `${environmentPath}/members`) {
      return jsonResponse(200, { viewer: { effectiveRole: input.role } });
    }
    if (request.method === "GET" && pathname === `${environmentPath}/hosts`) {
      return jsonResponse(200, { hosts: [] });
    }
    return servicesAnswer(request);
  }, directory);
  harness.servicesRoute = () => read();
  const connect = vi.fn<UnifiedConnectorConnect>();
  const chat = input.chat ?? "own";
  const live = renderLive({
    environmentResolver: environmentAnswer(ENVIRONMENT_ID),
    connect,
    dismiss: input.noDismiss === true ? undefined : vi.fn(),
    catalogueId: input.catalogueId,
    canEdit: chat === "own",
    canWrite: true,
    canDismissConnect: chat === "own" || chat === "foreign",
    viewer: chat === "read",
  });
  return {
    live,
    connect,
    show: (next) => {
      read = next;
    },
    failEnvironments: () => {
      environmentsDown = true;
    },
    serveEnvironments: () => {
      environmentsDown = false;
    },
    cancels: () => cancels,
  };
}
