import { describe, expect, it } from "vitest";
import type { RoleClaim } from "@traycer/protocol/persistence/epic/role-claims";
import {
  resolveAgentReference,
  resolveLegacyAgentReference,
  type AgentReferenceResolution,
  type AgentTreeRecord,
  type LegacyAgentReference,
  type ListedChatRow,
} from "@/components/chat/agent-reference-resolution";

const NO_CLAIMS: Readonly<Record<string, readonly RoleClaim[]>> = {};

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
  };
}

function pendingRow(
  id: string,
  publicId: string | null,
  ownerUserId: string | null,
): ListedChatRow {
  return { ...chatRow(id, publicId, ownerUserId), pendingMove: true };
}

function roleClaim(claimId: string, agentId: string): RoleClaim {
  return {
    claimId,
    agentId,
    userId: "owner-1",
    role: "Reviewer",
    scope: "all",
    claimedAt: 1,
  };
}

function resolveGui(
  referenceId: string,
  chats: ReadonlyArray<ListedChatRow>,
): AgentReferenceResolution {
  return resolveAgentReference({
    referenceId,
    records: [],
    roleClaimsByAgentId: NO_CLAIMS,
    chats,
  });
}

/** The legacy side: a role claim `cafe0001-term` held by a chat no listed row names. */
function resolveAcrossBoundary(
  referenceId: string,
  chats: ReadonlyArray<ListedChatRow>,
): AgentReferenceResolution {
  return resolveAgentReference({
    referenceId,
    records: [agentRecord("holder-chat", "chat", "Holder")],
    roleClaimsByAgentId: {
      "holder-chat": [roleClaim("cafe0001-term", "holder-chat")],
    },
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

  it("still ties with a role claim held by another chat", () => {
    const converting = pendingRow("ab12cd34-chat", null, "owner-1");
    const other = agentRecord("other-chat", "chat", "Other");
    const claim = roleClaim("ab12cd34-1111-4000-8000-000000000002", other.id);

    expect(
      resolveAgentReference({
        referenceId: "ab12cd34",
        records: [converting.record, other],
        roleClaimsByAgentId: { [other.id]: [claim] },
        chats: [converting],
      }),
    ).toEqual({ kind: "tie" });
  });

  it("is drawn as written for a role claim held by the converting chat itself", () => {
    const converting = pendingRow("ab12cd34-chat", null, "owner-1");
    const claim = roleClaim(
      "ab12cd34-0000-4000-8000-000000000001",
      converting.record.id,
    );

    expect(
      resolveAgentReference({
        referenceId: "ab12cd34",
        records: [converting.record],
        roleClaimsByAgentId: { [converting.record.id]: [claim] },
        chats: [converting],
      }),
    ).toEqual(PENDING);
  });

  it.each([
    ["the claim's complete id", "cafe0001-term"],
    ["a unique prefix of the claim's id", "cafe0001"],
  ])(
    "is drawn as written for %s, when the claim is held by a chat that is converting and no listed row names the text",
    (_case, text) => {
      const holder = pendingRow("holder-chat", null, "owner-1");
      const claim = roleClaim("cafe0001-term", holder.record.id);

      expect(
        resolveAgentReference({
          referenceId: text,
          records: [holder.record],
          roleClaimsByAgentId: { [holder.record.id]: [claim] },
          chats: [holder],
        }),
      ).toEqual(PENDING);
    },
  );

  it.each([
    ["the claim's complete id", "cafe0001-term"],
    ["a unique prefix of the claim's id", "cafe0001"],
  ])(
    "draws the role claim's chip for %s when a converting namesake of the holder is listed under another owner than the projection's",
    (_case, text) => {
      const holder = chatRow("holder-chat", null, "owner-s");
      const namesake: ListedChatRow = {
        ...pendingRow("holder-chat", null, "owner-t"),
        projectionOwnerUserId: "owner-s",
      };
      const claim = roleClaim("cafe0001-term", holder.record.id);

      expect(
        resolveAgentReference({
          referenceId: text,
          records: [holder.record],
          roleClaimsByAgentId: { [holder.record.id]: [claim] },
          chats: [holder, namesake],
        }),
      ).toMatchObject({
        kind: "legacy",
        roleClaim: { claimId: "cafe0001-term" },
      });
    },
  );

  it("draws the role claim's chip when the only converting row of the holder comes from the list and the projection states no owner for it", () => {
    const holder = chatRow("holder-chat", null, "owner-s");
    const listOnly: ListedChatRow = {
      ...pendingRow("holder-chat", null, "owner-t"),
      projectionOwnerUserId: undefined,
    };
    const claim = roleClaim("cafe0001-term", holder.record.id);

    expect(
      resolveAgentReference({
        referenceId: "cafe0001-term",
        records: [holder.record],
        roleClaimsByAgentId: { [holder.record.id]: [claim] },
        chats: [holder, listOnly],
      }),
    ).toMatchObject({ kind: "legacy" });
  });

  it("draws a role claim's chip for the same text once the holder's conversion ends", () => {
    const holder = chatRow("holder-chat", null, "owner-1");
    const claim = roleClaim("cafe0001-term", holder.record.id);

    expect(
      resolveAgentReference({
        referenceId: "cafe0001-term",
        records: [holder.record],
        roleClaimsByAgentId: { [holder.record.id]: [claim] },
        chats: [holder],
      }),
    ).toMatchObject({
      kind: "legacy",
      roleClaim: { claimId: "cafe0001-term" },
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

describe("resolveAgentReference: the boundary with role claims", () => {
  it("draws a role claim's chip with the claim's role as its label", () => {
    const holder = agentRecord("holder-chat", "chat", "Holder");
    const claim = roleClaim(
      "ab12cd34-0000-4000-8000-000000000001",
      "holder-chat",
    );

    expect(
      resolveAgentReference({
        referenceId: "ab12cd34-0000",
        records: [holder],
        roleClaimsByAgentId: { "holder-chat": [claim] },
        chats: [],
      }),
    ).toMatchObject({
      kind: "legacy",
      label: "Reviewer",
      roleClaim: { claimId: claim.claimId },
    });
  });

  it("gives an exact legacy match beside a GUI prefix to the legacy chip", () => {
    const longer = chatRow("storage-1", "cafe0001-term-longer", "owner-1");

    expect(resolveAcrossBoundary("cafe0001-term", [longer])).toMatchObject({
      kind: "legacy",
      agent: { id: "holder-chat" },
      roleClaim: { claimId: "cafe0001-term" },
    });
  });

  it("gives a GUI whole match beside a legacy prefix to the listed chat", () => {
    const whole = chatRow("storage-1", "cafe0001", "owner-1");

    expect(resolveAcrossBoundary("cafe0001", [whole])).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "storage-1" } },
    });
  });

  it("ties a GUI whole match with a legacy exact match", () => {
    const same = chatRow("storage-1", "cafe0001-term", "owner-1");

    expect(resolveAcrossBoundary("cafe0001-term", [same])).toEqual({
      kind: "tie",
    });
  });

  it("ties a GUI prefix and a legacy prefix that name different targets", () => {
    const gui = chatRow("storage-1", "cafe0001-gui", "owner-1");

    expect(resolveAcrossBoundary("cafe0001", [gui])).toEqual({
      kind: "tie",
    });
  });

  it("draws a role claim held by the same chat the GUI prefix names as that chat, and ties it for another chat", () => {
    const holder = chatRow("ab12cd34-chat", null, "owner-1");
    const claim = roleClaim(
      "ab12cd34-0000-4000-8000-000000000001",
      holder.record.id,
    );
    const other = agentRecord("other-chat", "chat", "Other");
    const otherClaim = roleClaim(
      "ab12cd34-1111-4000-8000-000000000002",
      other.id,
    );

    expect(
      resolveAgentReference({
        referenceId: "ab12cd34",
        records: [holder.record],
        roleClaimsByAgentId: { [holder.record.id]: [claim] },
        chats: [holder],
      }),
    ).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "ab12cd34-chat" } },
    });
    expect(
      resolveAgentReference({
        referenceId: "ab12cd34",
        records: [holder.record, other],
        roleClaimsByAgentId: { [other.id]: [otherClaim] },
        chats: [holder],
      }),
    ).toEqual({ kind: "tie" });
  });

  it.each([
    ["another owner", "owner-2"],
    ["no owner", null],
  ])(
    "ties a role claim with the listed chat of the id it is held on when the projection records %s there",
    (_case, projectionOwnerUserId) => {
      const holder = chatRow("ab12cd34-chat", null, "owner-1");
      const claim = roleClaim(
        "ab12cd34-0000-4000-8000-000000000001",
        holder.record.id,
      );

      expect(
        resolveAgentReference({
          referenceId: "ab12cd34",
          records: [holder.record],
          roleClaimsByAgentId: { [holder.record.id]: [claim] },
          chats: [{ ...holder, projectionOwnerUserId }],
        }),
      ).toEqual({ kind: "tie" });
    },
  );

  it("draws the listed chat for a prefix when no projection chat holds the role claim: the tree records name no holder, so the claim is no candidate", () => {
    const holder = chatRow("ab12cd34-chat", null, "owner-1");
    const claim = roleClaim(
      "ab12cd34-0000-4000-8000-000000000001",
      holder.record.id,
    );

    expect(
      resolveAgentReference({
        referenceId: "ab12cd34",
        records: [],
        roleClaimsByAgentId: { [holder.record.id]: [claim] },
        chats: [{ ...holder, projectionOwnerUserId: undefined }],
      }),
    ).toMatchObject({
      kind: "listed-chat",
      chat: { record: { id: "ab12cd34-chat" } },
    });
  });

  it("draws plain text for a role-claim prefix once a distinct listed public id begins with it", () => {
    const holder = agentRecord("holder-chat", "chat", "Holder");
    const claim = roleClaim("ab12cd34-0000-4000-8000-000000000001", holder.id);
    const input = {
      referenceId: "ab12cd34",
      records: [holder],
      roleClaimsByAgentId: { [holder.id]: [claim] },
    };

    expect(resolveAgentReference({ ...input, chats: [] })).toMatchObject({
      kind: "legacy",
    });
    expect(
      resolveAgentReference({
        ...input,
        chats: [chatRow("listed-1", "ab12cd34-ffff", "owner-1")],
      }),
    ).toEqual({ kind: "tie" });
  });

  it("resolves nothing when neither side matches", () => {
    expect(
      resolveAcrossBoundary("00000000", [
        chatRow("storage-1", null, "owner-1"),
      ]),
    ).toEqual({ kind: "none" });
  });
});

