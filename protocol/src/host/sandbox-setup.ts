import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { z } from "zod";

export const SANDBOX_SETUP_OFFER_LINK_LIMIT = 8;

export const sandboxSetupRepositorySchema = lazySchema(() =>
  z.strictObject({ owner: z.string().min(1), repo: z.string().min(1) }),
);

export const sandboxSetupOfferLinksSchema = lazySchema(() =>
  z
    .array(z.string().min(1))
    .min(1)
    .max(SANDBOX_SETUP_OFFER_LINK_LIMIT)
    .refine(
      (ids) => new Set(ids).size === ids.length,
      "Setup tasks must be unique",
    ),
);

const offerCardSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("offer"),
      repository: sandboxSetupRepositorySchema,
      /** The ordinary task chat that produced this offer, when it has one. */
      originChatId: z.string().min(1).optional(),
      /** Origin host's local links for this chat and repository, newest last. */
      setupEpicIds: sandboxSetupOfferLinksSchema.optional(),
    })
    .refine(
      ({ originChatId, setupEpicIds }) =>
        setupEpicIds === undefined || originChatId !== undefined,
      "An offer's setup task link requires its origin chat",
    ),
);

/** The app reads the proposal on the viewer's sign-in to decide what to show. */
const reviewCardSchema = lazySchema(() =>
  z.object({
    kind: z.literal("review"),
    repository: sandboxSetupRepositorySchema,
    versionId: z.uuid(),
  }),
);

const taskCardSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [offerCardSchema, reviewCardSchema]),
);
export type SandboxSetupTaskCard = z.infer<typeof taskCardSchema>;

/** Checkout paths travel as ordinary Propose input. The account write takes repository identities. */
export const sandboxSetupProposalRepositoriesToolInputSchema = lazySchema(() =>
  z
    .array(sandboxSetupRepositorySchema.extend({ path: z.string().min(1) }))
    .min(1),
);
export type SandboxSetupProposalRepositoriesToolInput = z.infer<
  typeof sandboxSetupProposalRepositoriesToolInputSchema
>;

export const sandboxSetupToolSwitchSchema = lazySchema(() =>
  z.object({
    switchId: z.string().min(1),
    createdAt: z.number().int().nonnegative(),
    changes: z
      .array(
        z.object({
          tool: z.string().min(1),
          previous: z.string().min(1).nullable(),
          current: z.string().min(1).nullable(),
        }),
      )
      .min(1),
  }),
);
export type SandboxSetupToolSwitch = z.infer<
  typeof sandboxSetupToolSwitchSchema
>;

/** Record the link from an offer's ordinary chat to the task it opened. */
export const sandboxSetupRecordTaskStartedRequestSchema = lazySchema(() =>
  z.strictObject({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
    setupEpicId: z.string().min(1),
    repository: sandboxSetupRepositorySchema,
  }),
);
export type SandboxSetupRecordTaskStartedRequest = z.infer<
  typeof sandboxSetupRecordTaskStartedRequestSchema
>;

export const sandboxSetupRecordTaskStartedV10 = defineRpcContract({
  method: "sandboxSetup.recordTaskStarted",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: sandboxSetupRecordTaskStartedRequestSchema,
  responseSchema: lazySchema(() => z.strictObject({ ok: z.literal(true) })),
});

export const sandboxSetupSubscribeOpenRequestSchema = lazySchema(() =>
  z.object({ kind: z.literal("task"), epicId: z.string().min(1) }),
);
export type SandboxSetupSubscribeOpenRequest = z.infer<
  typeof sandboxSetupSubscribeOpenRequestSchema
>;

/** Each frame replaces the task view. Null clears it when setup is unavailable. */
export const sandboxSetupSubscribeServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("task"),
    hasBinaryPayload: z.literal(false),
    state: z
      .object({
        cards: z.array(taskCardSchema),
        /** Durable switch rows from the task's bounded chat history. */
        toolSwitches: z.array(sandboxSetupToolSwitchSchema),
      })
      .nullable(),
  }),
);
export type SandboxSetupSubscribeServerFrame = z.infer<
  typeof sandboxSetupSubscribeServerFrameSchema
>;

export const sandboxSetupSubscribeV10 = defineStreamRpcContract({
  method: "sandboxSetup.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: sandboxSetupSubscribeOpenRequestSchema,
  serverFrameSchema: sandboxSetupSubscribeServerFrameSchema,
  clientFrameSchema: lazySchema(() =>
    z.object({
      kind: z.literal("refresh"),
      hasBinaryPayload: z.literal(false),
    }),
  ),
});
