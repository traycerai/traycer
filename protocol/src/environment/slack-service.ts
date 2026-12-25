import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** What Slack's row in Settings says beyond the connectors list, whose released
 * readers take no new key: `GET …/connector-services/slack`. An environment has
 * one Slack workspace. */
export const slackServiceResponseSchema = lazySchema(() =>
  z.strictObject({
    /** Slack is not connected, and a bot waits for the workspace's admins. Finish
     * in Slack starts Connect again. */
    waiting: z
      .strictObject({
        /** What Copy request copies, word for word. */
        requestText: z.string().min(1).max(4_000),
      })
      .nullable(),
    /** The person who connected Slack has left, and no bot can be added until
     * someone connects it again. */
    connectAgain: z.boolean(),
    /** The names of bots that Slack has kept after they were removed here. */
    stillInSlack: z.array(z.string().min(1)),
  }),
);
export type SlackServiceResponse = z.infer<typeof slackServiceResponseSchema>;

export const slackServiceResponseReaderSchema = lazySchema(() =>
  slackServiceResponseSchema.strip().extend({
    waiting: z.object({ requestText: z.string().min(1) }).nullable(),
  }),
);