describe("resolveLegacyAgentReference", () => {
  const chatA = agentRecord("AbCd1234-aaaa", "chat", "Chat A");
  const chatB = agentRecord("abcd1234-aaaa-bbbb", "chat", "Chat B");
  const chatT = agentRecord("77777777-term", "chat", "Chat T");

  function legacy(
    referenceId: string,
    records: ReadonlyArray<AgentTreeRecord>,
    claims: Readonly<Record<string, readonly RoleClaim[]>>,
  ): LegacyAgentReference | null {
    return resolveLegacyAgentReference({
      referenceId,
      records,
      roleClaimsByAgentId: claims,
    });
  }

  it("matches a chat by storage id with letter case ignored", () => {
    expect(legacy("ABCD1234-AAAA", [chatA], NO_CLAIMS)).toMatchObject({
      agent: { id: "AbCd1234-aaaa" },
      label: "Chat A",
      roleClaim: null,
    });
  });

  it("takes a whole id before a unique prefix", () => {
    expect(legacy("abcd1234-aaaa", [chatA, chatB], NO_CLAIMS)).toMatchObject({
      agent: { id: "AbCd1234-aaaa" },
    });
  });

  it("is ambiguous when two candidates match one step", () => {
    const twin = agentRecord("ABCD1234-AAAA", "chat", "Twin");

    expect(legacy("abcd1234-aaaa", [chatA, twin], NO_CLAIMS)).toBeNull();
    expect(legacy("abcd1234", [chatA, chatB], NO_CLAIMS)).toBeNull();
  });

  it("takes a unique prefix over chats and role claims alike", () => {
    expect(legacy("77777777", [chatA, chatT], NO_CLAIMS)).toMatchObject({
      agent: { id: "77777777-term" },
    });
    const claim = roleClaim("55555555-0000-4000-8000-000000000001", chatA.id);
    expect(legacy("55555555", [chatA], { [chatA.id]: [claim] })).toMatchObject({
      agent: { id: chatA.id },
      label: "Reviewer",
    });
  });

  it("does not single out a chat that a role claim's id also begins with", () => {
    const claim = roleClaim("abcd1234-0000-4000-8000-000000000001", chatT.id);

    expect(
      legacy("abcd1234", [chatA, chatT], { [chatT.id]: [claim] }),
    ).toBeNull();
  });
});
