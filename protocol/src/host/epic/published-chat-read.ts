import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  listCloudChatPayloadsResponseSchema,
  resolveCloudChatHeadResponseSchema,
} from "./cloud-chat";

/** The head field of a composite published read. Hash its exact wire bytes
 * so the acknowledgement binds the payload list as well as the part set. */
export const publishedChatManifestSchema = lazySchema(() =>
  z.strictObject({
    resolved: resolveCloudChatHeadResponseSchema,
    payloads: listCloudChatPayloadsResponseSchema,
    ownerEpoch: z.number().int().nonnegative(),
  }),
);
