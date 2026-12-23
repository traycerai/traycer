import { describe, expect, it } from "vitest";
import {
  resolveAgentReference,
  resolveLegacyAgentReference,
  type AgentReferenceResolution,
  type AgentTreeRecord,
  type LegacyAgentReference,
  type ListedChatRow,
} from "@/components/chat/agent-reference-resolution";

function agentRecord(
  id: string,
  type: AgentTreeRecord["type"],
  name: string,
): AgentTreeRecord {
  return { id, parentId: null, name, type, status: null, hostId: "host-1" };
}

function chatRow(
  id: string,
  publicId: string | null,
  ownerUserId: string | null,
): ListedChatRow {
  return {
    record: agentRecord(id, "chat", `chat ${id}`),
    ownerUserId,
    publicId,
    projectionOwnerUserId: ownerUserId,
    pendingMove: false,
    listedHarnessId: null,
  };
}

function pendingRow(
  id: string,
  publicId: string | null,
  ownerUserId: string | null,
): ListedChatRow {
  return { ...chatRow(id, publicId, ownerUserId), pendingMove: true };
}

function resolveGui(
  referenceId: string,
  chats: ReadonlyArray<ListedChatRow>,
): AgentReferenceResolution {
  return resolveAgentReference({
    referenceId,
    chats,
  });
}

describe("resolveAgentReference: the GUI order", () => {
  it("matches a whole public id with letter case ignored", () => {
    const chat = chatRow("storage-1", "9f3a1c20-aaaa-4bbb", "owner-1");

    expect(resolveGui("9F3A1C20-AAAA-4BBB", [chat])).toMatchObject({
      kind: "listed-chat",
      label: "chat storage-1",
      chat: { record: { id: "storage-1" } },
    });
  });

  it("matches a whole storage id as stored, and in no other letter case", () => {
    const chat = chatRow("DeadBeef-0001", null, "owner-1");

    expect(resolveGui("DeadBeef-0001", [chat])).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "DeadBeef-0001" } },
    });
    for (const text of ["deadbeef-0001", "DEADBEEF-0001"]) {
      expect(resolveGui(text, [chat])).toEqual({ kind: "none" });
    }
  });

  it("matches a public-id prefix in any letter case, and a storage-id prefix only as stored", () => {
    const byPublicId = chatRow("storage-1", "9f3a1c20-aaaa", "owner-1");
    const byStorageId = chatRow("DeadBeef-0001", null, "owner-1");

    expect(resolveGui("9F3a1C2", [byPublicId])).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "storage-1" } },
    });
    expect(resolveGui("DeadBeef", [byStorageId])).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "DeadBeef-0001" } },
    });
    for (const prefix of ["deadbeef", "DEADBEEF", "dEaDbEeF"]) {
      expect(resolveGui(prefix, [byStorageId])).toEqual({ kind: "none" });
    }
  });

  it("resolves a prefix typed in capitals to the chat whose public id it begins, not to a tie with a storage id that begins with it in lower case", () => {
    const byStorageId = chatRow("abcdef12-0001", null, "owner-1");
    const byPublicId = chatRow("other-storage", "abcdef12-ffff", "owner-1");

    expect(resolveGui("ABCDEF12", [byStorageId, byPublicId])).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "other-storage" } },
    });
    expect(resolveGui("abcdef12", [byStorageId, byPublicId])).toEqual({
      kind: "tie",
    });
  });

  it("ties a prefix unique among storage ids that also begins another chat's public id", () => {
    const byStorageId = chatRow("a1b2c3d4-0001", null, "owner-1");
    const byPublicId = chatRow("other-storage", "a1b2c3d4-ffff", "owner-1");

    expect(resolveGui("a1b2c3d4", [byStorageId, byPublicId])).toEqual({
      kind: "tie",
    });
    expect(resolveGui("a1b2c3d4", [byStorageId])).toMatchObject({
      kind: "listed-chat",
    });
  });

  it("counts two owners' rows under one storage id as two agents", () => {
    const first = chatRow("shared-id-0001", null, "owner-1");
    const second = chatRow("shared-id-0001", null, "owner-2");

    expect(resolveGui("shared-id-0001", [first, second])).toEqual({
      kind: "tie",
    });
    expect(resolveGui("shared-id", [first, second])).toEqual({ kind: "tie" });
    expect(resolveGui("shared-id", [first])).toMatchObject({
      kind: "listed-chat",
    });
  });

  it("lets a whole public id win over another chat's storage id of the same text", () => {
    const named = chatRow("11111111-aaaa", "22222222-bbbb", "owner-1");
    const sameText = chatRow("22222222-bbbb", null, "owner-1");

    expect(resolveGui("22222222-bbbb", [sameText, named])).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "11111111-aaaa" } },
    });
  });

  it("matches no public id on a row whose list predates the field", () => {
    const old: ListedChatRow = {
      record: agentRecord("storage-1", "chat", "Old"),
      ownerUserId: "owner-1",
      publicId: undefined,
      projectionOwnerUserId: "owner-1",
      pendingMove: false,
      listedHarnessId: null,
    };

    expect(resolveGui("storage-1", [old])).toMatchObject({
      kind: "listed-chat",
    });
    expect(resolveGui("undefined", [old])).toEqual({ kind: "none" });
  });
});

