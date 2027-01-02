import { z } from "zod";

import {
  bindingSchema,
  sameOwner,
} from "@traycer/protocol/environment/multi-environment";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { scopedAuthn, type DirectoryIdentity } from "./scoped-authn";
import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";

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
