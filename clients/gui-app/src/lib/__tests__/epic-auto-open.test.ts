import { describe, expect, it } from "vitest";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import {
  findFocusRecord,
  resolveAutoOpenTarget,
  resolveFocusArtifactId,
  type AutoOpenRecencyByNodeId,
  type AutoOpenRecord,
  type AutoOpenLanding,
} from "@/lib/epic-auto-open";

const NO_RECENCY: AutoOpenRecencyByNodeId = {};

function record(over: Partial<AutoOpenRecord>): AutoOpenRecord {
  return {
    id: "node",
    parentId: null,
    name: "Node",
    type: "chat",
    hostId: "host-1",
    ...over,
  };
}

type AutoOpenTarget = Extract<
  AutoOpenLanding<never>,
  { readonly kind: "record" }
>["record"];

/** The record a landing with no cloud chat to choose from resolves to. */
function resolveRecord(
  records: ReadonlyArray<AutoOpenRecord>,
  focusArtifactId: string | null,
  persistedFocus: string | null,
  recencyByNodeId: AutoOpenRecencyByNodeId | null,
): AutoOpenTarget | null {
  const landing = resolveAutoOpenTarget(
    records,
    focusArtifactId,
    persistedFocus,
    recencyByNodeId === null ? null : { recencyByNodeId, cloudChat: null },
  );
  if (landing === null || landing.kind !== "record") return null;
  return landing.record;
}

