import { describe, expect, it } from "vitest";
import {
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
  isRpcErrorCode,
} from "@traycer/protocol/framework/index";
import { check } from "@traycer/protocol/framework/compatibility-checker";
import type { ConnectionManifest } from "@traycer/protocol/framework/ws-protocol";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  epicCreateChatUpgradeV10ToV11,
  epicCreateChatUpgradeV11ToV12,
  epicCreateChatV10,
  epicCreateChatV11,
  epicCreateChatV12,
} from "@traycer/protocol/host/epic/contracts";
import {
  createChatForkSourceAssistantBoundarySchema,
  createChatForkSourceLatestCheckpointBoundarySchema,
  createChatForkSourceSchemaV11,
  createChatRequestSchemaV11,
} from "@traycer/protocol/host/epic/unary-schemas";

/**
 * `epic.createChat@1.1` carries the `sourceOwnerUserId` fork-owner hint on its
 * PRECISE-boundary variant, not a separate `1.2`.
 *
 * The hint originally landed as a `1.2`, on the stated premise that
 * "`epic.createChat@1.1` is already in released hosts". That premise was
 * false: the newest released baseline (`host-v1.1.11`, commit c785d864)
 * reports `epic.createChat` at `latestMinor: 0` - confirmed against the tag's
 * own `registry.ts`, not just its published surface asset. Only `1.0` ever
 * shipped, so `1.1` was still free to grow and the extra minor bought nothing.
 *
 * `1.0` IS released, so the split between `createChatForkSourceSchema` (1.0's
 * untagged shape) and the tagged union below is real and stays.
 */

const manifestV10: ConnectionManifest = {
  "epic.createChat": { major: 1, minor: 0 },
};
const manifestV11: ConnectionManifest = {
  "epic.createChat": { major: 1, minor: 1 },
};

describe("epic.createChat rides the optional channel", () => {
  it("is not in RELEASED_FLOOR_METHOD_NAMES", () => {
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain("epic.createChat");
  });

  it("advertises on the optional manifest at its latest minor, not the floor manifest", () => {
    const split = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    expect(split.optionalManifest["epic.createChat"]).toEqual({
      major: 1,
      minor: 9,
    });
    expect(split.manifest["epic.createChat"]).toBeUndefined();
  });
});

describe("epic.createChat V11<->V10 negotiation bridges", () => {
  it("bridges a V11 host talking to a V10 peer, in both directions", () => {
    expect(check(hostRpcRegistry, manifestV11, manifestV10, "host")).toEqual({
      ok: true,
    });
    expect(check(hostRpcRegistry, manifestV11, manifestV10, "client")).toEqual({
      ok: true,
    });
    expect(check(hostRpcRegistry, manifestV10, manifestV11, "host")).toEqual({
      ok: true,
    });
    expect(check(hostRpcRegistry, manifestV10, manifestV11, "client")).toEqual({
      ok: true,
    });
  });
});

describe("epic.createChat registry line shape", () => {
  it("keeps minors 0, 1 and 2 registered", () => {
    const line = hostRpcRegistry["epic.createChat"][1];
    expect(line.versions[0].contract).toBe(epicCreateChatV10);
    expect(line.versions[1].contract).toBe(epicCreateChatV11);
    expect(line.versions[2].contract).toBe(epicCreateChatV12);
  });

  it("chains 1.0 -> 1.1 through epicCreateChatUpgradeV10ToV11, and 1.1 -> 1.2 through epicCreateChatUpgradeV11ToV12", () => {
    const line = hostRpcRegistry["epic.createChat"][1];
    expect(line.versions[1].upgradeFromPreviousVersion).toBe(
      epicCreateChatUpgradeV10ToV11,
    );
    expect(line.versions[2].upgradeFromPreviousVersion).toBe(
      epicCreateChatUpgradeV11ToV12,
    );
    expect(line.versions[0].upgradeFromPreviousVersion).toBeNull();
  });
});

