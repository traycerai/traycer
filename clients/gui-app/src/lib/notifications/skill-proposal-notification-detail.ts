import { parseKnownHostNotificationPayloadForKind } from "@traycer/protocol/host/notifications/payloads";
import type { HostNotificationKind } from "@traycer/protocol/host/notifications/host-notifications";

/**
 * A skill proposal row's own facts, read from its typed payload: what its
 * Accept and Refuse are sent against, and where it stood when the host last
 * wrote it.
 */
export type SkillProposalNotificationDetail = {
  readonly environmentId: string;
  readonly proposalId: string;
  readonly state: "pending" | "applied" | "refused" | "failed" | "withdrawn";
};

export function skillProposalNotificationDetail(
  kind: HostNotificationKind,
  payload: unknown,
): SkillProposalNotificationDetail | null {
  const known = parseKnownHostNotificationPayloadForKind(kind, payload);
  if (known === null || known.kind !== "skill_proposal") return null;
  return {
    environmentId: known.environmentId,
    proposalId: known.proposalId,
    state: known.state,
  };
}
