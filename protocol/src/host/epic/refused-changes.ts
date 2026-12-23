import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Changes a person made without a connection that the server refused once they
 * were sent. The host answered them as saved, so it reports them until the
 * person dismisses them. Only the person who made a change is told.
 */

/** The most refused changes one status frame carries, the newest first. */
export const REFUSED_CHANGES_MAX = 20;

export const refusedChangeSchema = lazySchema(() =>
  z.object({
    /** Stays the same across reconnects and host restarts. */
    id: z.string().min(1),
    /** The document's or task's title; `null` when it is not known. */
    name: z.string().nullable(),
    /** The whole text of a refused comment; `null` for any other change. */
    commentText: z.string().nullable(),
  }),
);
export type RefusedChange = z.infer<typeof refusedChangeSchema>;

export const refusedChangesDismissRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    ids: z.array(z.string().min(1)).min(1).max(REFUSED_CHANGES_MAX),
  }),
);
export type RefusedChangesDismissRequest = z.infer<
  typeof refusedChangesDismissRequestSchema
>;

/** An id that is already gone is not an error. */
export const refusedChangesDismissResponseSchema = lazySchema(() =>
  z.object({}),
);
export type RefusedChangesDismissResponse = z.infer<
  typeof refusedChangesDismissResponseSchema
>;
