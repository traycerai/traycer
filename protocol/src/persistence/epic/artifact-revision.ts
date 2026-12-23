import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The kinds of object-backed artifact with a cloud revision chain. One chain
 * per artifact, of one kind: every chain request names the kind, and every
 * revision body carries it as its discriminator, so a reader never takes one
 * kind's body for another's.
 *
 * A markdown chain is the authority over its artifact's head. An html or file
 * chain is a record of the states hosts observed: the task document stays the
 * authority on the current state.
 */
export const artifactRevisionKindSchema = lazySchema(() =>
  z.enum(["markdown", "html", "file"]),
);
export type ArtifactRevisionKind = z.infer<typeof artifactRevisionKindSchema>;