describe("createChatForkSourceAssistantBoundarySchema carries the owner hint", () => {
  const base = {
    boundary: "assistantMessage" as const,
    sourceChatId: "chat-1",
    assistantMessageId: "msg-1",
  };

  it("defaults sourceOwnerUserId to null when the field is absent", () => {
    const result = createChatForkSourceAssistantBoundarySchema.parse(base);
    expect(result.sourceOwnerUserId).toBeNull();
  });

  it("round-trips an explicit sourceOwnerUserId string", () => {
    const result = createChatForkSourceAssistantBoundarySchema.parse({
      ...base,
      sourceOwnerUserId: "user-42",
    });
    expect(result.sourceOwnerUserId).toBe("user-42");
  });

  it("rejects an empty-string sourceOwnerUserId", () => {
    const result = createChatForkSourceAssistantBoundarySchema.safeParse({
      ...base,
      sourceOwnerUserId: "",
    });
    expect(result.success).toBe(false);
  });

  it("accepts an explicit null sourceOwnerUserId", () => {
    const result = createChatForkSourceAssistantBoundarySchema.safeParse({
      ...base,
      sourceOwnerUserId: null,
    });
    expect(result.success).toBe(true);
  });

  it("still rejects a payload missing the required boundary fields", () => {
    const result = createChatForkSourceAssistantBoundarySchema.safeParse({
      boundary: "assistantMessage",
      sourceChatId: "chat-1",
    });
    expect(result.success).toBe(false);
  });
});

describe("the `latest` arm still requires sourceOwnerUserId explicitly", () => {
  const latest = {
    boundary: "latest" as const,
    sourceChatId: "chat-1",
    sourceOwnerUserId: "user-42",
  };

  it("parses when the field is present", () => {
    expect(
      createChatForkSourceLatestCheckpointBoundarySchema.safeParse(latest)
        .success,
    ).toBe(true);
  });

  it("FAILS when sourceOwnerUserId is omitted - it has no default", () => {
    const { sourceOwnerUserId: _omitted, ...withoutOwner } = latest;
    expect(
      createChatForkSourceLatestCheckpointBoundarySchema.safeParse(withoutOwner)
        .success,
    ).toBe(false);
  });

  it("createChatForkSourceSchemaV11 rejects a `latest` arm missing the field", () => {
    const { sourceOwnerUserId: _omitted, ...withoutOwner } = latest;
    expect(createChatForkSourceSchemaV11.safeParse(withoutOwner).success).toBe(
      false,
    );
  });

  it("createChatForkSourceSchemaV11 accepts a well-formed `latest` arm", () => {
    expect(createChatForkSourceSchemaV11.safeParse(latest).success).toBe(true);
  });
});

describe("epicCreateChatUpgradeV10ToV11.upgradeRequest", () => {
  const v10Request = {
    epicId: "epic-1",
    parentId: null,
    hostId: "host-1",
    title: "t",
    chatId: "chat-new",
  };

  it("tags a v1.0 precise-boundary forkSource and defaults the owner hint", () => {
    const upgraded = epicCreateChatUpgradeV10ToV11.upgradeRequest({
      ...v10Request,
      forkSource: {
        sourceChatId: "chat-1",
        assistantMessageId: "msg-1",
      },
    });
    const parsed = createChatRequestSchemaV11.parse(upgraded);
    expect(parsed.forkSource).toMatchObject({
      boundary: "assistantMessage",
      sourceChatId: "chat-1",
      assistantMessageId: "msg-1",
      sourceOwnerUserId: null,
    });
  });

  it("leaves a null forkSource alone", () => {
    const upgraded = epicCreateChatUpgradeV10ToV11.upgradeRequest({
      ...v10Request,
      forkSource: null,
    });
    expect(upgraded.forkSource).toBeNull();
    expect(createChatRequestSchemaV11.safeParse(upgraded).success).toBe(true);
  });

  it("leaves an absent (undefined) forkSource alone", () => {
    const upgraded = epicCreateChatUpgradeV10ToV11.upgradeRequest(v10Request);
    expect(upgraded.forkSource).toBeUndefined();
    expect(createChatRequestSchemaV11.safeParse(upgraded).success).toBe(true);
  });

  it("upgradeResponse is response identity", () => {
    const response = { chatId: "chat-new" };
    expect(epicCreateChatUpgradeV10ToV11.upgradeResponse(response)).toBe(
      response,
    );
  });
});

