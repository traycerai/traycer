import { describe, expect, it } from "vitest";
import {
  connectorBindingDefinitionSchema,
  connectorBindingSchema,
  connectorUsageResponseSchema,
} from "@traycer/protocol/environment/connector-bindings";
import { z } from "zod";

const binding = {
  id: "binding-1",
  environmentId: "environment-1",
  provider: "slack",
  installKey: "install-1",
  taskId: "task-1",
  botChatId: "bot-chat-1",
  botOwnerKey: "owner-1",
  scopeKey: "channel:C123",
  triggers: [
    {
      kind: "message",
      parameters: {
        keywords: ["build", "release"],
        includeBots: false,
        minimumScore: 0.75,
        optionalLabel: null,
      },
    },
  ],
  createdByUserId: "user-1",
  createdAt: "2026-12-11T10:00:00.000Z",
  updatedAt: "2026-12-11T10:00:00.000Z",
} as const;

describe("connector binding wire schemas", () => {
  it("reads a Jira disconnect count even without a shared installation", () => {
    const usage = { environmentId: binding.environmentId, installs: [] };
    for (const jiraDisconnectTriggers of [0, 3]) {
      const answer = { ...usage, jiraDisconnectTriggers };
      expect(connectorUsageResponseSchema.parse(answer)).toEqual(answer);
    }
    for (const jiraDisconnectTriggers of [-1, 1.5]) {
      expect(
        connectorUsageResponseSchema.safeParse({
          ...usage,
          jiraDisconnectTriggers,
        }).success,
      ).toBe(false);
    }
  });

  it("distinguishes complete usage from unknown counts and rejects partial lists", () => {
    const {
      taskId,
      botOwnerKey,
      botChatId,
      environmentId,
      provider,
      installKey,
    } = binding;
    const bots = [{ taskId, botOwnerKey, botChatId, title: "Release bot" }];
    const known = {
      provider,
      installKey,
      ownershipGeneration: "generation-1",
      bots,
      complete: true,
      total: 1,
    };
    const incomplete = {
      provider: "github",
      installKey: "install-2",
      bots: [],
      complete: false,
      total: null,
    };
    const directIncomplete = {
      provider,
      installKey,
      ownershipGeneration: "generation-2",
      bots: [],
      complete: false,
      total: null,
    };
    const answer = {
      environmentId,
      installs: [known, directIncomplete, incomplete],
    };
    expect(connectorUsageResponseSchema.parse(answer)).toEqual(answer);
    expect(
      connectorUsageResponseSchema.parse({
        environmentId,
        installs: [
          {
            provider,
            installKey,
            bots,
            complete: true,
            total: 1,
          },
        ],
      }),
    ).toEqual({
      environmentId,
      installs: [{ provider, installKey, bots, complete: true, total: 1 }],
    });
    for (const invalid of [
      { ...incomplete, total: 0 },
      { ...incomplete, bots },
      { ...directIncomplete, bots },
      { ...known, total: 2 },
      { ...known, provider: "telegram" },
      { ...known, provider: "webhook" },
      { ...known, ownershipGeneration: "" },
    ]) {
      expect(
        connectorUsageResponseSchema.safeParse({
          environmentId,
          installs: [invalid],
        }).success,
      ).toBe(false);
    }
  });

  it("keeps a bot of the usage answer whose computer a newer server describes further", () => {
    const { taskId, botOwnerKey, botChatId, environmentId } = binding;
    const { provider, installKey } = binding;
    const bot = { taskId, botOwnerKey, botChatId, title: "Release bot" };
    const computer = { name: "Laptop", offSince: null };
    const parsed = connectorUsageResponseSchema.parse({
      environmentId,
      installs: [
        {
          provider,
          installKey,
          bots: [
            { ...bot, computer },
            { ...bot, computer: { ...computer, kind: "laptop" } },
          ],
          complete: true,
          total: 2,
        },
      ],
    });

    expect(parsed.installs[0]?.bots).toEqual([{ ...bot, computer }, bot]);
  });

  it("requires the full environment, task, bot, and owner address", () => {
    expect(connectorBindingSchema.parse(binding)).toEqual(binding);
    for (const addressKey of [
      "environmentId",
      "taskId",
      "botChatId",
      "botOwnerKey",
    ] as const) {
      const { [addressKey]: _addressPart, ...missingAddressPart } = binding;
      expect(connectorBindingSchema.safeParse(missingAddressPart).success).toBe(
        false,
      );
    }
  });

  it("keeps trigger values JSON scalars or bounded scalar lists and rejects unknown keys", () => {
    expect(connectorBindingSchema.safeParse(binding).success).toBe(true);
    expect(
      connectorBindingSchema.safeParse({
        ...binding,
        unknown: "not in the contract",
      }).success,
    ).toBe(false);
    expect(
      connectorBindingSchema.safeParse({
        ...binding,
        triggers: [{ kind: "message", parameters: { nested: { value: 1 } } }],
      }).success,
    ).toBe(false);
  });

  it("enforces parameter-count, list-length, string-length, and encoded-size limits", () => {
    const sixtyFourParameters = Object.fromEntries(
      Array.from({ length: 64 }, (_, index) => [`parameter-${index}`, true]),
    );
    expect(
      connectorBindingSchema.safeParse({
        ...binding,
        triggers: [{ kind: "message", parameters: sixtyFourParameters }],
      }).success,
    ).toBe(true);
    expect(
      connectorBindingSchema.safeParse({
        ...binding,
        triggers: [
          {
            kind: "message",
            parameters: { ...sixtyFourParameters, overflow: true },
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      connectorBindingSchema.safeParse({
        ...binding,
        triggers: [
          {
            kind: "message",
            parameters: { values: Array.from({ length: 65 }, () => "x") },
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      connectorBindingSchema.safeParse({
        ...binding,
        triggers: [
          { kind: "message", parameters: { value: "x".repeat(2_049) } },
        ],
      }).success,
    ).toBe(false);
    expect(
      connectorBindingSchema.safeParse({
        ...binding,
        triggers: [
          {
            kind: "message",
            parameters: Object.fromEntries(
              Array.from({ length: 33 }, (_, index) => [
                `parameter-${index}`,
                "x".repeat(2_048),
              ]),
            ),
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("describes typed trigger parameters and whether a conversation must already exist", () => {
    const definition = {
      scopeKinds: ["channel"],
      triggers: [
        {
          kind: "message",
          label: "New message",
          sender: "human",
          requiresExistingConversation: true,
          addressesBot: true,
          parameters: [
            { key: "text", type: "string", required: true },
            { key: "priority", type: "number", required: false },
            { key: "mentionBot", type: "boolean", required: false },
            { key: "keywords", type: "string-list", required: false },
          ],
        },
      ],
    } as const;
    expect(connectorBindingDefinitionSchema.parse(definition)).toEqual(
      definition,
    );
    expect(
      connectorBindingDefinitionSchema.safeParse({
        ...definition,
        triggers: [
          {
            ...definition.triggers[0],
            requiresExistingConversation: false,
            addressesBot: false,
          },
        ],
      }).success,
    ).toBe(true);
    const {
      requiresExistingConversation: _requiresExistingConversation,
      ...missingConversationPolicy
    } = definition.triggers[0];
    expect(
      connectorBindingDefinitionSchema.safeParse({
        ...definition,
        triggers: [missingConversationPolicy],
      }).success,
    ).toBe(false);
    const { addressesBot: _addressesBot, ...missingBotAddressingPolicy } =
      definition.triggers[0];
    expect(
      connectorBindingDefinitionSchema.safeParse({
        ...definition,
        triggers: [missingBotAddressingPolicy],
      }).success,
    ).toBe(false);
    expect(
      connectorBindingDefinitionSchema.safeParse({
        ...definition,
        triggers: [
          {
            ...definition.triggers[0],
            defaultReplyToVendor: true,
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      connectorBindingDefinitionSchema.safeParse({
        ...definition,
        triggers: [
          {
            ...definition.triggers[0],
            parameters: [{ key: "unknown", type: "object", required: true }],
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      connectorBindingSchema.safeParse({ ...binding, replyToVendor: true })
        .success,
    ).toBe(false);
  });
});

describe("what each bot listens to, on the usage answer", () => {
  const bot = {
    taskId: "task-1",
    botOwnerKey: "owner-1",
    botChatId: "bot-chat-1",
    title: "Release bot",
  };
  const row = {
    provider: "sentry",
    installKey: "install-1",
    complete: true,
    total: 1,
    bots: [bot],
  };
  const listening = {
    ...bot,
    triggers: [{ bindingId: "binding-1", line: "All projects" }],
    lastEvent: {
      at: "2026-12-12T08:30:00+02:00",
      chatId: "chat-9",
      deliveryId: "delivery-1",
    },
    canEdit: false,
  };
  const paused = { ...listening, paused: true };
  const fullRow = {
    ...row,
    connectedBy: "user-1",
    moreBots: true,
    bots: [listening],
  };
  const answer = (usageRow: object) => ({
    environmentId: "environment-1",
    installs: [usageRow],
  });

  it("accepts a separate disconnect preview without leaking hidden names", () => {
    const place = { environmentId: "environment-2", names: ["Review bot"] };
    const preview = { visible: [place], hiddenCount: 1 };
    const written = answer({
      ...row,
      complete: false,
      total: null,
      bots: [],
      affectedBots: preview,
    });
    expect(connectorUsageResponseSchema.parse(written)).toEqual(written);
    for (const affectedBots of [
      { ...preview, hiddenCount: -1 },
      { ...preview, hiddenCount: 1.5 },
      { ...preview, hiddenNames: ["Private bot"] },
      { ...preview, visible: [{ ...place, names: [""] }] },
    ]) {
      expect(
        connectorUsageResponseSchema.safeParse(answer({ ...row, affectedBots }))
          .success,
      ).toBe(false);
    }
  });

  it("is read when sent and left out when not", () => {
    for (const written of [
      answer(row),
      answer(fullRow),
      answer({ ...fullRow, bots: [paused] }),
    ]) {
      expect(connectorUsageResponseSchema.parse(written)).toEqual(written);
    }
    expect(
      connectorUsageResponseSchema.safeParse(
        answer({ ...fullRow, moreBots: false }),
      ).success,
    ).toBe(false);
  });

  it("distinguishes unknown, never active and active bots in one answer", () => {
    const at = "2026-12-12T08:30:00+02:00";
    const written = answer({
      ...row,
      total: 3,
      bots: [
        bot,
        { ...bot, botChatId: "new", activity: { lastAt: null, addedAt: at } },
        {
          ...bot,
          botChatId: "active",
          activity: { lastAt: at, addedAt: null },
        },
      ],
    });
    expect(connectorUsageResponseSchema.parse(written)).toEqual(written);
    for (const activity of [
      { lastAt: at },
      { addedAt: null, lastAt: "yesterday" },
      { lastAt: null, addedAt: null, extra: true },
    ]) {
      expect(
        connectorUsageResponseSchema.safeParse(
          answer({ ...row, bots: [{ ...bot, activity }] }),
        ).success,
      ).toBe(false);
    }
  });

  it("keeps a bot with no event yet apart from a bot that wasn't asked about", () => {
    const [before, unasked] = [{ ...bot, lastEvent: null }, bot].map(
      (listed) =>
        connectorUsageResponseSchema.parse(answer({ ...row, bots: [listed] }))
          .installs[0]?.bots[0],
    );

    expect(before).toHaveProperty("lastEvent", null);
    expect(unasked).not.toHaveProperty("lastEvent");
  });

  // Why the server waits for the app to ask: the app's reader is strict.
  it("is refused whole by an app from before these fields", () => {
    const earlier = z.strictObject({
      environmentId: z.string(),
      installs: z.array(
        z.strictObject({
          provider: z.string(),
          installKey: z.string(),
          complete: z.literal(true),
          total: z.number(),
          bots: z.array(
            z.strictObject({
              taskId: z.string(),
              botOwnerKey: z.string(),
              botChatId: z.string(),
              title: z.string(),
            }),
          ),
        }),
      ),
    });

    expect(earlier.safeParse(answer(row)).success).toBe(true);
    for (const later of [
      { ...row, connectedBy: "user-1" },
      { ...row, moreBots: true },
      { ...row, bots: [{ ...bot, canEdit: true }] },
      { ...row, bots: [{ ...bot, paused: true }] },
      { ...row, bots: [{ ...bot, activity: { lastAt: null, addedAt: null } }] },
    ]) {
      expect(
        connectorUsageResponseSchema.safeParse(answer(later)).success,
      ).toBe(true);
      expect(earlier.safeParse(answer(later)).success).toBe(false);
    }
  });
});