describe("resolveAgentReference: a chat the host is still converting", () => {
  const PENDING = { kind: "pending-move" };

  it.each([
    ["a whole public id", "9F3A1C20-AAAA"],
    ["a whole storage id", "storage-1"],
    ["a unique prefix of either", "9f3a1c2"],
    ["a unique storage-id prefix", "storage"],
  ])("is drawn as written for %s that names only it", (_case, text) => {
    const chat = pendingRow("storage-1", "9f3a1c20-aaaa", "owner-1");

    expect(resolveGui(text, [chat])).toEqual(PENDING);
  });

  it("still ties with another chat that shares the prefix, and never lands on either", () => {
    const converting = pendingRow("shared-0001", null, "owner-1");
    const other = chatRow("shared-0002", null, "owner-1");

    expect(resolveGui("shared", [converting, other])).toEqual({ kind: "tie" });
    expect(resolveGui("shared-0002", [converting, other])).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "shared-0002" } },
    });
  });

  it("is a listed chat again once the conversion ends", () => {
    const ready = chatRow("storage-1", "9f3a1c20-aaaa", "owner-1");

    expect(resolveGui("storage-1", [ready])).toMatchObject({
      kind: "listed-chat",
    });
  });
});

describe("resolveAgentReference: a row with no owner on record", () => {
  const ownerless = chatRow("storage-1", "9f3a1c20-aaaa", null);

  it("matches by its storage id alone, whole or as a prefix, whatever its row says", () => {
    expect(resolveGui("9f3a1c20-aaaa", [ownerless])).toEqual({ kind: "none" });
    expect(resolveGui("9f3a1c2", [ownerless])).toEqual({ kind: "none" });
    expect(resolveGui("storage-1", [ownerless])).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "storage-1" } },
    });
    expect(resolveGui("storage", [ownerless])).toMatchObject({
      kind: "listed-chat",
    });
  });

  it("still counts toward a tie with an owned row matching at the same step", () => {
    const owned = chatRow("storage-1", null, "owner-1");
    const ownedOther = chatRow("storage-2", null, "owner-1");

    expect(resolveGui("storage-1", [ownerless, owned])).toEqual({
      kind: "tie",
    });
    expect(resolveGui("storage", [ownerless, ownedOther])).toEqual({
      kind: "tie",
    });
  });

  it("ties at the prefix step with an owned row that matches by its public id or by its storage id", () => {
    const ownerlessPrefix = chatRow("storage-1-ownerless", null, null);
    const ownedByPublicId = chatRow(
      "zzz-storage",
      "storage-1-public",
      "owner-1",
    );
    const ownedByStorageId = chatRow("storage-1-longer", null, "owner-1");

    expect(resolveGui("storage-1", [ownerlessPrefix, ownedByPublicId])).toEqual(
      { kind: "tie" },
    );
    expect(
      resolveGui("storage-1", [ownerlessPrefix, ownedByStorageId]),
    ).toEqual({ kind: "tie" });
    expect(resolveGui("storage-1", [ownerlessPrefix])).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "storage-1-ownerless" } },
    });
  });
});

describe("resolveLegacyAgentReference", () => {
  const chatA = agentRecord("AbCd1234-aaaa", "chat", "Chat A");
  const chatB = agentRecord("abcd1234-aaaa-bbbb", "chat", "Chat B");
  const chatT = agentRecord("77777777-term", "chat", "Chat T");

  function legacy(
    referenceId: string,
    records: ReadonlyArray<AgentTreeRecord>,
  ): LegacyAgentReference | null {
    return resolveLegacyAgentReference({
      referenceId,
      records,
    });
  }

  it("matches a chat by storage id with letter case ignored", () => {
    expect(legacy("ABCD1234-AAAA", [chatA])).toMatchObject({
      agent: { id: "AbCd1234-aaaa" },
      label: "Chat A",
    });
  });

  it("takes a whole id before a unique prefix", () => {
    expect(legacy("abcd1234-aaaa", [chatA, chatB])).toMatchObject({
      agent: { id: "AbCd1234-aaaa" },
    });
  });

  it("is ambiguous when two candidates match one step", () => {
    const twin = agentRecord("ABCD1234-AAAA", "chat", "Twin");

    expect(legacy("abcd1234-aaaa", [chatA, twin])).toBeNull();
    expect(legacy("abcd1234", [chatA, chatB])).toBeNull();
  });

  it("takes a unique prefix", () => {
    expect(legacy("77777777", [chatA, chatT])).toMatchObject({
      agent: { id: "77777777-term" },
    });
  });
});
