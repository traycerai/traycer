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
      /** Linear's page of the workspace's apps. Null while its address isn't known. */
      readonly url: string | null;
    };

/**
 * What Linear's connection waits for, null where its parts alone say how it
 * stands. An ended approval leaves both parts disconnected, as if Linear were
 * never there, so a list asks this first. `readAt` is when the service was read.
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
    const url = linearWorkspaceUrl(service);
    return {
      kind: "teams",
      workspace,
      url: url === null ? null : `${url}/settings/applications`,
    };
  }
  return approvalEnded(status, statusReason)
    ? { kind: "approval", workspace }
    : null;
}

/** The workspace in Linear. Null while its address isn't known. */
export function linearWorkspaceUrl(
  service: EnvironmentConnectorSummary | undefined,
): string | null {
  if (service?.catalogueId !== "linear") return null;
  const key = service.linear?.workspaceUrlKey ?? null;
  return key === null ? null : `https://linear.app/${encodeURIComponent(key)}`;
}

function approvalEnded(status: string, reason: string | null): boolean {
  return (
    reason === LINEAR_PERSON_ENDED ||
    (status === "disconnected" &&
      (reason === "credential_revoked" || reason === "sign_in_refused"))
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

/**
 * What Disconnect asks for Linear. It ends the tools of every agent too, so it
 * names the bots and speaks of the others. `team` is null in a Personal, and
 * `bots` where they couldn't be read.
 */
export function linearDisconnectQuestion(
  team: string | null,
  bots: readonly { readonly title: string }[] | null,
): { readonly title: string; readonly reach: string } {
  const names = (bots ?? []).map((bot) => bot.title).join(", ");
  const whose = team === null ? "your" : "the team’s";
  const all = team === null ? "Your agents" : "The team’s agents";
  return {
    title:
      team === null ? "Disconnect Linear?" : `Disconnect Linear for ${team}?`,
    reach: `${names === "" ? all : `${names} and ${whose} other agents`} stop working with Linear.`,
  };
}
