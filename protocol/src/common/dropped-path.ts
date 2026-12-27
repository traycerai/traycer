import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The attribute of a `code` mark that says which file a dropped path names.
 *
 * An attribute rather than a mark or a node of its own: an editor that does
 * not know it leaves it out and keeps the code, where an unknown mark is
 * refused and an unknown node is not drawn.
 */
export const DROPPED_PATH_ATTR = "droppedPath";

/**
 * The file a dropped path names. A drop from this computer is shown as inline
 * code, often shortened to the chat's folder, and the chat can later run on
 * another computer, so the shown text alone does not say where the file is.
 */
export const droppedPathSchema = lazySchema(() =>
  z.object({
    /** The computer the file was dropped on. */
    hostId: z.string().min(1),
    /** That computer's name at the drop; `null` when it was not known. */
    hostName: z.string().min(1).nullable(),
    /** The file's full path on that computer. */
    path: z.string().min(1),
    /** The text the drop inserted: the rest describes no other text. */
    text: z.string().min(1),
  }),
);
export type DroppedPath = z.infer<typeof droppedPathSchema>;

/**
 * The file that inline code names, or `null` when it names none that a drop
 * recorded. `run` is every code text node in a row, each with its
 * {@link DROPPED_PATH_ATTR} value: text typed or joined onto a path makes it
 * another path.
 */
export function droppedPathOfCodeRun(
  run: ReadonlyArray<{ readonly text: string; readonly droppedPath: unknown }>,
): DroppedPath | null {
  if (run.length !== 1) return null;
  const [{ text, droppedPath }] = run;
  const parsed = droppedPathSchema.safeParse(droppedPath);
  return parsed.success && parsed.data.text === text ? parsed.data : null;
}
