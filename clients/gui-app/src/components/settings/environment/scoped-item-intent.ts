import {
  sameOwner,
  type EnvironmentVersion,
} from "@traycer/protocol/environment/directory";
import type { StatusRequest } from "@traycer/protocol/environment/environment-operations";
import type {
  ConnectorInventory,
  ConnectorScopeChange,
  ConnectorRetire,
  SettingPreviewRequest,
  SettingPreviewResult,
  SettingList,
  ShareScope,
} from "@traycer/protocol/environment/environment-settings";
import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";

export type Item = SettingList["items"][number];
export type Installation = ConnectorInventory["installations"][number];

export function itemScope(item: Item, environmentId: string): ShareScope {
  const scope = item.source?.scope;
  if (
    scope?.kind === "fixed" ||
    scope?.kind === "includingFuture" ||
    scope?.kind === "here"
  )
    return scope;
  return { kind: "here", environmentId };
}

// Fixed scope can hide other destinations. Only an explicit here source
// can be replaced without changing a sibling's value.
export function localValueAction(item: Item) {
  return item.state === "following" &&
    (!item.source || item.source.scope.kind === "here")
    ? "replace"
    : "onlyHere";
}

function sameVersion(a: EnvironmentVersion, b: EnvironmentVersion) {
  return (
    sameOwner(a.owner, b.owner) &&
    a.environmentId === b.environmentId &&
    a.generation === b.generation &&
    a.directoryRevision === b.directoryRevision &&
    a.accessRevision === b.accessRevision &&
    a.audienceRevision === b.audienceRevision &&
    a.rosterRevision === b.rosterRevision
  );
}

export function validateItemPreview(
  request: SettingPreviewRequest,
  result: SettingPreviewResult,
): void {
  const { operation: expected } = request;
  const {
    previewRef,
    preview: { operation, conflicts },
  } = result;
  if (request.action === "replace" && request.scope.kind === "here") {
    const { source, after } = result.preview;
    const id = expected.target.environmentId;
    if (
      source.scope.kind !== "here" ||
      source.scope.environmentId !== id ||
      after.some((row) => row.target.environmentId !== id)
    )
      throw new Error(SETTINGS_REFUSED_MESSAGE);
  }
  if (
    !previewRef ||
    result.preview.inverseOf !== (request.inverseOf ?? null) ||
    conflicts.length ||
    operation.operationId !== expected.operationId ||
    operation.fingerprint !== expected.fingerprint ||
    operation.actor.personId !== expected.actor.personId ||
    operation.actor.actingAs !== expected.actor.actingAs ||
    operation.actor.seatId !== expected.actor.seatId ||
    !sameVersion(operation.target, expected.target)
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
}

export function verifyInventory(
  inventory: ConnectorInventory,
  target: EnvironmentVersion,
) {
  if (
    !sameOwner(inventory.owner, target.owner) ||
    inventory.directoryRevision !== target.directoryRevision ||
    inventory.environmentId !== target.environmentId
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  return inventory;
}

export function connectorAddress(
  operation: StatusRequest,
  inventory: ConnectorInventory,
  row: Installation,
): ConnectorRetire {
  const { installationId, installationGeneration, scopeGeneration } = row;
  return {
    ...operation,
    owner: inventory.owner,
    expectedDirectoryRevision: inventory.directoryRevision,
    installationId,
    installationGeneration,
    scopeGeneration,
  };
}

export function connectorChange(
  operation: StatusRequest,
  inventory: ConnectorInventory,
  installationId: string,
  target: EnvironmentVersion,
): ConnectorScopeChange {
  const row = verifyInventory(inventory, target).installations.find(
    (item) => item.installationId === installationId,
  );
  const destination = row?.usedIn.find(
    (entry) => entry.environmentId === target.environmentId,
  );
  if (!row || !destination?.capabilities.includes("disconnectHere"))
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  const base = connectorAddress(operation, inventory, row);
  // Removing here only requires local disconnect rights. A fixed scope edit
  // would also require access to the installation's origin.
  return { ...base, kind: "exclude", target };
}
