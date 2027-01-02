import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  sameOwner,
  actorSchema,
  capabilitiesSchema,
  counterSchema,
  environmentKeySchema,
  environmentTargetSchema,
  referenceSchema,
  revisionSchema,
} from "./directory";
import type { PeerGrant } from "./environment-operations";

export const bindingSchema = lazySchema(() =>
  environmentTargetSchema
    .extend({
      hostId: referenceSchema,
      kind: z.enum(["personal", "sandbox"]),
      mode: z.enum(["local", "personal", "team"]),
      boundEnvironmentId: environmentKeySchema.nullable(),
      // Legacy records cannot establish a current registration.
      registrationGen: counterSchema.optional(),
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
    environmentId: environmentKeySchema,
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
      ownerCapabilities: capabilitiesSchema,
      accessRevision: revisionSchema,
      rosterRevision: revisionSchema,
      rosterCursor: referenceSchema,
      authority: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("denied") }),
        z.strictObject({
          kind: z.literal("granted"),
          role: referenceSchema,
          capabilities: capabilitiesSchema,
          grantRevision: revisionSchema,
        }),
      ]),
    })
    .refine(
      (s) =>
        s.binding.environmentId === s.subject.environmentId &&
        (s.authority.kind === "denied" ||
          ((s.binding.owner.kind === "personal"
            ? s.seatId === null && s.binding.owner.userId === s.subject.personId
            : s.seatId !== null) &&
            BigInt(s.authority.grantRevision) <= BigInt(s.accessRevision) &&
            (s.subject.lastCut === null ||
              BigInt(s.authority.grantRevision) > BigInt(s.subject.lastCut)))),
    ),
);
export type EnvironmentStanding = z.infer<typeof environmentStandingSchema>;
export type EnvironmentBinding = z.infer<typeof bindingSchema>;

const grant = lazySchema(() =>
  z.strictObject({
    subject: subjectFloorSchema,
    grantRevision: revisionSchema,
  }),
);
export const peerGrantSchema = lazySchema(() =>
  z
    .strictObject({
      grantId: referenceSchema,
      scope: referenceSchema,
      origin: bindingSchema,
      destination: bindingSchema,
      principal: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("computer") }),
        grant.extend({ kind: z.literal("actor"), actor: actorSchema }),
        grant.extend({
          kind: z.literal("starter"),
          starterRef: referenceSchema,
        }),
      ]),
      expiresAtMs: counterSchema,
    })
    .refine(({ origin, destination, principal }) => {
      if (
        !sameOwner(origin.owner, destination.owner) ||
        origin.environmentId !== destination.environmentId ||
        origin.generation !== destination.generation ||
        origin.movingAcceptanceId !== null ||
        destination.movingAcceptanceId !== null
      )
        return false;
      if (principal.kind === "computer") return true;
      const { subject, grantRevision } = principal;
      return (
        subject.environmentId === origin.environmentId &&
        (principal.kind !== "actor" ||
          subject.personId === principal.actor.personId) &&
        (subject.lastCut === null ||
          BigInt(grantRevision) > BigInt(subject.lastCut))
      );
    }),
) satisfies z.ZodType<PeerGrant>;
