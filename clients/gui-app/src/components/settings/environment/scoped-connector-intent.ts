import { operationOutcomeSchema } from "@traycer/protocol/environment/operation-codecs";
import type {
  ConnectorSetup,
  ConnectorRetire,
} from "@traycer/protocol/environment/environment-settings";
import { scopedAuthn } from "@/hooks/environment/scoped-authn";
import type { ItemContext } from "./scoped-items";
import type { EnvironmentVersion } from "@traycer/protocol/environment/directory";
import type { StatusRequest } from "@traycer/protocol/environment/environment-operations";
import type {
  ConnectorInventory,
  ConnectorScopeChange,
  ConnectorSetupStart,
} from "@traycer/protocol/environment/environment-settings";
import { connectorReturnProviderSchema } from "@traycer/protocol/environment/connector-returns";
import {
  environmentPath,
  EnvironmentCloudError,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  connectorAddress,
  verifyInventory,
  type Installation,
} from "./scoped-item-intent";

export function canReceive(inventory: ConnectorInventory, id: string) {
  return inventory.destinations.some(
    (home) =>
      home.environmentId === id && home.capabilities.includes("shareInto"),
  );
}

export function canAddHere(
  inventory: ConnectorInventory,
  row: Installation,
  id: string,
) {
  if (
    row.available !== false ||
    !canReceive(inventory, id) ||
    row.usedIn.some((home) => home.environmentId === id)
  )
    return false;
  if (row.scope === "includingFuture")
    return row.excluded.some((home) => home.environmentId === id);
  return row.capabilities.includes("shareFrom");
}

export function addConnectorHere(
  operation: StatusRequest,
  inventory: ConnectorInventory,
  installationId: string,
  target: EnvironmentVersion,
): ConnectorScopeChange {
  const row = verifyInventory(inventory, target).installations.find(
    (entry) => entry.installationId === installationId,
  );
  if (!row || !canAddHere(inventory, row, target.environmentId))
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  const address = connectorAddress(operation, inventory, row);
  return row.scope === "includingFuture"
    ? { ...address, kind: "restore", target }
    : { ...address, kind: "fixed", add: [target.environmentId], remove: [] };
}

// Keep the operation tied to one press. Reads, callbacks and other
// environments use the original transport without the setup header.
export function setupHeaders(
  cloud: EnvironmentCloud,
  start: ConnectorSetupStart,
): EnvironmentCloud {
  const base = cloud.authnBaseUrl.endsWith("/")
    ? cloud.authnBaseUrl
    : cloud.authnBaseUrl + "/";
  const path = new URL(environmentPath(start.environmentId) + "/", base).href;
  const endpoints = new Set([path + "mcp-servers", path + "mcp-servers/check"]);
  endpoints.add(path + "connector-installs/github/accounts/connect");
  for (const provider of connectorReturnProviderSchema.options) {
    const prefix = path + "connector-returns/" + provider + "/";
    endpoints.add(prefix + "prepare");
    endpoints.add(prefix + "start");
  }
  return {
    ...cloud,
    transport(request) {
      if (request.method !== "POST" || !endpoints.has(request.url))
        return cloud.transport(request);
      return cloud.transport({
        ...request,
        headers: {
          ...request.headers,
          "X-Traycer-Connector-Setup": start.operationId,
        },
      });
    },
  };
}

export function connectorPath(owner: ConnectorInventory["owner"]) {
  return owner.kind === "personal"
    ? "api/v3/connectors"
    : "api/v3/teams/" + encodeURIComponent(owner.teamId) + "/connectors";
}

export function singleEnvironment(
  inventory: ConnectorInventory,
  provider: string,
) {
  const place = inventory.destinations.find(
    (entry) => entry.environmentId === inventory.environmentId,
  );
  return (
    place?.singleTargetProviders?.includes(provider) ??
    (provider === "github" || provider === "teams")
  );
}

export function definitiveRefusal(error: unknown) {
  return (
    error instanceof EnvironmentCloudError &&
    (error.kind === "invalid" ||
      error.kind === "forbidden" ||
      error.kind === "unauthorized" ||
      error.kind === "refused")
  );
}

// A status read may only lead to replaying the original request. A missing
// receipt is not evidence that a changed request can replace it.
export async function retryConnectorOperation<
  T extends ConnectorSetup | ConnectorRetire,
>(
  cloud: EnvironmentCloud,
  ctx: ItemContext,
  previous: T | null,
  next: T,
): Promise<T> {
  if (!previous) return next;
  const { actor, operationId, fingerprint } = previous;
  const status = await scopedAuthn(cloud, ctx.identity, {
    method: "scoped.operation.status",
    path: "api/v3/environments/operations/status",
    payload: { actor, operationId, fingerprint },
    schema: operationOutcomeSchema,
  }).catch((error: unknown) => {
    if (error instanceof EnvironmentCloudError && error.kind === "invalid")
      return null;
    throw error;
  });
  if (status && status.operationId !== operationId)
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  if (status?.kind === "confirmedNotApplied") return next;
  if (
    (status && status.kind !== "applied") ||
    JSON.stringify({ ...next, operationId, fingerprint }) !==
      JSON.stringify(previous)
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  return previous;
}
