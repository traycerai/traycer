import { authorizedHomes } from "@/components/environments/authorized-homes";
import type { JoinedEnvironment } from "@/components/environments/environment-view";
import { z } from "zod";
import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";

import {
  bindingSchema,
  sameOwner,
  type EnvironmentBinding,
} from "@traycer/protocol/environment/multi-environment";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  OnePlanMovePlan,
  OnePlanMoveTarget,
} from "@traycer-clients/shared/environment/one-plan-move";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  negotiated as computerMethod,
  scopedIdentity,
  scopedAuthn,
  type DirectoryIdentity,
} from "./scoped-authn";

export interface ComputerAddress {
  readonly identity: DirectoryIdentity;
  readonly binding: EnvironmentBinding;
  readonly source: JoinedEnvironment;
  readonly destination: JoinedEnvironment | null;
}
export const executionFloor = {
  method: "environment.move.execute",
  version: { major: 1, minor: 1 },
} as const;
export { computerMethod };

export function onlyPersonalDefault(identity: DirectoryIdentity | null) {
  if (!identity || identity.directory.authorized.length !== 1) return false;
  const [home] = identity.directory.authorized;
  return (
    home.isDefault &&
    home.owner.kind === "personal" &&
    home.owner.userId === identity.userId &&
    home.capabilities.includes("read") &&
    identity.directory.owners.some(
      (row) =>
        sameOwner(row.owner, home.owner) &&
        row.directoryRevision === home.directoryRevision &&
        row.total === 1,
    )
  );
}

export function useLocalMovePicker() {
  const metadata = useAuthStore((state) =>
    state.status === "signed-in" ? state.contextMetadata : null,
  );
  const teams = useAuthStore((state) => state.shareableTeams);
  const identity = scopedIdentity(metadata);
  return (
    !!identity &&
    computerMethod(identity, "scoped.host.directory") &&
    authorizedHomes(identity.directory, teams, identity.userId).some(
      (home) =>
        !(home.personal && home.isDefault) &&
        home.capabilities.includes("moveComputerIn"),
    )
  );
}

// Only authn knows who gave this computer to the team in its current tenure.
export function useTeamMoveSource(environmentId: string | null) {
  const metadata = useAuthStore((state) =>
    state.status === "signed-in" ? state.contextMetadata : null,
  );
  const identity = scopedIdentity(metadata);
  if (!identity || !computerMethod(identity, "scoped.host.directory"))
    return null;
  const source = identity.directory.authorized.find(
    (entry) => entry.environmentId === environmentId,
  );
  if (
    !source ||
    source.owner.kind !== "team" ||
    !source.capabilities.includes("read") ||
    !source.capabilities.includes("useComputer")
  )
    return null;
  return source.environmentId;
}

export function canInstallComputer(identity: DirectoryIdentity, id: string) {
  const entry = identity.directory.authorized.find(
    (row) => row.environmentId === id,
  );
  if (
    !entry ||
    !entry.capabilities.includes("installComputer") ||
    !entry.capabilities.includes("read")
  )
    return false;
  const owner = identity.directory.owners.find((row) =>
    sameOwner(row.owner, entry.owner),
  );
  if (owner?.directoryRevision !== entry.directoryRevision) return false;
  if (entry.owner.kind === "personal")
    return entry.owner.userId === identity.userId;
  return computerMethod(identity, "scoped.host.install");
}

const unavailable = "Could not read what this move changes.";
export async function computerPlacements(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  id: string,
) {
  return (await environmentBindings(cloud, identity, id)).filter(
    (binding) => binding.kind !== "sandbox",
  );
}
export async function environmentBindings(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  id: string,
) {
  const placements = await listedPlacements(cloud, identity, id);
  return placements.filter(
    (b) => b.registrationGen !== undefined && b.movingAcceptanceId === null,
  );
}

// Pending Move consent affects execution, not the computer's present home.
export async function listedPlacements(
  cloud: EnvironmentCloud,
  identity: DirectoryIdentity,
  id: string,
) {
  const entry = identity.directory.authorized.find(
    (row) => row.environmentId === id,
  );
  if (
    !entry?.capabilities.includes("useComputer") ||
    !entry.capabilities.includes("read")
  )
    throw new Error(SETTINGS_REFUSED_MESSAGE);
  const { bindings } = await scopedAuthn(cloud, identity, {
    method: "scoped.host.directory",
    path: "api/v3/hosts/placements?environmentId=" + encodeURIComponent(id),
    schema: z.strictObject({ bindings: z.array(bindingSchema) }),
  });
  return bindings.filter(
    (b) =>
      b.environmentId === id &&
      sameOwner(b.owner, entry.owner) &&
      b.generation === entry.generation &&
      (b.mode !== "local" || entry.isDefault),
  );
}

function supportsComputerMove(hostId: string) {
  const execute = readHostMethodSchemaVersion(hostId, executionFloor.method);
  const facts = readHostMethodSchemaVersion(
    hostId,
    "environment.previewLocalFacts",
  );
  return execute?.major === 1 && execute.minor >= 1 && facts?.major === 1;
}

export function currentComputerAddress(
  address: ComputerAddress,
  live: boolean,
) {
  const { identity, binding, source, destination } = address;
  const state = useAuthStore.getState();
  const now = scopedIdentity(state.contextMetadata);
  if (
    state.status !== "signed-in" ||
    !now ||
    now.userId !== identity.userId ||
    now.actingEnvironmentId !== identity.actingEnvironmentId ||
    now.directory !== identity.directory
  )
    return false;
  if (
    !computerMethod(now, "scoped.host.plan") ||
    !computerMethod(now, "scoped.host.accept") ||
    !computerMethod(now, "scoped.host.settle")
  )
    return false;
  // Only authn knows whether a team computer was given by this person in this tenure.
  if (
    binding.mode !== "team" &&
    !source.capabilities.includes("moveComputerOut")
  )
    return false;
  if (destination && !destination.capabilities.includes("moveComputerIn"))
    return false;
  if (live) return supportsComputerMove(binding.hostId);
  return binding.mode === "team" && destination === null;
}

function matchesReview(
  { binding, destination }: ComputerAddress,
  target: OnePlanMoveTarget,
  plan: OnePlanMovePlan,
) {
  if (!target.sourceSnapshot) {
    return (
      target.direction === "team_to_local" &&
      binding.mode === "team" &&
      destination === null &&
      target.activeTurns === undefined
    );
  }
  return (
    !!plan.disclosure && plan.disclosure.stoppedChatCount === target.activeTurns
  );
}

export function checkComputerPlan(
  address: ComputerAddress,
  target: OnePlanMoveTarget,
  plan: OnePlanMovePlan,
) {
  const { binding, destination } = address;
  if (
    !matchesReview(address, target, plan) ||
    plan.direction !== target.direction ||
    plan.targetTeamId !== target.targetTeamId ||
    plan.targetEnvironmentId !== (destination?.id ?? null) ||
    plan.sharingGeneration !== binding.sharingGeneration ||
    plan.sourceSnapshotHash !== (target.sourceSnapshot?.snapshotHash ?? null)
  )
    throw new Error(unavailable);
}

export async function placementUnchanged(
  cloud: EnvironmentCloud,
  address: ComputerAddress,
) {
  const { identity, binding } = address;
  const rows = await computerPlacements(cloud, identity, binding.environmentId);
  return rows.some(
    (row) =>
      row.hostId === binding.hostId &&
      row.registrationGen === binding.registrationGen &&
      row.sharingGeneration === binding.sharingGeneration &&
      row.mode === binding.mode &&
      row.remoteAccessEpoch === binding.remoteAccessEpoch,
  );
}
