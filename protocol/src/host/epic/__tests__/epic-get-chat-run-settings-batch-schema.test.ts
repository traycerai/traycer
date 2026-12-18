import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS,
  getChatRunSettingsBatchRequestSchema,
  getChatRunSettingsBatchResponseSchemaV22,
} from "@traycer/protocol/host/epic/chat-records";

describe("epic.getChatRunSettingsBatch", () => {
  const line = hostRpcRegistry["epic.getChatRunSettingsBatch"][2];
  const v22 = line.versions[2].contract;

  it("registers @2.2 only as an optional unsupported-degrade method", () => {
    expect(v22.method).toBe("epic.getChatRunSettingsBatch");
    expect(v22.schemaVersion).toEqual({ major: 2, minor: 2 });
    expect(line.latestMinor).toBe(2);
    expect(Object.keys(line.versions)).toEqual(["2"]);
    expect(line.versions[2].upgradeFromPreviousVersion).toBeNull();
    expect(hostRpcRegistry["epic.getChatRunSettingsBatch"].degrade).toEqual({
      kind: "unsupported",
    });
    expect(v22.requestSchema).toBe(getChatRunSettingsBatchRequestSchema);
    expect(v22.responseSchema).toBe(getChatRunSettingsBatchResponseSchemaV22);
  });

  it("round-trips a request at the id cap", () => {
    const chatIds = Array.from(
      { length: GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS },
      (_unused, index) => `chat-${String(index)}`,
    );
    expect(
      getChatRunSettingsBatchRequestSchema.parse({
        epicId: "epic-1",
        chatIds,
      }),
    ).toEqual({ epicId: "epic-1", chatIds });
  });

  it("rejects more than 50 chat ids", () => {
    const chatIds = Array.from(
      { length: GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS + 1 },
      (_unused, index) => `chat-${String(index)}`,
    );
    expect(
      getChatRunSettingsBatchRequestSchema.safeParse({
        epicId: "epic-1",
        chatIds,
      }).success,
    ).toBe(false);
  });

  it("rejects an empty chatIds list", () => {
    expect(
      getChatRunSettingsBatchRequestSchema.safeParse({
        epicId: "epic-1",
        chatIds: [],
      }).success,
    ).toBe(false);
  });

  it("round-trips entries with a live settings tuple and a null", () => {
    const parsed = getChatRunSettingsBatchResponseSchemaV22.parse({
      entries: [
        {
          chatId: "chat-owned",
          settings: {
            harnessId: "claude",
            model: "sonnet",
            permissionMode: "full_access",
            reasoningEffort: null,
            serviceTier: null,
            agentMode: "regular",
            profileId: null,
          },
        },
        { chatId: "chat-null", settings: null },
      ],
    });
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]?.settings?.harnessId).toBe("claude");
    expect(parsed.entries[1]?.settings).toBeNull();
  });
});
