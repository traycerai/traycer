import { describe, expect, it } from "vitest";
import {
  connectorBindingDefinitionSchema,
  connectorBindingSchema,
  connectorUsageResponseSchema,
} from "@traycer/protocol/environment/connector-bindings";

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
