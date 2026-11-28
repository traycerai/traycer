import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";

export const taskKindSchema = z.enum(["task", "factory"]);
export const factoryBadgeColorSchema = z.enum([
  "blue",
  "green",
  "amber",
  "purple",
  "pink",
  "red",
]);
export const setTaskKindRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    kind: taskKindSchema,
    badgeColor: factoryBadgeColorSchema.nullable(),
    contactChatId: z.string().min(1).nullable(),
  }),
);
export type SetTaskKindRequest = z.infer<typeof setTaskKindRequestSchema>;
export const setTaskStatusLineRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    statusLine: z.string().max(80).nullable(),
  }),
);
export type SetTaskStatusLineRequest = z.infer<
  typeof setTaskStatusLineRequestSchema
>;
const taskMetadataMutationResponseSchema = lazySchema(() => z.object({}));
export const epicSetTaskKindV10 = defineRpcContract({
  method: "epic.setTaskKind",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: setTaskKindRequestSchema,
  responseSchema: taskMetadataMutationResponseSchema,
});
export const epicSetTaskStatusLineV10 = defineRpcContract({
  method: "epic.setTaskStatusLine",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: setTaskStatusLineRequestSchema,
  responseSchema: taskMetadataMutationResponseSchema,
});
