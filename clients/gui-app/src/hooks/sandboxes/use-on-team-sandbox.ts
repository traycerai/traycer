import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { useSandboxRow } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  creditsOfAccount,
  sandboxPayerAccount,
} from "@/lib/sandboxes/sandbox-payer";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostOwnership } from "@/hooks/auth/use-host-ownership";
import { directoryHostOwner, type HostOwnerRead } from "@/lib/host/host-owner";

const LOCAL_OWNER_SOURCE = Symbol("local-host-owner");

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
  // A string, so the snapshot compares equal while the owner is the same.
  const getSnapshot = useCallback(():
    | `${HostOwnerRead["kind"]}:${string}`
    | typeof LOCAL_OWNER_SOURCE
    | null => {
    if (hostId === null) return null;
    const owner = directoryHostOwner(hostId);
    if (owner === null) return null;
    return owner === "local" ? LOCAL_OWNER_SOURCE : `${owner.kind}:${owner.id}`;
  }, [hostId]);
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
 * Whose credits a sandbox host runs on: those of the configuration it was
 * created in, or for a person's own those its listed row names. `null` while
 * that is not known, a person's own with no row included, or for a team the app
 * cannot name.
 */
export function useSandboxHostPayer(
  hostId: string | null,
): StageConfiguration | null {
  const configuration = useSandboxHostConfiguration(hostId);
  const personal = configuration?.kind === "personal";
  const row = useSandboxRow("hostId", hostId, personal);
  const teams = useAuthStore((state) => state.shareableTeams);
  return useMemo(() => {
    if (!personal) return configuration;
    return row === undefined
      ? null
      : creditsOfAccount(sandboxPayerAccount(row), teams);
  }, [configuration, personal, row, teams]);
}

/**
 * The configuration a sandbox host was created in, from the person's host
 * directory: Personal only when the row names the person as its owner. `null`
 * for a row with no owner, a host that is not a sandbox, and while the
 * directory cannot say.
 */
export function useSandboxHostConfiguration(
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
