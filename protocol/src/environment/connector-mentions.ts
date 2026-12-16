import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const connectorMentionProviderSchema = lazySchema(() =>
  z.enum(["github", "gitlab", "jira", "linear"]),
);
const identifier = lazySchema(() => z.string().min(1).max(255));
const narrow = lazySchema(() =>
  z.strictObject({
    installKey: identifier,
    scopeKeys: z.array(identifier).min(1).max(128),
  }),
);

/** A narrowed provider can have no scopes on any current installation.
 * Only the editor can choose where to enable it again. */
export const connectorMentionChoiceSchema = lazySchema(() =>
  z.strictObject({
    provider: connectorMentionProviderSchema,
    state: z.enum(["everywhere", "narrowed", "removed"]),
    scopes: z
      .array(z.strictObject({ installKey: identifier, scopeKey: identifier }))
      .max(128),
  }),
);
export type ConnectorMentionChoice = z.infer<
  typeof connectorMentionChoiceSchema
>;

/** [] removes, ["all"] restores, otherwise replace the selected scopes.
 * Only GitHub has multiple live installations. */
export const connectorMentionUpdateSchema = lazySchema(() =>
  z
    .strictObject({
      taskId: identifier,
      botOwnerKey: identifier,
      botChatId: identifier,
      provider: connectorMentionProviderSchema,
      installKey: identifier,
      scopeKeys: z.array(identifier).max(128),
      otherInstalls: z.array(narrow).min(1).max(99).optional(),
    })
    .refine((update) => {
      if (
        update.otherInstalls &&
        (update.provider !== "github" || !update.scopeKeys.length)
      )
        return false;
      const selections = [update, ...(update.otherInstalls ?? [])];
      const keys = selections.flatMap((s) => s.scopeKeys);
      return (
        new Set(selections.map((s) => s.installKey)).size ===
          selections.length &&
        keys.length <= 128 &&
        new Set(keys).size === keys.length &&
        (!keys.includes("all") || keys.length === 1)
      );
    }),
);
export type ConnectorMentionUpdate = z.infer<
  typeof connectorMentionUpdateSchema
>;

export const connectorMentionsResponseSchema = lazySchema(() =>
  z.object({ mentions: z.array(connectorMentionChoiceSchema).max(4) }),
);
