import { describe, expect, it } from "vitest";
import {
  connectorBotAudienceQuerySchema,
  connectorBotAudienceResponseSchema,
  connectorBotAudienceResponseReaderSchema,
  connectorBotAudienceSchema,
  connectorBotAudienceWriteSchema,
} from "@traycer/protocol/environment/connector-bot-audience";

const query = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "bot-chat-1",
} as const;

describe("connector bot audience schemas", () => {
  it("accepts both audience values and nullable update timestamps", () => {
    for (const audience of ["bot_access", "environment"] as const) {
      expect(connectorBotAudienceSchema.parse(audience)).toBe(audience);
      expect(
        connectorBotAudienceResponseSchema.parse({
          audience,
          updatedAt: null,
        }),
      ).toEqual({ audience, updatedAt: null });
      expect(
        connectorBotAudienceWriteSchema.parse({
          ...query,
          audience,
          updatedAt: "2026-12-12T08:30:00.000Z",
        }),
      ).toEqual({
        ...query,
        audience,
        updatedAt: "2026-12-12T08:30:00.000Z",
      });
    }
  });

  it("saves and reads back anyone, beside the audience an older app reads", () => {
    expect(
      connectorBotAudienceWriteSchema.parse({
        ...query,
        audience: "anyone",
        updatedAt: null,
      }).audience,
    ).toBe("anyone");
    const answer = {
      audience: "environment",
      whoCanMessage: "anyone",
      updatedAt: null,
    };
    expect(connectorBotAudienceResponseReaderSchema.parse(answer)).toEqual(
      answer,
    );
    expect(
      connectorBotAudienceResponseReaderSchema.safeParse({
        ...answer,
        audience: "anyone",
      }).success,
    ).toBe(false);
  });

  it("requires nonempty offset-aware timestamps when updatedAt is present", () => {
    for (const updatedAt of ["", "2026-12-12T08:30:00", "not-a-timestamp"]) {
      expect(
        connectorBotAudienceResponseSchema.safeParse({
          audience: "environment",
          updatedAt,
        }).success,
      ).toBe(false);
      expect(
        connectorBotAudienceWriteSchema.safeParse({
          ...query,
          audience: "environment",
          updatedAt,
        }).success,
      ).toBe(false);
    }

    const updatedAt = "2026-12-12T14:00:00+05:30";
    expect(
      connectorBotAudienceResponseSchema.parse({
        audience: "environment",
        updatedAt,
      }),
    ).toEqual({ audience: "environment", updatedAt });
  });

  it("requires the complete task and bot key identity", () => {
    expect(connectorBotAudienceQuerySchema.parse(query)).toEqual(query);
    for (const identityKey of ["taskId", "botOwnerKey", "botChatId"] as const) {
      const { [identityKey]: _identityPart, ...incompleteQuery } = query;
      expect(
        connectorBotAudienceQuerySchema.safeParse(incompleteQuery).success,
      ).toBe(false);
      expect(
        connectorBotAudienceWriteSchema.safeParse({
          ...incompleteQuery,
          audience: "bot_access",
          updatedAt: null,
        }).success,
      ).toBe(false);
    }
  });

  it("keeps query, write, and response boundaries strict", () => {
    expect(
      connectorBotAudienceQuerySchema.safeParse({
        ...query,
        credentials: { token: "private" },
      }).success,
    ).toBe(false);
    expect(
      connectorBotAudienceWriteSchema.safeParse({
        ...query,
        audience: "environment",
        updatedAt: null,
        credentials: { token: "private" },
      }).success,
    ).toBe(false);
    expect(
      connectorBotAudienceResponseSchema.safeParse({
        audience: "environment",
        updatedAt: null,
        taskId: query.taskId,
      }).success,
    ).toBe(false);
  });

  it("rejects environment identity on the bot-key query and write", () => {
    expect(
      connectorBotAudienceQuerySchema.safeParse({
        ...query,
        environmentId: "environment-1",
      }).success,
    ).toBe(false);
    expect(
      connectorBotAudienceWriteSchema.safeParse({
        ...query,
        environmentId: "environment-1",
        audience: "environment",
        updatedAt: null,
      }).success,
    ).toBe(false);
  });

  it("strips additive response fields in the reader", () => {
    expect(
      connectorBotAudienceResponseReaderSchema.parse({
        audience: "bot_access",
        updatedAt: null,
        futurePolicy: "ignored by this reader",
      }),
    ).toEqual({ audience: "bot_access", updatedAt: null });
  });

  it("rejects audience values outside the two supported scopes", () => {
    expect(connectorBotAudienceSchema.safeParse("provider").success).toBe(
      false,
    );
    expect(
      connectorBotAudienceResponseSchema.safeParse({
        audience: "provider",
        updatedAt: null,
      }).success,
    ).toBe(false);
    expect(
      connectorBotAudienceWriteSchema.safeParse({
        ...query,
        audience: "provider",
        updatedAt: null,
      }).success,
    ).toBe(false);
  });
});
