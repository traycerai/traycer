import { z } from "zod";
import { lazySchema } from "../framework/lazy-schema";
import type { SchemaVersion } from "../framework/versioned-rpc-types";
import { spendScopeKeySchema } from "./provider-credential-home-schemas";
import type { SpendScopeKey } from "./provider-credential-home-schemas";
import type {
  EnvironmentRecordProvenance,
  ProviderId,
  ProviderProfile,
} from "./provider-schemas";

export function providersListSupportsCloneProvenance(
  version: SchemaVersion | null,
): boolean {
  return (
    version !== null &&
    (version.major > 10 || (version.major === 10 && version.minor >= 14))
  );
}

/** Compare provider-stated spend scope, never display identity. */
export function spendScopeKeysEqual(
  left: SpendScopeKey,
  right: SpendScopeKey,
): boolean {
  if (left.providerId !== right.providerId) return false;
  if ("accountId" in left && "accountId" in right) {
    return (
      left.accountId === right.accountId &&
      left.organizationId === right.organizationId
    );
  }
  return "email" in left && "email" in right && left.email === right.email;
}

export type InheritedProfileResolution =
  | { readonly kind: "match"; readonly profileId: string | null }
  | { readonly kind: "not-on-destination" }
  | { readonly kind: "source-unidentified" };

/** A host-local row id is never evidence that two hosts spend the same account. */
export function resolveInheritedProfile(
  sourceKey: SpendScopeKey | null,
  destinationProfiles: readonly {
    readonly profileId: string | null;
    readonly spendScopeKey: SpendScopeKey | null;
  }[],
): InheritedProfileResolution {
  if (sourceKey === null) return { kind: "source-unidentified" };
  const match = destinationProfiles.find(
    (profile) =>
      profile.spendScopeKey !== null &&
      spendScopeKeysEqual(sourceKey, profile.spendScopeKey),
  );
  return match === undefined
    ? { kind: "not-on-destination" }
    : { kind: "match", profileId: match.profileId };
}

/** Only the selected managed row from the dialed host can attest its record. */
function environmentRecordProvenanceOf(
  profile: ProviderProfile,
  hostId: string | null,
  providerId: ProviderId,
): EnvironmentRecordProvenance | null {
  const provenance = profile.environmentRecordProvenance;
  return profile.kind === "managed" &&
    provenance !== undefined &&
    provenance.hostId === hostId &&
    provenance.providerId === providerId &&
    provenance.profileId === profile.environmentProfileId
    ? provenance
    : null;
}

export function selectedEnvironmentRecordProof(input: {
  readonly profiles: readonly ProviderProfile[];
  readonly sourceHostId: string | null;
  readonly providerId: ProviderId;
  readonly selectedProfileId: string | null;
}): EnvironmentRecordProvenance | "invalid" | null {
  const selected = input.profiles.filter(
    (profile) =>
      profile.kind === "managed" &&
      (profile.profileId === input.selectedProfileId ||
        profile.aliases?.some((id) => id === input.selectedProfileId)),
  );
  if (selected.length === 1) {
    const proof = environmentRecordProvenanceOf(
      selected[0],
      input.sourceHostId,
      input.providerId,
    );
    if (proof !== null) return proof;
  }
  return selected.some((row) => row.environmentRecordProvenance !== undefined)
    ? "invalid"
    : null;
}

/** The destination proves the record through its own current provider list. */
export function resolveInheritedEnvironmentProfile(
  source: EnvironmentRecordProvenance,
  targetHostId: string | null,
  targetProfiles: readonly ProviderProfile[],
): ProviderProfile | null {
  const matches = targetProfiles.filter((profile) => {
    const target = environmentRecordProvenanceOf(
      profile,
      targetHostId,
      source.providerId,
    );
    return (
      target !== null &&
      target.environmentId === source.environmentId &&
      target.profileId === source.profileId
    );
  });
  return matches.length === 1 ? matches[0] : null;
}

/** A known selection carries its key; an unresolved cross-host source is explicit. */
export const profileBindingSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("key"), key: spendScopeKeySchema }),
    z.strictObject({ kind: z.literal("source-unidentified") }),
  ]),
);
export type ProfileBinding = z.infer<typeof profileBindingSchema>;

export function profileBindingsEqual(
  left: ProfileBinding | undefined,
  right: ProfileBinding | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (
    left.kind === "source-unidentified" ||
    right.kind === "source-unidentified"
  )
    return left.kind === right.kind;
  return spendScopeKeysEqual(left.key, right.key);
}

const managedProfileProviderIds = [
  "claude-code",
  "codex",
  "grok",
  "antigravity",
] as const;
export type ManagedProfileProviderId =
  (typeof managedProfileProviderIds)[number];

/** Providers whose execution is bound to a selectable credential home. */
export function providerSupportsManagedProfiles(
  providerId: string,
): providerId is ManagedProfileProviderId {
  return managedProfileProviderIds.some(
    (candidate) => candidate === providerId,
  );
}
