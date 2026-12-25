import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** The connector that an "Add to a bot" link of the dashboard names. */
export const connectorLinkSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("connectorLink"),
    environmentId: z.string().regex(/^env_[0-9A-HJKMNP-TV-Z]{26}$/),
    catalogueId: z.string().regex(/^[a-z0-9-]{1,64}$/),
  }),
);
export type ConnectorLink = z.infer<typeof connectorLinkSchema>;

/**
 * Reads `<scheme>://connector/open?environment=<id>&service=<id>`, and nothing
 * else.
 */
export function parseConnectorLink(
  url: string,
  scheme: string,
): ConnectorLink | null {
  // Compare the original text, as `parseChatLink` does.
  const prefix = `${scheme}://connector/open?environment=`;
  if (!url.startsWith(prefix)) return null;
  const ids = url.slice(prefix.length).split("&service=");
  if (ids.length !== 2) return null;
  const [environmentId, catalogueId] = ids;
  const link = connectorLinkSchema.safeParse({
    kind: "connectorLink",
    environmentId,
    catalogueId,
  });
  return link.success ? link.data : null;
}