describe("resolveAutoOpenTarget", () => {
  it("does not substitute another chat when an explicit focus target is gone", () => {
    const records = [record({ id: "chat-1", name: "Chat One", type: "chat" })];

    const target = resolveRecord(records, "missing", null, NO_RECENCY);

    expect(target).toBeNull();
  });

  it("still selects the first openable node when no focus was requested", () => {
    const records = [record({ id: "chat-1", name: "Chat One", type: "chat" })];

    const target = resolveRecord(records, null, null, NO_RECENCY);

    expect(target?.id).toBe("chat-1");
  });

  it("lands on the most recently active chat rather than the oldest one", () => {
    const records = [
      record({ id: "chat-old", name: "Chat One", type: "chat" }),
      record({ id: "chat-new", name: "Chat Two", type: "chat" }),
    ];

    const target = resolveRecord(records, null, null, {
      "chat-old": 100,
      "chat-new": 200,
    });

    expect(target?.id).toBe("chat-new");
    expect(target?.name).toBe("Chat Two");
  });

  it("reaches a newer nested chat past a spec that heads the tree", () => {
    const records = [
      record({ id: "spec-1", name: "Spec", type: "spec" }),
      record({ id: "chat-old", name: "Chat One", type: "chat" }),
      record({
        id: "chat-new",
        parentId: "spec-1",
        name: "Chat Two",
        type: "chat",
      }),
    ];

    const target = resolveRecord(records, null, null, {
      "chat-old": 100,
      "chat-new": 200,
    });

    expect(target?.id).toBe("chat-new");
  });

  it("falls back to tree order when no openable node carries recency", () => {
    const records = [
      record({ id: "chat-1", name: "Chat One", type: "chat" }),
      record({ id: "chat-2", name: "Chat Two", type: "chat" }),
    ];

    // A recency stamp for a node that is not in the tree must not promote
    // anything, and must not suppress the tree-first fallback either.
    const target = resolveRecord(records, null, null, {
      "chat-elsewhere": 900,
    });

    expect(target?.id).toBe("chat-1");
  });

  it("breaks a recency tie in tree order", () => {
    const records = [
      record({ id: "chat-1", name: "Chat One", type: "chat" }),
      record({ id: "chat-2", name: "Chat Two", type: "chat" }),
    ];

    const target = resolveRecord(records, null, null, {
      "chat-1": 500,
      "chat-2": 500,
    });

    expect(target?.id).toBe("chat-1");
  });

  it("keeps an explicit focus target ahead of a newer chat", () => {
    const records = [
      record({ id: "chat-old", name: "Chat One", type: "chat" }),
      record({ id: "chat-new", name: "Chat Two", type: "chat" }),
    ];

    const target = resolveRecord(records, "chat-old", null, {
      "chat-old": 100,
      "chat-new": 200,
    });

    expect(target?.id).toBe("chat-old");
  });

  it("keeps this device's persisted focus ahead of a newer chat", () => {
    const records = [
      record({ id: "chat-old", name: "Chat One", type: "chat" }),
      record({ id: "chat-new", name: "Chat Two", type: "chat" }),
    ];

    const target = resolveRecord(records, null, "chat-old", {
      "chat-old": 100,
      "chat-new": 200,
    });

    expect(target?.id).toBe("chat-old");
  });

  it.each(["html", "canvas", "file"] as const)(
    "resolves an explicit focus target naming a %s artifact",
    (type) => {
      const records = [record({ id: "node-1", name: "Node One", type })];

      const target = resolveRecord(records, "node-1", null, NO_RECENCY);

      expect(target?.id).toBe("node-1");
    },
  );

  it.each(["html", "canvas", "file"] as const)(
    "does not land on a %s artifact when nothing was requested",
    (type) => {
      const records = [record({ id: "node-1", name: "Node One", type })];

      const target = resolveRecord(records, null, null, NO_RECENCY);

      expect(target).toBeNull();
    },
  );

  it("lands on the chat past an html artifact that heads the tree", () => {
    const records = [
      record({ id: "html-1", name: "Page", type: "html" }),
      record({ id: "chat-1", name: "Chat One", type: "chat" }),
    ];

    const target = resolveRecord(records, null, null, NO_RECENCY);

    expect(target?.id).toBe("chat-1");
  });

  it("ignores recency carried by a node that cannot be opened", () => {
    const records = [
      record({ id: "chat-1", name: "Chat One", type: "chat" }),
      record({ id: "terminal-1", name: "Terminal", type: "terminal" }),
    ];

    const target = resolveRecord(records, null, null, {
      "chat-1": 100,
      "terminal-1": 900,
    });

    expect(target?.id).toBe("chat-1");
  });

  it("chooses nothing while the agent records are unanswered", () => {
    const records = [
      record({ id: "spec-1", name: "Spec", type: "spec" }),
      record({ id: "chat-old", name: "Chat One", type: "chat" }),
    ];

    const target = resolveRecord(records, null, "chat-new", null);

    expect(target).toBeNull();
  });

  it("restores the persisted focus while the agent records are unanswered", () => {
    const records = [
      record({ id: "chat-1", name: "Chat One", type: "chat" }),
      record({ id: "spec-1", name: "Spec", type: "spec" }),
    ];

    const target = resolveRecord(records, null, "spec-1", null);

    expect(target?.id).toBe("spec-1");
  });

  describe("with a cloud chat only the cloud lists", () => {
    const CLOUD_CHAT = { chatId: "cloud-chat" };

    it("lands on the cloud chat when there are no agent rows, ahead of a spec in the tree", () => {
      const records = [record({ id: "spec-1", name: "Spec", type: "spec" })];

      const landing = resolveAutoOpenTarget(records, null, null, {
        recencyByNodeId: NO_RECENCY,
        cloudChat: CLOUD_CHAT,
      });

      expect(landing).toEqual({ kind: "cloud-chat", chat: CLOUD_CHAT });
    });

    it("lands on an agent row with recency rather than the cloud chat", () => {
      const records = [
        record({ id: "chat-1", name: "Chat One", type: "chat" }),
      ];

      const landing = resolveAutoOpenTarget(records, null, null, {
        recencyByNodeId: { "chat-1": 100 },
        cloudChat: CLOUD_CHAT,
      });

      expect(landing).toMatchObject({
        kind: "record",
        record: { id: "chat-1" },
      });
    });

    it("keeps this device's persisted focus ahead of the cloud chat", () => {
      const records = [record({ id: "spec-1", name: "Spec", type: "spec" })];

      const landing = resolveAutoOpenTarget(records, null, "spec-1", {
        recencyByNodeId: NO_RECENCY,
        cloudChat: CLOUD_CHAT,
      });

      expect(landing).toMatchObject({
        kind: "record",
        record: { id: "spec-1" },
      });
    });

    it("chooses nothing while the chats are unanswered", () => {
      const records = [record({ id: "spec-1", name: "Spec", type: "spec" })];

      const landing = resolveAutoOpenTarget(records, null, null, null);

      expect(landing).toBeNull();
    });
  });

  describe("record-aware >36-char focus and persisted-focus resolution", () => {
    const longSpecId = `${"t".repeat(36)}-spec`;
    const longReviewId = `${"t".repeat(36)}-plan-review`;
    const longChatId = `${"t".repeat(36)}-phase-conversation`;
    const cloudChatId = cloudChatIdOf(longChatId);

    it("matches >36-char non-chat spec and review ids verbatim without hashing", () => {
      const records = [
        record({ id: longSpecId, name: "Migrated Spec", type: "spec" }),
        record({ id: longReviewId, name: "Plan Review", type: "review" }),
      ];

      expect(resolveRecord(records, longSpecId, null, null)?.id).toBe(
        longSpecId,
      );
      expect(resolveRecord(records, longReviewId, null, null)?.id).toBe(
        longReviewId,
      );
      expect(resolveRecord(records, null, longSpecId, null)?.id).toBe(
        longSpecId,
      );
      expect(resolveRecord(records, null, longReviewId, null)?.id).toBe(
        longReviewId,
      );
      expect(resolveFocusArtifactId(records, longSpecId)).toBe(longSpecId);
    });

    it("never hashes a >36-char id to match a non-chat record", () => {
      const hashedSpecId = cloudChatIdOf(longSpecId);
      const records = [
        record({ id: hashedSpecId, name: "Spec", type: "spec" }),
      ];

      expect(findFocusRecord(records, longSpecId)).toBeUndefined();
      expect(resolveRecord(records, longSpecId, null, null)).toBeNull();
    });

    it("falls back to cloudChatIdOf only for chat records on explicit and persisted focus", () => {
      const records = [
        record({ id: longSpecId, name: "Migrated Spec", type: "spec" }),
        record({ id: cloudChatId, name: "Phase Chat", type: "chat" }),
      ];

      expect(resolveRecord(records, longChatId, null, null)?.id).toBe(
        cloudChatId,
      );
      expect(resolveRecord(records, null, longChatId, null)?.id).toBe(
        cloudChatId,
      );
      expect(resolveFocusArtifactId(records, longChatId)).toBe(cloudChatId);
    });
  });
});
