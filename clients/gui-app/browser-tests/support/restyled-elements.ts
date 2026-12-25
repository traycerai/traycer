import type { CDPSession } from "@playwright/test";
import { z } from "zod";

/** Most elements a switch may restyle in the chat left and the chat shown together. */
export const RESTYLED_IN_CHATS = 60;

/**
 * Leaves nothing in the hosted chats to style. What a switch restyles without
 * this, less what it restyles with it, is what it restyles inside the chats.
 */
export const NOTHING_IN_CHATS =
  '[data-testid^="stable-tile-surface-record-"] > * { display: none !important; }';

const styleUpdateSchema = z.object({
  name: z.literal("UpdateLayoutTree"),
  args: z.object({ elementCount: z.number() }),
});

/** How many elements the page works the style of out again, in all, during `act`. */
export async function restyledDuring(
  cdp: CDPSession,
  act: () => Promise<void>,
): Promise<number> {
  let restyled = 0;
  const collect = (message: { readonly value: readonly unknown[] }): void => {
    for (const event of message.value) {
      const update = styleUpdateSchema.safeParse(event);
      if (update.success) restyled += update.data.args.elementCount;
    }
  };
  cdp.on("Tracing.dataCollected", collect);
  const done = new Promise<void>((resolve) => {
    cdp.once("Tracing.tracingComplete", () => resolve());
  });
  await cdp.send("Tracing.start", {
    traceConfig: { includedCategories: ["devtools.timeline"] },
    transferMode: "ReportEvents",
  });
  await act();
  await cdp.send("Tracing.end");
  await done;
  cdp.off("Tracing.dataCollected", collect);
  return restyled;
}
