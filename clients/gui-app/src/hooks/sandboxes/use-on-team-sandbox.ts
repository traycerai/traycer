import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostOwnership } from "@traycer-clients/shared/host-client/host-ownership";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { useHostOwnership } from "@/hooks/auth/use-host-ownership";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { queryClient } from "@/lib/query-client";
import { authQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const LOCAL_OWNER_SOURCE = Symbol("local-host-owner");

/** Who owns a computer: a team or a person, by id. */
export interface HostOwnerRead {
  readonly kind: "team" | "user";
  readonly id: string;
}

/**
 * Who owns `hostId`, or `null` while that is not known. Remote ownership
 * comes from the registry. Local ownership uses the same account-scoped read
 * as Overview. An unresolved read does not invent an owner.
 */
export function useHostOwner(hostId: string | null): HostOwnerRead | null {
  const subscribe = useCallback(
    (callback: () => void) =>
      hostId === null
        ? () => undefined
        : subscribeHostRowChanged(hostId, callback),
    [hostId],
  );
  const getSnapshot = useCallback(
    () => (hostId === null ? null : readOwnerSource(hostId)),
    [hostId],
  );
  const source = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const local = source === LOCAL_OWNER_SOURCE;
  const remote = source === LOCAL_OWNER_SOURCE ? null : source;
  const ownership = useHostOwnership(local ? hostId : null, local);
  const localOwner = ownership.data?.owner;
  const kind = local ? (localOwner?.kind ?? null) : sourceKind(remote);
  const id = local ? (localOwner?.id ?? null) : sourceId(remote);
  return useMemo(
    () => (kind === null || id === null ? null : { kind, id }),
    [kind, id],
  );
}

/** {@link useHostOwner} at a call's time, for code outside React. */
export function readHostOwner(hostId: string): HostOwnerRead | null {
  const source = readOwnerSource(hostId);
  if (source !== LOCAL_OWNER_SOURCE) {
    const kind = sourceKind(source);
    const id = sourceId(source);
    return kind === null || id === null ? null : { kind, id };
  }
  const owner = queryClient.getQueryData<HostOwnership>(
    authQueryKeys.hostOwnership(
      getHostBindingSnapshot()?.auth ?? null,
      useAuthStore.getState().contextMetadata?.userId ?? null,
      hostId,
    ),
  )?.owner;
  return owner ? { kind: owner.kind, id: owner.id } : null;
}

// A string, so the snapshot compares equal while the owner is the same.
function readOwnerSource(
  hostId: string,
): `${HostOwnerRead["kind"]}:${string}` | typeof LOCAL_OWNER_SOURCE | null {
  const entry = readHostDirectoryEntry(hostId);
  if (entry === null) return null;
  if (entry.kind === "local") return LOCAL_OWNER_SOURCE;
  if (!isRemoteHostDirectoryEntry(entry)) return null;
  if (entry.owner !== null) return `${entry.owner.kind}:${entry.owner.id}`;
  const teamId = entry.sandbox?.ownerTeamId ?? null;
  return teamId === null ? null : `team:${teamId}`;
}

function sourceKind(source: string | null): HostOwnerRead["kind"] | null {
  if (source === null) return null;
  return source.startsWith("team:") ? "team" : "user";
}

function sourceId(source: string | null): string | null {
  return source === null ? null : source.slice(source.indexOf(":") + 1);
}

/** The team that owns `hostId`; `null` for a person's computer and while not known. */
export function useHostOwnerTeamId(hostId: string | null): string | null {
  const owner = useHostOwner(hostId);
  return owner?.kind === "team" ? owner.id : null;
}

/**
 * The configuration a sandbox host was created in, from the person's host
 * directory: Personal only when the row names the person as its owner. `null`
 * for a row with no owner, a host that is not a sandbox, and while the
 * directory cannot say.
 */
export function useSandboxHostPayer(
  hostId: string | null,
): StageConfiguration | null {
  const subscribe = useCallback(
    (callback: () => void) =>
      hostId === null
        ? () => undefined
        : subscribeHostRowChanged(hostId, callback),
    [hostId],
  );
  // A string, so the snapshot is stable between reads of an unchanged row.
  const getSnapshot = useCallback((): string | null => {
    if (hostId === null) return null;
    const entry = readHostDirectoryEntry(hostId);
    if (entry === null || !isRemoteHostDirectoryEntry(entry)) return null;
    if (entry.sandbox === null) return null;
    const { ownerTeamId, ownerTeamName } = entry.sandbox;
    if (ownerTeamId !== null) {
      return `${ownerTeamId}${TEAM_SEPARATOR}${ownerTeamName ?? ""}`;
    }
    return entry.owner?.kind === "user" ? PERSONAL_SNAPSHOT : null;
  }, [hostId]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo((): StageConfiguration | null => {
    if (snapshot === null) return null;
    if (snapshot === PERSONAL_SNAPSHOT) return PERSONAL_CONFIGURATION;
    const at = snapshot.indexOf(TEAM_SEPARATOR);
    return {
      kind: "team",
      teamId: snapshot.slice(0, at),
      teamName: snapshot.slice(at + TEAM_SEPARATOR.length),
    };
  }, [snapshot]);
}

/** A team id is never empty and holds no NUL, so the two cannot collide. */
const PERSONAL_SNAPSHOT = "\u0000personal";
const TEAM_SEPARATOR = "\u0000";
const PERSONAL_CONFIGURATION: StageConfiguration = { kind: "personal" };
