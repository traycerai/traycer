import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { directoryEntrySchema, referenceSchema } from "./multi-environment";

/** GET /api/v3/environments/directory continues the caller's page.
 * Pass nextCursor unchanged. A null cursor ends the list. */
export const directoryContinuationSchema = lazySchema(() =>
  z.strictObject({ cursor: referenceSchema }),
);
export type DirectoryContinuation = z.infer<typeof directoryContinuationSchema>;

/** GET /api/v3/teams/:teamId/environments/:environmentId may open an
 * environment outside the loaded pages. Keep its rights with the version. */
export const directoryAuthorizedLookupSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("authorized"),
    version: directoryEntrySchema,
  }),
);
export type DirectoryAuthorizedLookup = z.infer<
  typeof directoryAuthorizedLookupSchema
>;