describe("epic.createChat@1.8 first-send contract", () => {
  const versions = hostRpcRegistry["epic.createChat"][1].versions;
  const previous = versions[7].contract;
  const { requestSchema, responseSchema } = versions[8].contract;
  const manifestV17: ConnectionManifest = {
    "epic.createChat": { major: 1, minor: 7 },
  };
  const manifestV18: ConnectionManifest = {
    "epic.createChat": { major: 1, minor: 8 },
  };

  const FULL_SETTINGS = {
    harnessId: "claude",
    model: "claude-opus-4-6",
    permissionMode: "supervised",
    reasoningEffort: "high",
    serviceTier: null,
    agentMode: "epic",
    profileId: null,
    ultracode: false,
  } as const;
  const OPENING = {
    messageId: "msg-1",
    clientActionId: "act-1",
    content: { type: "doc", content: [] },
    sender: { type: "user", userId: "user-1" },
    accountContext: { type: "PERSONAL" },
    sentFromHostId: "host-1",
  } as const;
  const BASE = {
    epicId: "epic-1",
    parentId: null,
    hostId: "host-1",
    title: "Thread",
    chatId: "chat-thread-1",
    thread: { botChatId: "bot-1", anchorMessageId: "block-1", anchorAt: 123 },
  } as const;
  const MASK_ALL_FALSE = {
    harnessId: false,
    model: false,
    permissionMode: false,
    reasoningEffort: false,
    serviceTier: false,
    agentMode: false,
    profileId: false,
    ultracode: false,
  } as const;

  it("negotiates both ways with 1.7 peers", () => {
    for (const side of ["host", "client"] as const) {
      expect(check(hostRpcRegistry, manifestV18, manifestV17, side)).toEqual({
        ok: true,
      });
      expect(check(hostRpcRegistry, manifestV17, manifestV18, side)).toEqual({
        ok: true,
      });
    }
  });

  it("upgrades a 1.7 request unchanged, with no mask and no invented settings", () => {
    const v17 = previous.requestSchema.parse({
      ...BASE,
      settings: FULL_SETTINGS,
      initialMessage: { ...OPENING, settings: FULL_SETTINGS },
    });
    const upgraded = versions[8].upgradeFromPreviousVersion.upgradeRequest(v17);
    expect(requestSchema.parse(upgraded)).toStrictEqual(v17);
  });

  it("rejects a null, incomplete or non-boolean mask", () => {
    for (const overrideMask of [
      null,
      { harnessId: false, model: true },
      { ...MASK_ALL_FALSE, model: null },
      { ...MASK_ALL_FALSE, ultracode: "false" },
    ]) {
      expect(requestSchema.safeParse({ ...BASE, overrideMask }).success).toBe(
        false,
      );
    }
  });

  it("keeps partial settings partial in both slots without synthesizing defaults", () => {
    const overrideMask = {
      ...MASK_ALL_FALSE,
      model: true,
      reasoningEffort: true,
      ultracode: true,
    };
    const parsed = requestSchema.parse({
      ...BASE,
      settings: { model: "claude-opus-4-6" },
      overrideMask,
      initialMessage: {
        ...OPENING,
        settings: { reasoningEffort: null, ultracode: false },
      },
    });
    expect(parsed.overrideMask).toEqual(overrideMask);
    expect(parsed.settings).toEqual({ model: "claude-opus-4-6" });
    expect(parsed.initialMessage?.settings).toEqual({
      reasoningEffort: null,
      ultracode: false,
    });
  });

  it("accepts omitted and null settings in both slots", () => {
    const omitted = requestSchema.parse({
      ...BASE,
      overrideMask: MASK_ALL_FALSE,
      initialMessage: OPENING,
    });
    expect(omitted.settings).toBeUndefined();
    expect(omitted.initialMessage?.settings).toBeUndefined();

    const nulled = requestSchema.parse({
      ...BASE,
      settings: null,
      overrideMask: MASK_ALL_FALSE,
      initialMessage: { ...OPENING, settings: null },
    });
    expect(nulled.settings).toBeNull();
    expect(nulled.initialMessage?.settings).toBeNull();
  });

  it("rejects an invalid value inside partial settings", () => {
    for (const settings of [{ model: "" }, { ultracode: "yes" }]) {
      expect(requestSchema.safeParse({ ...BASE, settings }).success).toBe(
        false,
      );
    }
  });

  it("resolves each outcome on @1.8 responses and strips it for 1.7 peers", () => {
    for (const resolution of ["created", "appended", "reopened"] as const) {
      const winner = { chatId: "chat-winner", initialTurnStarted: true };
      const v18 = responseSchema.parse({ ...winner, resolution });
      expect(v18.resolution).toBe(resolution);
      expect(previous.responseSchema.parse(v18)).toEqual(winner);
    }
  });

  it("recognizes the four first-send refusal error codes", () => {
    for (const code of [
      "THREAD_WORKSPACE_PENDING",
      "ANCHOR_NOT_FOUND",
      "THREAD_BOT_INVALID",
      "NATIVE_THREADS_UNAVAILABLE",
    ]) {
      expect(isRpcErrorCode(code)).toBe(true);
    }
  });
});
