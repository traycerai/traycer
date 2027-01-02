import { useMemo } from "react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  scopedIdentity,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ConfigurationPick } from "@/lib/settings-environment-pages";

function personalEntry(identity: DirectoryIdentity, id: string | undefined) {
  const { directory, userId } = identity;
  const facts = directory.owners.find(
    ({ owner }) => owner.kind === "personal" && owner.userId === userId,
  );
  return directory.authorized.find(
    (entry) =>
      entry.owner.kind === "personal" &&
      entry.owner.userId === userId &&
      entry.directoryRevision === facts?.directoryRevision &&
      (id === undefined ? entry.isDefault : entry.environmentId === id) &&
      entry.capabilities.includes("read"),
  );
}

/** The cloud configuration that can be shown on a page or in search. */
export function useConfigurationTarget(target: ConfigurationPick | null) {
  const list = useEnvironmentListQuery(
    target?.kind === "personal" ? "personal" : target !== null,
  );
  const metadata = useAuthStore((state) =>
    state.status === "signed-in" ? state.contextMetadata : null,
  );
  const rows = environmentReadData(list)?.environments;
  const personalId = target?.environmentId;
  const personal = useMemo(
    () => personalConfiguration(scopedIdentity(metadata), personalId, rows),
    [metadata, personalId, rows],
  );
  if (target?.kind !== "personal") {
    const descriptor = rows?.find(
      (row) =>
        row.ownerKind === "organization" &&
        row.environmentId === target?.environmentId,
    );
    return { list, descriptor, readOnly: false };
  }
  return { list, ...personal };
}

function personalConfiguration(
  identity: DirectoryIdentity | null,
  environmentId: string | undefined,
  rows: readonly Omit<EnvironmentDescriptorV11, "hostCount">[] | undefined,
) {
  if (!identity) {
    const descriptor =
      environmentId === undefined
        ? rows?.find((row) => row.ownerKind === "user")
        : undefined;
    return { descriptor, readOnly: false };
  }
  const entry = personalEntry(identity, environmentId);
  if (!entry || !rows) return { descriptor: undefined, readOnly: true };
  // /api/environments can describe only page one. The completed sign-in
  // directory is authoritative for a later Personal selection.
  const row = rows.find((item) => item.environmentId === entry.environmentId);
  if (row && (row.ownerKind !== "user" || row.ownerId !== identity.userId))
    return { descriptor: undefined, readOnly: true };
  const descriptor = row ?? {
    environmentId: entry.environmentId,
    label: entry.name,
    ownerKind: "user" as const,
    roomId: null,
    providerHandle: null,
    effectiveRole: "owner" as const,
  };
  return {
    descriptor,
    readOnly: !entry.capabilities.includes("changeSettings"),
  };
}
