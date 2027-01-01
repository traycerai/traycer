import { z } from "zod";
import { lazySchema } from "../../framework/lazy-schema";

/** How many artifacts one `epic.getArtifactTitles` call may name. */
export const GET_ARTIFACT_TITLES_MAX = 50;

/** An artifact named by its task and its own id, of any task. */
export const artifactRefSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
  }),
);
export type ArtifactRef = z.infer<typeof artifactRefSchema>;

export const getArtifactTitlesRequestSchema = lazySchema(() =>
  z.object({
    artifacts: z.array(artifactRefSchema).min(1).max(GET_ARTIFACT_TITLES_MAX),
  }),
);
export type GetArtifactTitlesRequest = z.infer<
  typeof getArtifactTitlesRequestSchema
>;

/**
 * The present titles, one entry for each artifact asked for. `title` is null
 * for an artifact that is gone, has no title or is in a task the caller cannot
 * open now: these are the same answer.
 */
export const getArtifactTitlesResponseSchema = lazySchema(() =>
  z.object({
    titles: z.array(
      z.object({
        ...artifactRefSchema.shape,
        title: z.string().min(1).nullable(),
      }),
    ),
  }),
);
export type GetArtifactTitlesResponse = z.infer<
  typeof getArtifactTitlesResponseSchema
>;
