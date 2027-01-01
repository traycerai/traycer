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

export type ScopedMethod =
  | `scoped.directory.${"list" | "lookup" | "discovery" | "standing" | "history"}`
  | `scoped.environment.${"create" | "rename" | "audience" | "members" | "appoint" | "request" | "invite" | "accept" | "previewDelete" | "delete"}`
  | `scoped.access.${"snapshot" | "ack"}`
  | `scoped.host.${"identity" | "directory" | "attach" | "renew" | "open" | "dial" | "resume" | "transfer" | "install" | "redeem" | "plan" | "accept" | "settle"}`
  | `scoped.epic.${"create" | "batch" | "attach" | "list" | "phase" | "move" | "event" | "deliver"}`
  | `scoped.operation.${"register" | "prepare" | "decide" | "apply" | "status" | "close"}`
  | `scoped.item.${"preview" | "commit" | "inverse" | "grant" | "deliver" | "ack"}`
  | `scoped.profile.${"link" | "claim" | "save" | "install" | "disconnect" | "retire" | "harnessToken" | "profileRecord"}`
  | `scoped.connector.${"setup" | "callback" | "rule" | "detach" | "retire"}`
  | `scoped.work.${"createTarget" | "wake" | "automation" | "build" | "turn" | "inference" | "voice" | "finish" | "hold" | "resume"}`
  | `scoped.credit.${"check" | "deduct" | "protectedDraw" | "return" | "adjust" | "sync" | "usage" | "policy" | "notice"}`
  | `scoped.cleanup.${"apply" | "verify"}`;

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
        a.total !== b.total
      );
    })
  )
    return "restart";
  const authorized = [...seen.authorized, ...page.authorized];
  if (
    new Set(authorized.map((e) => e.environmentId)).size !== authorized.length
  )
    return "restart";
  return { viewer, page: { ...page, authorized } };
}
