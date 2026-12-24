import { describe, expect, it } from "vitest";
import {
  resolveAutoOpenTarget,
  resolveIndexAutoOpenTarget,
  type AutoOpenIndexLanding,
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
    focusArtifactId === null
      ? null
      : { artifactId: focusArtifactId, boundHostId: null },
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

  describe("a request bound to a host", () => {
    const resolveBound = (
      records: ReadonlyArray<AutoOpenRecord>,
      requestedHostId: string | null,
    ) =>
      resolveAutoOpenTarget(
        records,
        { artifactId: "chat-1", boundHostId: requestedHostId },
        null,
        null,
      );

    it("is not answered by a same-id record on another host", () => {
      const records = [
        record({ id: "chat-1", type: "chat", hostId: "host-1" }),
      ];

      expect(resolveBound(records, "host-B")).toBeNull();
    });

    it("is not answered by a same-id record that is not a chat", () => {
      const records = [
        record({ id: "chat-1", type: "spec", hostId: "host-B" }),
      ];

      expect(resolveBound(records, "host-B")).toBeNull();
    });

    it("is answered by the chat of that id on that host, past a same-id record elsewhere", () => {
      const records = [
        record({ id: "chat-1", type: "chat", hostId: "host-1" }),
        record({ id: "chat-1", type: "chat", hostId: "host-B" }),
      ];

      expect(resolveBound(records, "host-B")).toEqual({
        kind: "record",
        record: { id: "chat-1", type: "chat", name: "Node", hostId: "host-B" },
      });
    });

    it("is answered by any same-id record when no host is named", () => {
      const records = [
        record({ id: "chat-1", type: "spec", hostId: "host-1" }),
      ];

      expect(resolveBound(records, null)).toMatchObject({
        kind: "record",
        record: { id: "chat-1", hostId: "host-1" },
      });
    });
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
});

describe("resolveIndexAutoOpenTarget", () => {
  const SETTLED: AutoOpenIndexLanding = {
    persistedFocusPending: false,
    firstOpenable: { target: null },
  };
  const FIRST_OPENABLE = {
    id: "spec-first",
    type: "spec",
    name: "First spec",
    hostId: "host-1",
  } as const;
  const NO_CHATS = { recencyByNodeId: NO_RECENCY, cloudChat: null };

  it("opens the pinned artifact a request names", () => {
    const records = [record({ id: "spec-1", type: "spec" })];

    const landing = resolveIndexAutoOpenTarget(
      {
        records,
        request: { artifactId: "spec-1", boundHostId: null },
        persistedFocus: null,
        chats: null,
      },
      { persistedFocusPending: false, firstOpenable: null },
    );

    expect(landing).toMatchObject({
      kind: "record",
      record: { id: "spec-1" },
    });
  });

  it("waits for a pending remembered focus before any chat or first openable", () => {
    const records = [record({ id: "chat-1", type: "chat" })];

    const landing = resolveIndexAutoOpenTarget(
      {
        records,
        request: null,
        persistedFocus: "spec-remembered",
        chats: { recencyByNodeId: { "chat-1": 100 }, cloudChat: null },
      },
      {
        persistedFocusPending: true,
        firstOpenable: { target: FIRST_OPENABLE },
      },
    );

    expect(landing).toEqual({
      kind: "awaiting-index",
      askFirstOpenable: false,
    });
  });

  it("moves on from a remembered focus that is neither pending nor among the records", () => {
    const records = [record({ id: "chat-1", type: "chat" })];

    const landing = resolveIndexAutoOpenTarget(
      {
        records,
        request: null,
        persistedFocus: "spec-gone",
        chats: { recencyByNodeId: { "chat-1": 100 }, cloudChat: null },
      },
      SETTLED,
    );

    expect(landing).toMatchObject({
      kind: "record",
      record: { id: "chat-1" },
    });
  });

  it("chooses nothing while the chats are unanswered", () => {
    const landing = resolveIndexAutoOpenTarget(
      { records: [], request: null, persistedFocus: null, chats: null },
      {
        persistedFocusPending: false,
        firstOpenable: { target: FIRST_OPENABLE },
      },
    );

    expect(landing).toBeNull();
  });

  it("lands on the most recent chat, and on the cloud chat when there is none", () => {
    const records = [
      record({ id: "chat-old", type: "chat" }),
      record({ id: "chat-new", type: "chat" }),
    ];
    const withRecords = resolveIndexAutoOpenTarget(
      {
        records,
        request: null,
        persistedFocus: null,
        chats: {
          recencyByNodeId: { "chat-old": 100, "chat-new": 200 },
          cloudChat: { chatId: "cloud-chat" },
        },
      },
      SETTLED,
    );
    const cloudOnly = resolveIndexAutoOpenTarget(
      {
        records: [],
        request: null,
        persistedFocus: null,
        chats: {
          recencyByNodeId: NO_RECENCY,
          cloudChat: { chatId: "cloud-chat" },
        },
      },
      { persistedFocusPending: false, firstOpenable: null },
    );

    expect(withRecords).toMatchObject({
      kind: "record",
      record: { id: "chat-new" },
    });
    expect(cloudOnly).toEqual({
      kind: "cloud-chat",
      chat: { chatId: "cloud-chat" },
    });
  });

  it("lands on a root chat rather than the first openable artifact", () => {
    const records = [record({ id: "chat-root", type: "chat" })];

    const landing = resolveIndexAutoOpenTarget(
      {
        records,
        request: null,
        persistedFocus: null,
        chats: NO_CHATS,
      },
      {
        persistedFocusPending: false,
        firstOpenable: { target: FIRST_OPENABLE },
      },
    );

    expect(landing).toMatchObject({
      kind: "record",
      record: { id: "chat-root" },
    });
  });

  it("does not take a chat under an artifact for a root chat", () => {
    const records = [
      record({ id: "spec-1", type: "spec" }),
      record({ id: "chat-nested", parentId: "spec-1", type: "chat" }),
    ];

    const landing = resolveIndexAutoOpenTarget(
      {
        records,
        request: null,
        persistedFocus: null,
        chats: NO_CHATS,
      },
      {
        persistedFocusPending: false,
        firstOpenable: null,
      },
    );

    expect(landing).toEqual({ kind: "awaiting-index", askFirstOpenable: true });
  });

  it("asks for the first openable artifact while it is unanswered", () => {
    const landing = resolveIndexAutoOpenTarget(
      { records: [], request: null, persistedFocus: null, chats: NO_CHATS },
      {
        persistedFocusPending: false,
        firstOpenable: null,
      },
    );

    expect(landing).toEqual({ kind: "awaiting-index", askFirstOpenable: true });
  });

  it("opens an answered first openable artifact, and chooses nothing for an answered none", () => {
    const answered = resolveIndexAutoOpenTarget(
      { records: [], request: null, persistedFocus: null, chats: NO_CHATS },
      {
        persistedFocusPending: false,
        firstOpenable: { target: FIRST_OPENABLE },
      },
    );
    const none = resolveIndexAutoOpenTarget(
      { records: [], request: null, persistedFocus: null, chats: NO_CHATS },
      SETTLED,
    );

    expect(answered).toMatchObject({
      kind: "record",
      record: { id: "spec-first" },
    });
    expect(none).toBeNull();
  });
});
