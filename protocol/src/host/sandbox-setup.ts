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
  z.object({
    kind: z.literal("offer"),
    repository: sandboxSetupRepositorySchema,
    /** The ordinary task chat that produced this offer, when it has one. */
    originChatId: z.string().min(1).optional(),
    /** Origin host's local links for this task and repository, newest last. */
    setupEpicIds: sandboxSetupOfferLinksSchema.optional(),
  }),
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

/** Record the link from a task's repository offer to the setup task it opened. */
export const sandboxSetupRecordTaskStartedRequestSchema = lazySchema(() =>
  z.strictObject({
    epicId: z.string().min(1),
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

const toolSwitchSchemaV10 = lazySchema(() =>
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

/**
 * FROZEN. A 1.0 reader requires `toolSwitches` and drops a frame without it,
 * cards and all, so a host sends it an empty list.
 */
const subscribeServerFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("task"),
    hasBinaryPayload: z.literal(false),
    state: z
      .object({
        cards: z.array(taskCardSchema),
        toolSwitches: z.array(toolSwitchSchemaV10),
      })
      .nullable(),
  }),
);
export type SandboxSetupSubscribeServerFrameV10 = z.infer<
  typeof subscribeServerFrameSchemaV10
>;

/**
 * The running version, once this host's sandbox-wide tools are switched to
 * it. Set when the version arrives here and unchanged by later starts.
 */
const selectedSetupSchema = lazySchema(() =>
  z.object({
    versionId: z.uuid(),
    /** Epoch milliseconds on the host's clock. */
    switchedAt: z.number().int().nonnegative(),
    /** Empty when the version changed no tool. */
    changes: z.array(
      z.object({
        tool: z.string().min(1),
        previous: z.string().min(1).nullable(),
        current: z.string().min(1).nullable(),
      }),
    ),
  }),
);
export type SandboxSetupSelected = z.infer<typeof selectedSetupSchema>;

const subscribeServerFrameSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("task"),
    hasBinaryPayload: z.literal(false),
    state: z
      .object({
        cards: z.array(taskCardSchema),
        /** Null when not switched, or not known; a 1.0 host never sends it. */
        selected: selectedSetupSchema.nullable().default(null),
      })
      .nullable(),
  }),
);
export type SandboxSetupSubscribeServerFrameV11 = z.infer<
  typeof subscribeServerFrameSchemaV11
>;

/** A repository of the setup that this sandbox's current start has not downloaded. */
const failedRepositorySchema = lazySchema(() =>
  z.object({
    /**
     * Stays the same while the start's further tries fail for this reason. A
     * failure after a download, a later start or a changed setup has its own.
     */
    failureId: z.string().min(1),
    repository: sandboxSetupRepositorySchema,
    reason: z.enum([
      "reconnect-needed",
      "access-needed",
      "conflict",
      "interrupted",
    ]),
  }),
);
export type SandboxSetupFailedRepository = z.infer<
  typeof failedRepositorySchema
>;

/** Each frame replaces the task view. Null clears it when setup is unavailable. */
export const sandboxSetupSubscribeServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("task"),
    hasBinaryPayload: z.literal(false),
    state: z
      .object({
        cards: z.array(taskCardSchema),
        /** Null when not switched, or not known; a 1.0 host never sends it. */
        selected: selectedSetupSchema.nullable().default(null),
        /** Empty for a viewer without a seat on this sandbox; a host before 1.2 never sends it. */
        failedRepositories: z.array(failedRepositorySchema).default([]),
      })
      .nullable(),
  }),
);
export type SandboxSetupSubscribeServerFrame = z.infer<
  typeof sandboxSetupSubscribeServerFrameSchema
>;

const subscribeClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("refresh"),
    hasBinaryPayload: z.literal(false),
  }),
);

export const sandboxSetupSubscribeV10 = defineStreamRpcContract({
  method: "sandboxSetup.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: sandboxSetupSubscribeOpenRequestSchema,
  serverFrameSchema: subscribeServerFrameSchemaV10,
  clientFrameSchema: subscribeClientFrameSchema,
});

/** 1.1 retires `state.toolSwitches`, drawn in every chat, for `state.selected`. */
export const sandboxSetupSubscribeV11 = defineStreamRpcContract({
  method: "sandboxSetup.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: sandboxSetupSubscribeOpenRequestSchema,
  serverFrameSchema: subscribeServerFrameSchemaV11,
  clientFrameSchema: subscribeClientFrameSchema,
});

/** 1.2 adds `state.failedRepositories`. */
export const sandboxSetupSubscribeV12 = defineStreamRpcContract({
  method: "sandboxSetup.subscribe",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: sandboxSetupSubscribeOpenRequestSchema,
  serverFrameSchema: sandboxSetupSubscribeServerFrameSchema,
  clientFrameSchema: subscribeClientFrameSchema,
});
