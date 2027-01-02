import type { SchemaVersion } from "../framework/index";
import { negotiatedVersionMeetsRequirement } from "../host-transport/remote/rpc-types";
import { sameOwner } from "./directory";
import type {
  DirectoryPage,
  EnvironmentActor,
  EnvironmentBinding,
  EnvironmentCapability,
} from "./multi-environment";
import type {
  OperationOutcome,
  Owner,
  TaskHome,
} from "./environment-operations";
import type { ScopedMethod } from "./scoped-methods";

export type { ScopedMethod } from "./scoped-methods";

// Call on the current connection before encoding, including queue replay and
// the first frame of a stream. No alternate major proves this method's floor.
export function dispatchScoped<T>(
  method: ScopedMethod,
  negotiated: ReadonlyMap<string, SchemaVersion>,
  operationId: string,
  send: () => T,
): T | Extract<OperationOutcome, { kind: "upgradeRequired" }> {
  const version = { major: 1, minor: 0 };
  const served = negotiated.get(method);
  if (
    !negotiatedVersionMeetsRequirement(served, { method, version }) ||
    !Number.isSafeInteger(served?.minor)
  ) {
    return {
      kind: "upgradeRequired",
      operationId,
      capability: method,
      minimumVersion: `${version.major}.${version.minor}`,
    };
  }
  return send();
}

type Entry = DirectoryPage["authorized"][number];
// The directory supplies a fresh authorized candidate, never a remembered
// selection. A resource can already have a non-default canonical home.
export function resolveLegacyTarget(
  intent:
    | { kind: "owner"; owner: Owner }
    | { kind: "resource"; home: TaskHome; binding: EnvironmentBinding },
  entry: Entry | null,
  capability: EnvironmentCapability,
): Entry | null {
  if (!entry?.capabilities.includes(capability)) return null;
  if (intent.kind === "owner")
    return entry.isDefault && sameOwner(entry.owner, intent.owner)
      ? entry
      : null;
  const { home, binding } = intent;
  return entry.environmentId === home.homeEnvironmentId &&
    binding.environmentId === entry.environmentId &&
    binding.generation === entry.generation &&
    sameOwner(entry.owner, binding.owner) &&
    binding.movingAcceptanceId === null &&
    (binding.mode !== "local" || entry.isDefault)
    ? entry
    : null;
}

function ownerKey(owner: Owner): string {
  return owner.kind === "personal"
    ? `personal:${owner.userId}`
    : `team:${owner.teamId}`;
}

export type DirectorySnapshot = {
  viewer: EnvironmentActor;
  page: DirectoryPage;
};

// A cursor is scoped to one viewer and one set of owner revisions. A page
// from a replacement seat or acting grant must never extend the old list.
export function readDirectoryPage(
  viewer: EnvironmentActor,
  page: DirectoryPage | undefined,
  previous: DirectorySnapshot | null,
): DirectorySnapshot | "lookup" | "restart" {
  if (page === undefined) return "lookup";
  const owners = new Map(page.owners.map((row) => [ownerKey(row.owner), row]));
  if (
    owners.size !== page.owners.length ||
    page.authorized.some(
      (row) =>
        owners.get(ownerKey(row.owner))?.directoryRevision !==
        row.directoryRevision,
    )
  )
    return "restart";
  const entries = previous
    ? [...previous.page.authorized, ...page.authorized]
    : page.authorized;
  const byId = new Set<string>();
  const defaults = new Set<string>();
  for (const entry of entries) {
    const key = ownerKey(entry.owner);
    if (byId.has(entry.environmentId) || (entry.isDefault && defaults.has(key)))
      return "restart";
    byId.add(entry.environmentId);
    if (entry.isDefault) defaults.add(key);
  }
  if (!previous) return { viewer, page };
  const { viewer: prior, page: seen } = previous;
  if (
    !seen.nextCursor ||
    seen.nextCursor === page.nextCursor ||
    prior.actingAs !== viewer.actingAs ||
    prior.personId !== viewer.personId ||
    prior.seatId !== viewer.seatId ||
    seen.owners.length !== page.owners.length ||
    seen.owners.some((a) => {
      const b = owners.get(ownerKey(a.owner));
      return (
        !b ||
        a.seatId !== b.seatId ||
        a.directoryRevision !== b.directoryRevision ||
        a.total !== b.total ||
        a.capabilities.length !== b.capabilities.length ||
        a.capabilities.some((right) => !b.capabilities.includes(right)) ||
        b.capabilities.some((right) => !a.capabilities.includes(right))
      );
    })
  )
    return "restart";
  return { viewer, page: { ...page, authorized: entries } };
}
