import type { SandboxPendingRequestProjectionRow } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  isTerminalSecretRequestDecision,
  type SecretsNotificationDetail,
} from "@/lib/notifications/secrets-notification-detail";
import type { SecretRequestPermittedAction } from "@/lib/sandboxes/secret-request-view-model";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type { SecretEnvironmentAccessVerdict } from "@/stores/notifications/secret-grant-requests-store";

/** Server-authorized actions that still need a person in Needs you / Attention. */
const INBOX_ATTENTION_ACTIONS: ReadonlySet<SecretRequestPermittedAction> =
  new Set([
    "create-and-link",
    "review-managed",
    "choose",
    "allow-linked",
    "bind-existing",
  ]);

export function permittedActionsWarrantInboxAttention(
  actions: readonly SecretRequestPermittedAction[],
): boolean {
  return actions.some((action) => INBOX_ATTENTION_ACTIONS.has(action));
}

export function projectionRowWarrantsInboxAttention(
  row: SandboxPendingRequestProjectionRow,
  now: number,
): boolean {
  if (row.expiresAt <= now) {
    return false;
  }
  return permittedActionsWarrantInboxAttention(row.permittedActions);
}

export interface SecretGrantInboxGatingContext {
  readonly environmentAccessById: Readonly<
    Record<string, SecretEnvironmentAccessVerdict>
  >;
  readonly projectedActionsByKey: ReadonlyMap<
    string,
    readonly SecretRequestPermittedAction[]
  >;
}

export function secretGrantInboxGatingKey(
  environmentId: string,
  requestId: string,
): string {
  return `${environmentId}:${requestId}`;
}

function grantRequestDetailOf(
  row: MergedNotificationRow,
): SecretsNotificationDetail | null {
  return row.secrets ?? null;
}

/**
 * Whether a merged `secret.grant.requested` row should occupy Attention / Needs you.
 *
 * Mixed-version: host/cloud notifications stay actionable until a decision-authorized
 * environment projection is known; once loaded, the projection list and
 * `permittedActions` are authoritative for deciders (stale / already-covered rows drop).
 */
export function secretGrantRowWarrantsInboxAttention(
  row: MergedNotificationRow,
  context: SecretGrantInboxGatingContext,
): boolean {
  if (row.hostKind !== "secret.grant.requested") {
    return true;
  }
  const detail = grantRequestDetailOf(row);
  if (detail === null) {
    return false;
  }
  if (row.resolvedAt !== null) {
    return false;
  }
  if (isTerminalSecretRequestDecision(detail.decision)) {
    return false;
  }
  if (detail.canDecide === false) {
    return false;
  }

  const environmentId = detail.environmentId;
  const requestId = detail.requestId;
  if (environmentId === null) {
    return true;
  }

  if (!Object.hasOwn(context.environmentAccessById, environmentId)) {
    return true;
  }
  const verdict = context.environmentAccessById[environmentId];
  if (verdict !== "decider") {
    return false;
  }

  const actions = context.projectedActionsByKey.get(
    secretGrantInboxGatingKey(environmentId, requestId),
  );
  if (actions === undefined) {
    return false;
  }
  return permittedActionsWarrantInboxAttention(actions);
}

export function buildProjectedActionsByKey(
  pending: ReadonlyArray<{
    readonly environmentId: string;
    readonly detail: { readonly requestId: string };
    readonly permittedActions: readonly SecretRequestPermittedAction[];
  }>,
): ReadonlyMap<string, readonly SecretRequestPermittedAction[]> {
  const map = new Map<string, readonly SecretRequestPermittedAction[]>();
  for (const item of pending) {
    map.set(
      secretGrantInboxGatingKey(item.environmentId, item.detail.requestId),
      item.permittedActions,
    );
  }
  return map;
}
