import { z } from "zod";
import { authenticatedUserResponseRecordV300 } from "@traycer/protocol/auth/registry";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// No registry change here. Readers negotiate the containing method before
// sending a target. Legacy decoders may silently erase additional properties.
export const environmentKeySchema = lazySchema(() =>
  z.string().regex(/^env_[0-9A-HJKMNP-TV-Z]{26}$/u),
);
export const referenceSchema = lazySchema(() => z.string().min(1));
// Compare as BigInt within a single scope. Zero is a value. null means no cut.
export const revisionSchema = lazySchema(() =>
  z.string().regex(/^(0|[1-9][0-9]*)$/u),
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
    "exportHistory",
    "createWork",
    "shareTask",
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
    "manageListeners",
    "disconnectHere",
    "retireEverywhere",
    "readSpendSummary",
    "readSpendDetails",
    "exportUsage",
    "setSpendLimit",
  ]),
);
export type EnvironmentCapability = z.infer<typeof capabilitySchema>;
export type Capabilities = readonly EnvironmentCapability[];
export const directoryEntrySchema = lazySchema(() =>
  environmentVersionSchema.extend({
    name: referenceSchema,
    isDefault: z.boolean(),
    role: referenceSchema,
    capabilities: z.array(capabilitySchema),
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
        capabilities: z.array(capabilitySchema),
        total: counterSchema,
        directoryRevision: revisionSchema,
        seatId: referenceSchema.nullable(),
      }),
    ),
    nextCursor: referenceSchema.nullable(),
  }),
);
// Absence requires a lookup. An empty final page is explicit. Never fall back
// to defaults on an invalid page. Keep actingAs in the enclosing user record.
export const authenticatedUser31Schema = lazySchema(() => {
  const current = authenticatedUserResponseRecordV300.schema;
  return current.extend({
    environments: current.shape.environments.extend({
      directory: directoryPageSchema.optional(),
    }),
  });
});

export const bindingSchema = lazySchema(() =>
  environmentTargetSchema
    .extend({
      hostId: referenceSchema,
      kind: z.enum(["personal", "sandbox"]),
      mode: z.enum(["local", "personal", "team"]),
      boundEnvironmentId: environmentKeySchema.nullable(),
      sharingGeneration: counterSchema,
      remoteAccessEpoch: counterSchema,
      movingAcceptanceId: referenceSchema.nullable(),
    })
    .refine((b) =>
      b.mode === "local"
        ? b.boundEnvironmentId === null && b.owner.kind === "personal"
        : b.boundEnvironmentId === b.environmentId && b.owner.kind === b.mode,
    ),
);

export const subjectFloorSchema = lazySchema(() =>
  z.strictObject({
    personId: referenceSchema,
    lastCut: revisionSchema.nullable(),
    tokenVersionFloor: counterSchema,
    validAfterMs: counterSchema,
  }),
);
export const environmentStandingSchema = lazySchema(() =>
  z
    .strictObject({
      version: z.literal(1),
      credentialRef: referenceSchema,
      seatId: referenceSchema.nullable(),
      binding: bindingSchema,
      subject: subjectFloorSchema,
      teamRole: referenceSchema.nullable(),
      ownerCapabilities: z.array(capabilitySchema),
      accessRevision: revisionSchema,
      rosterRevision: revisionSchema,
      rosterCursor: referenceSchema,
      authority: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("denied") }),
        z.strictObject({
          kind: z.literal("granted"),
          role: referenceSchema,
          capabilities: z.array(capabilitySchema),
          grantRevision: revisionSchema,
        }),
      ]),
    })
    .refine(
      (s) =>
        s.authority.kind === "denied" ||
        ((s.binding.owner.kind === "personal"
          ? s.seatId === null && s.binding.owner.userId === s.subject.personId
          : s.seatId !== null) &&
          BigInt(s.authority.grantRevision) <= BigInt(s.accessRevision) &&
          (s.subject.lastCut === null ||
            BigInt(s.authority.grantRevision) > BigInt(s.subject.lastCut))),
    ),
);
export type EnvironmentStanding = z.infer<typeof environmentStandingSchema>;
export type EnvironmentTarget = z.infer<typeof environmentTargetSchema>;
export type EnvironmentVersion = z.infer<typeof environmentVersionSchema>;
export type EnvironmentActor = z.infer<typeof actorSchema>;
export type EnvironmentBinding = z.infer<typeof bindingSchema>;
export type TargetedOperation = z.infer<typeof targetedOperationSchema>;
export type DirectoryPage = z.infer<typeof directoryPageSchema>;
export type AuthenticatedUser31 = z.infer<typeof authenticatedUser31Schema>;
