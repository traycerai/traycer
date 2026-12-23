import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { artifactObjectRefSchema } from "@traycer/protocol/persistence/epic/artifacts";

const versionIdSchema = lazySchema(() => z.string().regex(/^[0-9a-f]{64}$/));
const versionNumberSchema = lazySchema(() => z.number().int().positive());

/**
 * One recorded state of a file artifact: its object, without the live
 * entry's mutable upload status, and when it was captured. `id` names the
 * version on the task's history, and `versionNumber` is its position there,
 * the same on every host.
 */
export const fileArtifactVersionSchema = lazySchema(() =>
  z.object({
    id: versionIdSchema,
    versionNumber: versionNumberSchema,
    object: artifactObjectRefSchema.omit({ status: true }),
    capturedAt: z.number().int().nonnegative(),
  }),
);
export type FileArtifactVersion = z.infer<typeof fileArtifactVersionSchema>;

export const epicListFileArtifactVersionsResponseSchema = lazySchema(() =>
  z.object({
    /** Newest first. */
    versions: z.array(fileArtifactVersionSchema),
    /** Pass as `before` for the next page; `null` once the first is listed. */
    nextCursor: versionIdSchema.nullable(),
    /** The listed version holding the artifact's live object, when known. */
    currentVersionNumber: versionNumberSchema.nullable(),
  }),
);
export type EpicListFileArtifactVersionsResponse = z.infer<
  typeof epicListFileArtifactVersionsResponseSchema
>;

export const epicListFileArtifactVersionsV10 = defineRpcContract({
  method: "epic.listFileArtifactVersions",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: lazySchema(() =>
    z.object({
      epicId: z.string().min(1),
      artifactId: z.string().min(1),
      before: versionIdSchema.optional(),
      limit: z.number().int().min(1).max(50).default(20),
    }),
  ),
  responseSchema: epicListFileArtifactVersionsResponseSchema,
});
