import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-rpc";

export const CHAT_NEXT_STEPS_TOOL_NAME = "traycer_set_next_steps";
export const CHAT_NEXT_STEPS_BLOCK_PREFIX = "next-steps:";

export function isChatNextStepsBlock(
  toolName: string,
  blockId: string,
): boolean {
  return (
    toolName === CHAT_NEXT_STEPS_TOOL_NAME &&
    blockId.startsWith(CHAT_NEXT_STEPS_BLOCK_PREFIX)
  );
}

export const CHAT_SUBSCRIBE_LIVE_NEXT_STEPS_MINOR = 62;

export function chatSubscribeSupportsLiveNextSteps(
  version: SchemaVersion | null,
): boolean {
  return (
    version?.major === 1 &&
    version.minor >= CHAT_SUBSCRIBE_LIVE_NEXT_STEPS_MINOR
  );
}

export const chatNextStepOfferSchema = lazySchema(() =>
  z.object({ id: z.string().min(1), steps: z.array(z.string()).min(1).max(3) }),
);
export type ChatNextStepOffer = z.infer<typeof chatNextStepOfferSchema>;

export const chatNextStepSelectionSchema = lazySchema(() =>
  z.object({
    id: z.string().min(1),
    stepIndex: z.number().int().min(0).max(2),
  }),
);
export type ChatNextStepSelection = z.infer<typeof chatNextStepSelectionSchema>;

export const chatNextStepOutcomeSchema = lazySchema(() =>
  z.object({ id: z.string().min(1), at: z.number() }).and(
    z.discriminatedUnion("outcome", [
      z.object({
        outcome: z.literal("used"),
        stepIndex: z.number().int().min(0).max(2),
      }),
      z.object({ outcome: z.enum(["replaced", "takenBack", "dismissed"]) }),
    ]),
  ),
);
export type ChatNextStepOutcome = z.infer<typeof chatNextStepOutcomeSchema>;
