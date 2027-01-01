import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const environmentKeySchema = lazySchema(() =>
  z.string().regex(/^env_[0-9A-HJKMNP-TV-Z]{26}$/u),
);
export const referenceSchema = lazySchema(() => z.string().min(1));
// Compare as BigInt within a single scope. Zero is a value. null means no cut.
export const revisionSchema = lazySchema(() =>
  z.string().regex(/^(0|[1-9][0-9]*)$/u, { abort: true }),
);
export const counterSchema = lazySchema(() => z.int().nonnegative());
export const ownerSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("personal"), userId: referenceSchema }),
    z.strictObject({ kind: z.literal("team"), teamId: referenceSchema }),
  ]),
);
export const environmentTargetSchema = lazySchema(() =>
  z.strictObject({
    owner: ownerSchema,
    environmentId: environmentKeySchema,
    generation: revisionSchema,
  }),
);
export const actorSchema = lazySchema(() =>
  z.strictObject({
    personId: referenceSchema,
    seatId: referenceSchema.nullable(),
    actingAs: environmentKeySchema.nullable(),
  }),
);
export const environmentVersionSchema = lazySchema(() =>
  environmentTargetSchema.extend({
    directoryRevision: revisionSchema,
    rosterRevision: revisionSchema,
    audienceRevision: revisionSchema,
    accessRevision: revisionSchema,
  }),
);
export const targetedOperationSchema = lazySchema(() =>
  z.strictObject({
    operationId: referenceSchema,
    fingerprint: referenceSchema,
    actor: actorSchema,
    target: environmentVersionSchema,
  }),
);
// A role is a label, never a permission. Only Directory evaluates actions.
// Treat an unknown capability as unavailable until a supporting reader negotiates it.
export const capabilitySchema = lazySchema(() =>
  z.enum([
    "createEnvironment",
    "inviteToTeam",
    "removeFromTeam",
    "manageSeats",
    "manageTeamRoles",
    "manageBilling",
    "deleteTeam",
    "discover",
    "askToJoin",
    "read",
    "readPeople",
    "managePeople",
    "answerRequests",
    "changeAudience",
    "appointEditor",
    "rename",
    "delete",
    "readHistory",
    "createWork",
    "shareTask",
    "deleteTask",
    "moveTaskOut",
    "moveTaskIn",
    "useComputer",
    "installComputer",
    "moveComputerOut",
    "moveComputerIn",
    "releaseComputer",
    "createSandbox",
    "controlSandbox",
    "openAutomations",
    "addPod",
    "readSettings",
    "changeSettings",
    "readEgress",
    "changeEgress",
    "shareFrom",
    "shareInto",
    "shareWithFuture",
    "reviewSkill",
    "setBotScreening",
    "manageListeners",
    "disconnectHere",
    "retireEverywhere",
    "readSpendSummary",
    "readSpendDetails",
    "setSpendLimit",
  ]),
);
export type EnvironmentCapability = z.infer<typeof capabilitySchema>;
export type Capabilities = readonly EnvironmentCapability[];
export const capabilitiesSchema = lazySchema(() =>
  z
    .array(z.union([capabilitySchema, referenceSchema.transform(() => null)]))
    .transform((actions) => actions.filter((action) => action !== null)),
);
export const directoryEntrySchema = lazySchema(() =>
  environmentVersionSchema.extend({
    name: referenceSchema,
    isDefault: z.boolean(),
    role: referenceSchema,
    capabilities: capabilitiesSchema,
    audience: z.enum(["everyone", "chosen", "personal"]),
    orderKey: referenceSchema,
  }),
);
export const directoryPageSchema = lazySchema(() =>
  z.strictObject({
    authorized: z.array(directoryEntrySchema),
    owners: z.array(
      z.strictObject({
        owner: ownerSchema,
        capabilities: capabilitiesSchema,
        total: counterSchema,
        directoryRevision: revisionSchema,
        seatId: referenceSchema.nullable(),
      }),
    ),
    nextCursor: referenceSchema.nullable(),
  }),
);
export type EnvironmentTarget = z.infer<typeof environmentTargetSchema>;
export type EnvironmentVersion = z.infer<typeof environmentVersionSchema>;
export type EnvironmentActor = z.infer<typeof actorSchema>;
export type TargetedOperation = z.infer<typeof targetedOperationSchema>;
export type DirectoryPage = z.infer<typeof directoryPageSchema>;

export function sameOwner(
  a: EnvironmentTarget["owner"],
  b: EnvironmentTarget["owner"],
): boolean {
  return a.kind === "personal"
    ? b.kind === "personal" && a.userId === b.userId
    : b.kind === "team" && a.teamId === b.teamId;
}
