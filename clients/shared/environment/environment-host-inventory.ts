// The hosts list with its fleet fields (`?include=inventory`): versions, update
// policy, sandbox state and how many values each host changed. Read from authn,
// so a suspended sandbox or an offline computer is listed without being asked.
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  environmentPath,
  parseSettings,
  sendSettings,
  type EnvironmentCloud,
} from "./environment-cloud";
import { compactHostSummariesSchema } from "./configuration-hosts";
import { throwIfNotReadable } from "./host-overrides";

const inventoryRowSchema = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    purgePending: z.boolean(),
    appVersion: z.string().nullable().optional(),
    desiredVersion: z.string().nullable().optional(),
    updatePolicy: z.enum(["manual", "auto"]).optional(),
    updatesExternallyManaged: z.boolean().optional(),
    sandboxState: z.string().nullable().optional(),
    overrideCount: z.number().int().nonnegative().optional(),
    latestAvailableVersion: z.string().nullable().optional(),
  }),
);

const inventorySchema = lazySchema(() =>
  z.union([
    compactHostSummariesSchema,
    z.object({ hosts: z.array(inventoryRowSchema) }),
  ]),
);

/** Null where an authn from before the inventory fields sends none. */
export interface EnvironmentHostInventoryRow {
  readonly hostId: string;
  readonly appVersion: string | null;
  readonly desiredVersion: string | null;
  readonly updatePolicy: "manual" | "auto" | null;
  readonly updatesExternallyManaged: boolean | null;
  readonly sandboxState: string | null;
  readonly overrideCount: number | null;
  /** The newest host release authn knows of, the version an update installs. */
  readonly latestAvailableVersion: string | null;
}

export async function readEnvironmentHostInventory(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<readonly EnvironmentHostInventoryRow[]> {
  const answer = await sendSettings(
    cloud,
    "GET",
    `${environmentPath(environmentId)}/hosts?include=inventory&view=summary`,
    null,
  );
  throwIfNotReadable(answer);
  return parseSettings(answer, inventorySchema)
    .hosts.filter((row) => !row.purgePending)
    .map((row) => ({
      hostId: row.hostId,
      appVersion: row.appVersion ?? null,
      desiredVersion: row.desiredVersion ?? null,
      updatePolicy: row.updatePolicy ?? null,
      updatesExternallyManaged: row.updatesExternallyManaged ?? null,
      sandboxState: row.sandboxState ?? null,
      overrideCount: row.overrideCount ?? null,
      latestAvailableVersion: row.latestAvailableVersion ?? null,
    }));
}
