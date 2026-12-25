import {
  LINEAR_ADMIN_NEEDED,
  LINEAR_NO_TEAMS,
  LINEAR_PERSON_ENDED,
  type EnvironmentConnectorSummary,
} from "./connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "./connector-list";

/** What Linear waits for, each with the workspace it is about. */
export type LinearNeed =
  /** An admin's approval. `asked` while a link that somebody copied for one is good. */
  | {
      readonly kind: "admin";
      readonly workspace: string | null;
      readonly asked: { readonly mine: boolean } | null;
    }
  /** The approval ended in Linear. Reconnect asks for it again. */
  | { readonly kind: "approval"; readonly workspace: string | null }
  /** It is connected and may read no Linear team yet. */
  | {
      readonly kind: "teams";
      readonly workspace: string | null;
      /** Null while the workspace's address isn't known. */
      readonly url: string | null;
    };

/**
 * What Linear's connection waits for, null where its parts alone say how it
 * stands. An ended approval leaves both parts disconnected, or both looking
 * connected, so a list asks this first. `readAt` is when the service was read.
 */
export function linearNeed(
  service: EnvironmentConnectorSummary | undefined,
  readAt: number,
): LinearNeed | null {
  if (service?.catalogueId !== "linear") return null;
  const install = service.events?.installs[0];
  if (install === undefined) return null;
  const { status, statusReason } = install;
  const workspace = install.vendorAccountLabel;
  if (status === "awaiting_approval" && statusReason === LINEAR_ADMIN_NEEDED) {
    const wait = service.linear?.adminWait ?? null;
    return {
      kind: "admin",
      workspace,
      asked:
        wait !== null && Date.parse(wait.expiresAt) > readAt
          ? { mine: wait.mine }
          : null,
    };
  }
  if (status === "connected" && statusReason === LINEAR_NO_TEAMS) {
    const key = service.linear?.workspaceUrlKey ?? null;
    return {
      kind: "teams",
      workspace,
      url:
        key === null ? null : `https://linear.app/${encodeURIComponent(key)}`,
    };
  }
  return approvalEnded(status, statusReason)
    ? { kind: "approval", workspace }
    : null;
}

function approvalEnded(status: string, reason: string | null): boolean {
  if (status === "connected") return reason === LINEAR_PERSON_ENDED;
  return (
    status === "disconnected" &&
    (reason === "credential_revoked" || reason === "sign_in_refused")
  );
}

/** The need as a row says it. A Personal's agents work while its bots wait. */
export function linearNeedLine(need: LinearNeed, personal: boolean): string {
  const { workspace } = need;
  switch (need.kind) {
    case "admin":
      if (need.asked !== null) return COPY.waitingForLinearAdmin(workspace);
      return personal
        ? COPY.botsNeedLinearAdmin(workspace)
        : COPY.needsLinearAdmin(workspace);
    case "approval":
      return COPY.needsApprovalAgain(workspace);
    case "teams":
      return COPY.noLinearTeams(workspace);
  }
}
