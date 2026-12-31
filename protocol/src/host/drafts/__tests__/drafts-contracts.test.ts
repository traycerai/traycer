import { describe, expect, it } from "vitest";
import {
  buildStreamManifest,
  checkStreamMethodCompatibility,
} from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import {
  downgradeRequestAcrossMajors,
  downgradeResponseAcrossMajors,
  upgradeResponseToVersion,
  splitConnectionManifest,
  upgradeRequestToVersion,
} from "@traycer/protocol/framework/index";
import { prepareRequestPayload } from "@traycer/protocol/host-transport/remote/rpc-codec";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  DRAFTS_LIST_NAMED_IDS_MAX,
  POOL_FILE_MAX_BYTES,
  draftDialectKindOf,
  draftDocumentSchema,
  draftsDeleteCheckedRequestSchemaV11,
  draftsDeleteCheckedV10,
  draftsDeleteCheckedV11,
  draftsDeleteForHostV10,
  draftsDeleteV10,
  draftsListForHostRequestSchema,
  draftsListForHostV10,
  draftsListRequestSchema,
  draftsListRequestSchemaV21,
  draftsListResponseSchema,
  draftsListV10,
  draftsListV20,
  draftsListV21,
  draftsListV22,
  draftsPutBlobRequestSchema,
  draftsPutBlobResponseSchema,
  draftsPutBlobV10,
  draftsReadBlobRequestSchema,
  draftsReadBlobResponseSchema,
  draftsReadBlobV10,
  draftsRetractRequestSchema,
  draftsRetractResponseSchema,
  draftsRetractV10,
  draftsSaveForHostV10,
  draftsSubscribeChangesV10,
  draftsSubscribeClientFrameSchemaV10,
  draftsSubscribeOpenRequestSchemaV10,
  draftsSubscribeServerFrameSchemaV10,
  draftsSubscribeV10,
  draftsSubscribeV11,
  draftsUpsertRequestSchema,
  draftsUpsertV10,
  draftSubscribeFrameApplies,
  draftSurfaceKindOf,
  draftWriteSchema,
} from "@traycer/protocol/host/drafts/index";

const UNARY_METHODS = [
  "drafts.upsert",
  "drafts.delete",
  "drafts.deleteChecked",
  "drafts.list",
  "drafts.retract",
  "drafts.putBlob",
  "drafts.readBlob",
  "drafts.findFiles",
  "drafts.readFile",
  "drafts.listForHost",
  "drafts.saveForHost",
  "drafts.deleteForHost",
] as const;

const STREAM_METHOD = "drafts.subscribe";

const EMPTY_DOC = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

const RUN_SETTINGS = {
  harnessId: "claude",
  model: "claude-sonnet-4",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const WORKSPACE = {
  folders: ["/repo"],
  folderInfoByPath: {
    "/repo": {
      path: "/repo",
      name: "repo",
      repoIdentifier: { owner: "acme", repo: "widgets" },
      hostId: "host-1",
    },
  },
  primaryPath: "/repo",
};

const LANDING_WRITE = {
  draftId: "draft-1",
  kind: "landing" as const,
  target: { epicId: null, chatId: null, blockId: null },
  revision: 0,
  lastTouchedAt: 1_753_000_000_000,
  workspace: WORKSPACE,
  supersedes: null,
  portable: {
    content: EMPTY_DOC,
    selection: { from: 1, to: 1 },
    runSettings: RUN_SETTINGS,
    composerMode: "chat" as const,
    blobHashes: [] as string[],
    closed: false,
  },
};

const LANDING_DOCUMENT = {
  ...LANDING_WRITE,
  revision: 1,
  ownerHostId: "host-1",
  origin: "own" as const,
  adoption: { state: "adopted" as const, hostId: "host-1" },
  publication: {
    status: "unpublished" as const,
    lastPublishedAt: null,
    publishedRevision: null,
    halted: null,
  },
};

const INTERVIEW_DOCUMENT = {
  draftId: "draft-interview",
  kind: "interview" as const,
  target: { epicId: "epic-1", chatId: "chat-1", blockId: "block-1" },
  revision: 3,
  lastTouchedAt: 1_753_000_100_000,
  workspace: null,
  supersedes: null,
  portable: {
    pageIndex: 1,
    answers: [{ selected: ["yes"], otherText: "", otherSelected: false }],
  },
  ownerHostId: "host-1",
  origin: "own" as const,
  adoption: { state: "adopted" as const, hostId: "host-1" },
  publication: {
    status: "current" as const,
    lastPublishedAt: 1_753_000_200_000,
    publishedRevision: 3,
    halted: null,
  },
};

const STASH_DOCUMENT = {
  draftId: "draft-stash",
  kind: "stash-entry" as const,
  target: { epicId: null, chatId: null, blockId: null },
  revision: 1,
  lastTouchedAt: 1_753_000_000_000,
  workspace: null,
  supersedes: null,
  portable: {
    content: EMPTY_DOC,
    blobHashes: ["cd".repeat(32)],
    createdAt: 1_753_000_000_000,
    annotations: [],
  },
  ownerHostId: "host-1",
  origin: "own" as const,
  adoption: { state: "adopted" as const, hostId: "host-1" },
  publication: {
    status: "current" as const,
    lastPublishedAt: 1_753_000_000_000,
    publishedRevision: 1,
    halted: null,
  },
};

describe("drafts unary contracts", () => {
  it("registers each method at 1.0 with the exact contract instances", () => {
    expect(draftsUpsertV10.method).toBe("drafts.upsert");
    expect(draftsDeleteV10.method).toBe("drafts.delete");
    expect(draftsListV10.method).toBe("drafts.list");
    expect(draftsRetractV10.method).toBe("drafts.retract");
    expect(draftsPutBlobV10.method).toBe("drafts.putBlob");
    expect(draftsReadBlobV10.method).toBe("drafts.readBlob");
    expect(hostRpcRegistry["drafts.upsert"][1].versions[0].contract).toBe(
      draftsUpsertV10,
    );
    expect(hostRpcRegistry["drafts.delete"][1].versions[0].contract).toBe(
      draftsDeleteV10,
    );
    expect(hostRpcRegistry["drafts.list"][1].versions[0].contract).toBe(
      draftsListV10,
    );
    expect(hostRpcRegistry["drafts.retract"][1].versions[0].contract).toBe(
      draftsRetractV10,
    );
    expect(hostRpcRegistry["drafts.putBlob"][1].versions[0].contract).toBe(
      draftsPutBlobV10,
    );
    expect(hostRpcRegistry["drafts.readBlob"][1].versions[0].contract).toBe(
      draftsReadBlobV10,
    );
    expect(draftsListForHostV10.method).toBe("drafts.listForHost");
    expect(draftsSaveForHostV10.method).toBe("drafts.saveForHost");
    expect(draftsDeleteForHostV10.method).toBe("drafts.deleteForHost");
    expect(hostRpcRegistry["drafts.listForHost"][1].versions[0].contract).toBe(
      draftsListForHostV10,
    );
    expect(hostRpcRegistry["drafts.saveForHost"][1].versions[0].contract).toBe(
      draftsSaveForHostV10,
    );
    expect(
      hostRpcRegistry["drafts.deleteForHost"][1].versions[0].contract,
    ).toBe(draftsDeleteForHostV10);
    for (const method of UNARY_METHODS) {
      expect(
        hostRpcRegistry[method][1].versions[0].contract.schemaVersion,
      ).toEqual({ major: 1, minor: 0 });
    }
  });

  it("adds the landing kind to checked delete at 1.1 only", () => {
    const line = hostRpcRegistry["drafts.deleteChecked"][1];
    expect(line.versions[1].contract).toBe(draftsDeleteCheckedV11);
    const composer = {
      storeId: "00000000-0000-4000-8000-000000000001",
      hostId: "host",
      draftId: "draft-1",
      expectedRevision: 1,
      operationId: "00000000-0000-4000-8000-000000000002",
    };
    const landing = { ...composer, kind: "landing" };
    for (const request of [composer, landing]) {
      expect(draftsDeleteCheckedRequestSchemaV11.parse(request)).toEqual(
        request,
      );
    }
    expect(
      draftsDeleteCheckedRequestSchemaV11.safeParse({
        ...landing,
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      line.versions[0].contract.requestSchema.safeParse(landing).success,
    ).toBe(false);

    const prepareFor10 = (request: object) =>
      prepareRequestPayload(
        hostRpcRegistry["drafts.deleteChecked"],
        { major: 1, minor: 1 },
        { major: 1, minor: 0 },
        request,
        "req-delete-10",
        "drafts.deleteChecked",
      );
    expect(prepareFor10(composer)).toEqual({
      onWireVersion: { major: 1, minor: 0 },
      onWirePayload: composer,
    });
    expect(() => prepareFor10(landing)).toThrow(
      expect.objectContaining({ code: "DOWNGRADE_UNSUPPORTED" }),
    );
  });

  it("accepts only a scoped checked delete and its operation result", () => {
    const line = hostRpcRegistry["drafts.deleteChecked"][1];
    expect(line.versions[0].contract).toBe(draftsDeleteCheckedV10);
    expect(line.downgradePathsFromLatest).toEqual({});
    const { requestSchema, responseSchema } = line.versions[0].contract;
    const operationId = "00000000-0000-4000-8000-000000000002";
    const request = {
      storeId: "00000000-0000-4000-8000-000000000001",
      hostId: "host",
      draftId: "draft-1",
      expectedRevision: Number.MAX_SAFE_INTEGER,
      operationId,
    };
    expect(requestSchema.parse(request)).toEqual(request);
    for (const change of [
      { storeId: "invalid" },
      { hostId: "" },
      { draftId: "" },
      { draftId: " draft-1" },
      { draftId: "draft-1 " },
      { expectedRevision: 0 },
      { expectedRevision: 1.5 },
      { expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
      { operationId: "invalid" },
      { kind: "chat-composer" },
    ]) {
      expect(requestSchema.safeParse({ ...request, ...change }).success).toBe(
        false,
      );
    }
    for (const status of ["deleted", "conflict", "unavailable"]) {
      const result = { operationId, status };
      expect(responseSchema.parse(result)).toEqual(result);
    }
    for (const result of [
      { status: "deleted" },
      { operationId: "invalid", status: "deleted" },
      { operationId, status: "saved" },
      { operationId, status: "deleted", saved: true },
    ]) {
      expect(responseSchema.safeParse(result).success).toBe(false);
    }
  });

  it("asks about 1 to 20 named files, with or without a task and chat", () => {
    const { requestSchema } =
      hostRpcRegistry["drafts.findFiles"][1].versions[0].contract;
    const file = { sha256: "ab".repeat(32), fileName: "notes.csv" };
    for (const request of [
      { epicId: null, chatId: null, files: [file] },
      { epicId: "epic-1", chatId: "chat-1", files: Array(20).fill(file) },
    ]) {
      expect(requestSchema.parse(request)).toEqual(request);
    }
    for (const files of [
      [],
      Array(21).fill(file),
      [{ ...file, sha256: "AB".repeat(32) }],
      [{ ...file, sha256: "ab".repeat(31) }],
      [{ ...file, fileName: "" }],
    ]) {
      expect(
        requestSchema.safeParse({ epicId: null, chatId: null, files }).success,
      ).toBe(false);
    }
  });

  it("answers about no more files than can be asked about", () => {
    const { responseSchema } =
      hostRpcRegistry["drafts.findFiles"][1].versions[0].contract;
    const digests = (count: number) => Array(count).fill("ab".repeat(32));
    const full = { missing: digests(20), unread: digests(20) };

    expect(responseSchema.parse(full)).toEqual(full);
    for (const answer of [
      { ...full, missing: digests(21) },
      { ...full, unread: digests(21) },
    ]) {
      expect(responseSchema.safeParse(answer).success).toBe(false);
    }
  });

  it("reads a file of up to 16 MiB, or answers that it is missing", () => {
    const { requestSchema, responseSchema } =
      hostRpcRegistry["drafts.readFile"][1].versions[0].contract;
    const largest = Buffer.alloc(POOL_FILE_MAX_BYTES).toString("base64");

    expect(requestSchema.safeParse({ sha256: "ab".repeat(32) }).success).toBe(
      true,
    );
    expect(requestSchema.safeParse({ sha256: "AB".repeat(32) }).success).toBe(
      false,
    );
    for (const answer of [
      { ok: true, bytesBase64: "" },
      { ok: true, bytesBase64: largest },
      { ok: false, reason: "missing" },
    ]) {
      expect(responseSchema.safeParse(answer).success).toBe(true);
    }
    for (const answer of [
      { ok: true, bytesBase64: `${largest}AAAA` },
      { ok: true },
      { ok: false, reason: "unread" },
    ]) {
      expect(responseSchema.safeParse(answer).success).toBe(false);
    }
  });

  it("refuses more held drafts for a computer than a list may name", () => {
    const held = Array.from(
      { length: DRAFTS_LIST_NAMED_IDS_MAX + 1 },
      (_, index) => ({ draftId: `draft-${index}`, revision: 1 }),
    );
    const parse = (count: number) =>
      draftsListForHostRequestSchema.safeParse({
        hostId: "host-1",
        held: held.slice(0, count),
      }).success;

    expect(parse(DRAFTS_LIST_NAMED_IDS_MAX)).toBe(true);
    expect(parse(DRAFTS_LIST_NAMED_IDS_MAX + 1)).toBe(false);
  });

  it("keeps every additive method optional and unsupported on older hosts", () => {
    const split = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    // `drafts.readBlob` is canonical at `@1.1` (the wire-cap minor) and
    // `drafts.putBlob` at `@1.2` (file attachments); `versions[0]` above still
    // pins the `@1.0` contract instance, so this is only the manifest's
    // ADVERTISED minor moving.
    //
    // `drafts.upsert` and `drafts.list` carry a harness id in their host->client
    // response, so `commandcode` opened major 2 on those two (1.0 frozen, with
    // parse-or-refuse / row-dropping bridges); the rest stay on major 1.
    const CANONICAL_LINE: Record<
      (typeof UNARY_METHODS)[number],
      { major: number; minor: number }
    > = {
      "drafts.upsert": { major: 2, minor: 1 },
      "drafts.delete": { major: 1, minor: 0 },
      "drafts.deleteChecked": { major: 1, minor: 1 },
      "drafts.list": { major: 2, minor: 2 },
      "drafts.retract": { major: 1, minor: 0 },
      "drafts.putBlob": { major: 1, minor: 2 },
      "drafts.readBlob": { major: 1, minor: 1 },
      "drafts.findFiles": { major: 1, minor: 0 },
      "drafts.readFile": { major: 1, minor: 0 },
      "drafts.listForHost": { major: 1, minor: 0 },
      "drafts.saveForHost": { major: 1, minor: 0 },
      "drafts.deleteForHost": { major: 1, minor: 0 },
    };
    for (const method of UNARY_METHODS) {
      expect(hostRpcRegistry[method].degrade).toEqual({ kind: "unsupported" });
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
      expect(split.manifest[method]).toBeUndefined();
      const line = CANONICAL_LINE[method];
      expect(split.optionalManifest[method]).toEqual({
        major: line.major,
        minor: line.minor,
        ...(line.major === 2 ? { supportedMajors: [1, 2] } : {}),
      });
    }
  });
});

describe("drafts wire documents", () => {
  it("accepts landing, interview, and stash-entry documents", () => {
    expect(draftDocumentSchema.parse(LANDING_DOCUMENT)).toEqual(
      LANDING_DOCUMENT,
    );
    expect(draftDocumentSchema.parse(INTERVIEW_DOCUMENT)).toEqual(
      INTERVIEW_DOCUMENT,
    );
    expect(draftDocumentSchema.parse(STASH_DOCUMENT)).toEqual(STASH_DOCUMENT);
  });

  it("keeps the store and revision together only on checked upserts", () => {
    const line = hostRpcRegistry["drafts.upsert"][2];
    const { requestSchema } = line.versions[line.latestMinor].contract;
    const storeId = "00000000-0000-4000-8000-000000000001";
    const legacy = { draft: draftWriteSchema.parse(LANDING_WRITE) };
    const checked = { ...legacy, storeId, expectedRevision: 0 };
    expect(requestSchema.parse(checked)).toEqual(checked);
    expect(requestSchema.parse(legacy)).toEqual(legacy);
    for (const fields of [
      { storeId },
      { expectedRevision: 1 },
      { storeId, expectedRevision: -1 },
      { storeId: "bad", expectedRevision: 0 },
    ]) {
      expect(requestSchema.safeParse({ ...legacy, ...fields }).success).toBe(
        false,
      );
    }
    expect(line.versions[0].contract.requestSchema.parse(checked)).toEqual(
      legacy,
    );
    const bridge = line.downgradePathsFromLatest[1];
    expect(bridge.downgradeRequest(legacy)).toEqual({
      ok: true,
      value: legacy,
    });
    expect(bridge.downgradeRequest(checked).ok).toBe(false);
  });

  it("never decodes a conflict as a successful echo", () => {
    const line = hostRpcRegistry["drafts.upsert"][2];
    const { responseSchema } = line.versions[line.latestMinor].contract;
    const draft = draftDocumentSchema.parse(LANDING_DOCUMENT);
    const conflict = { outcome: "conflict" as const, draft };
    const tombstone = { draftId: draft.draftId, revision: 2 };
    for (const response of [
      { draft },
      conflict,
      { outcome: "deleted", tombstone },
      { outcome: "deleted", tombstone: null },
      { outcome: "unavailable" },
    ]) {
      expect(responseSchema.parse(response)).toEqual(response);
    }
    expect(
      line.downgradePathsFromLatest[1].downgradeResponse(conflict).ok,
    ).toBe(false);
  });

  it("accepts an upsert write and a host-scoped empty list request", () => {
    expect(draftWriteSchema.parse(LANDING_WRITE)).toEqual(LANDING_WRITE);
    expect(draftsUpsertRequestSchema.parse({ draft: LANDING_WRITE })).toEqual({
      draft: LANDING_WRITE,
    });
    expect(draftsListRequestSchema.parse({})).toEqual({});
    expect(
      draftsListResponseSchema.parse({
        drafts: [LANDING_DOCUMENT],
        tombstones: [{ draftId: "gone", revision: 2 }],
        snapshotSeq: 10,
      }),
    ).toEqual({
      drafts: [LANDING_DOCUMENT],
      tombstones: [{ draftId: "gone", revision: 2 }],
      snapshotSeq: 10,
    });
    expect(
      draftsListResponseSchema.safeParse({ drafts: [LANDING_DOCUMENT] })
        .success,
    ).toBe(false);
    expect(
      draftsListResponseSchema.safeParse({
        drafts: [LANDING_DOCUMENT],
        snapshotSeq: 10,
      }).success,
    ).toBe(false);
  });

  it("binds the store only on list 2.2 and keeps the named 2.1 request", () => {
    const registry = hostRpcRegistry["drafts.list"];
    expect(registry[2].versions[2].contract).toBe(draftsListV22);
    const v21 = draftsListV21.schemaVersion;
    const v22 = draftsListV22.schemaVersion;
    const request = { draftIds: ["draft-1"] };
    for (const [client, host] of [
      [v21, v22],
      [v22, v21],
    ] as const) {
      expect(
        prepareRequestPayload(
          registry,
          client,
          host,
          request,
          "req",
          "drafts.list",
        ),
      ).toEqual({
        onWireVersion: v21,
        onWirePayload: request,
      });
    }
    const snapshot = { drafts: [], tombstones: [], snapshotSeq: 7 };
    const bound = {
      ...snapshot,
      storeId: "00000000-0000-4000-8000-000000000001",
    };
    expect(draftsListV22.responseSchema.parse(bound)).toEqual(bound);
    expect(draftsListV22.responseSchema.parse(snapshot)).toEqual(snapshot);
    expect(
      draftsListV22.responseSchema.safeParse({ ...snapshot, storeId: null })
        .success,
    ).toBe(false);
    expect(draftsListV21.responseSchema.parse(bound)).toEqual(snapshot);
    expect(upgradeResponseToVersion(registry, v21, v22, snapshot)).toEqual(
      snapshot,
    );
    expect(downgradeResponseAcrossMajors(registry, 2, 1, bound)).toEqual({
      ok: true,
      value: snapshot,
    });
  });

  it("handles drafts.list@2.1 optional draftIds, cap, upgrades, and downgrades", () => {
    const registry = hostRpcRegistry["drafts.list"];
    expect(registry[2].latestMinor).toBe(2);
    expect(registry[2].versions[0].contract).toBe(draftsListV20);
    expect(registry[2].versions[1].contract).toBe(draftsListV21);

    expect(draftsListRequestSchemaV21.parse({})).toEqual({});
    expect(
      draftsListRequestSchemaV21.parse({ draftIds: ["draft-1", "draft-2"] }),
    ).toEqual({ draftIds: ["draft-1", "draft-2"] });
    expect(
      draftsListRequestSchemaV21.safeParse({ draftIds: [""] }).success,
    ).toBe(false);

    const atCap = Array.from(
      { length: DRAFTS_LIST_NAMED_IDS_MAX },
      (_, index) => `draft-${index}`,
    );
    expect(
      draftsListRequestSchemaV21.safeParse({ draftIds: atCap }).success,
    ).toBe(true);
    expect(
      draftsListRequestSchemaV21.safeParse({
        draftIds: [...atCap, "draft-over-cap"],
      }).success,
    ).toBe(false);

    const upgradedFrom20 = upgradeRequestToVersion(
      registry,
      { major: 2, minor: 0 },
      { major: 2, minor: 1 },
      {},
    );
    expect(upgradedFrom20).toEqual({});

    const preparedFor20 = prepareRequestPayload(
      registry,
      { major: 2, minor: 1 },
      { major: 2, minor: 0 },
      { draftIds: ["draft-1"] },
      "req-20",
      "drafts.list",
    );
    expect(preparedFor20).toEqual({
      onWireVersion: { major: 2, minor: 0 },
      onWirePayload: {},
    });

    const downgradedTo10 = downgradeRequestAcrossMajors(registry, 2, 1, {
      draftIds: ["draft-1"],
    });
    expect(downgradedTo10).toEqual({ ok: true, value: {} });

    const preparedFor10 = prepareRequestPayload(
      registry,
      { major: 2, minor: 1 },
      { major: 1, minor: 0 },
      { draftIds: ["draft-1"] },
      "req-10",
      "drafts.list",
    );
    expect(preparedFor10).toEqual({
      onWireVersion: { major: 1, minor: 0 },
      onWirePayload: {},
    });
  });

  it("accepts putBlob and readBlob round-trip shapes and refuses a digest mismatch / missing", () => {
    const sha = "ab".repeat(32);
    expect(
      draftsPutBlobRequestSchema.parse({
        sha256: sha,
        bytesBase64: "AQID",
      }),
    ).toEqual({ sha256: sha, bytesBase64: "AQID" });
    expect(draftsPutBlobResponseSchema.parse({ ok: true })).toEqual({
      ok: true,
    });
    expect(
      draftsPutBlobResponseSchema.parse({
        ok: false,
        reason: "digest-mismatch",
      }),
    ).toEqual({ ok: false, reason: "digest-mismatch" });
    expect(draftsReadBlobRequestSchema.parse({ sha256: sha })).toEqual({
      sha256: sha,
    });
    expect(
      draftsReadBlobResponseSchema.parse({
        ok: true,
        bytesBase64: "AQID",
      }),
    ).toEqual({ ok: true, bytesBase64: "AQID" });
    expect(
      draftsReadBlobResponseSchema.parse({ ok: false, reason: "missing" }),
    ).toEqual({ ok: false, reason: "missing" });
    expect(
      draftsPutBlobRequestSchema.safeParse({
        sha256: "not-a-hash",
        bytesBase64: "AQID",
      }).success,
    ).toBe(false);
  });

  it("rejects a write whose runSettings omit serviceTier or profileId", () => {
    const settings = LANDING_WRITE.portable.runSettings;
    const result = draftWriteSchema.safeParse({
      ...LANDING_WRITE,
      portable: {
        ...LANDING_WRITE.portable,
        runSettings: {
          harnessId: settings.harnessId,
          model: settings.model,
          permissionMode: settings.permissionMode,
          reasoningEffort: settings.reasoningEffort,
          agentMode: settings.agentMode,
        },
      },
    });
    expect(result.success).toBe(false);
  });

  it("maps the five UI kinds onto the three dialect kinds", () => {
    expect(draftDialectKindOf("landing")).toBe("draft");
    expect(draftDialectKindOf("new-chat")).toBe("draft");
    expect(draftDialectKindOf("chat-composer")).toBe("draft");
    expect(draftDialectKindOf("interview")).toBe("interview");
    expect(draftDialectKindOf("stash-entry")).toBe("stash-entry");
    expect(draftSurfaceKindOf("landing")).toBe("landing");
    expect(draftSurfaceKindOf("interview")).toBeNull();
    expect(draftSurfaceKindOf("stash-entry")).toBeNull();
  });

  it("defaults `supersedes` to null on a write and round-trips it on a document", () => {
    const { supersedes: _omitted, ...writeWithoutSupersedes } = LANDING_WRITE;
    expect(draftWriteSchema.parse(writeWithoutSupersedes)).toEqual(
      LANDING_WRITE,
    );
    const forkWrite = { ...LANDING_WRITE, supersedes: "draft-ancestor" };
    expect(draftWriteSchema.parse(forkWrite)).toEqual(forkWrite);
    expect(
      draftWriteSchema.safeParse({ ...LANDING_WRITE, supersedes: "" }).success,
    ).toBe(false);

    const reminted = { ...LANDING_DOCUMENT, supersedes: "draft-ancestor" };
    expect(draftDocumentSchema.parse(reminted)).toEqual(reminted);
    expect(draftDocumentSchema.parse(LANDING_DOCUMENT).supersedes).toBeNull();
  });

  it("defaults a document's `supersedes` to null for a host that predates it", () => {
    const { supersedes: _omitted, ...legacy } = LANDING_DOCUMENT;
    expect(draftDocumentSchema.parse(legacy)).toEqual(LANDING_DOCUMENT);
  });

  it("keeps the claim method out of the registry and shapes retract as a boolean", () => {
    expect("drafts.claim" in hostRpcRegistry).toBe(false);
    expect(draftsRetractRequestSchema.parse({ draftId: "draft-1" })).toEqual({
      draftId: "draft-1",
    });
    expect(draftsRetractRequestSchema.safeParse({ draftId: "" }).success).toBe(
      false,
    );
    expect(draftsRetractResponseSchema.parse({ retracted: true })).toEqual({
      retracted: true,
    });
    expect(draftsRetractResponseSchema.parse({ retracted: false })).toEqual({
      retracted: false,
    });
  });

  it("carries stale-authority on a replica's publication halt", () => {
    const replica = {
      ...LANDING_DOCUMENT,
      origin: "replica" as const,
      publication: {
        status: "unknown" as const,
        lastPublishedAt: 1_753_000_000_000,
        publishedRevision: 1,
        halted: {
          cause: "stale-authority" as const,
          since: 1_753_000_300_000,
        },
      },
    };
    expect(draftDocumentSchema.parse(replica)).toEqual(replica);
  });
});

describe("drafts.subscribe@1.0 contract", () => {
  it("declares the method at 1.0 and registers it in the stream registry", () => {
    expect(draftsSubscribeV10.method).toBe(STREAM_METHOD);
    expect(draftsSubscribeV10.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(
      buildStreamManifest(hostStreamRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR)[
        STREAM_METHOD
      ],
    ).toEqual({
      // 1.1 is canonical: it binds the live server frame (Command Code ids)
      // above the frozen 1.0 that the released hosts shipped.
      major: 1,
      minor: 1,
    });
    expect(hostStreamRpcRegistry[STREAM_METHOD][1].versions[0].contract).toBe(
      draftsSubscribeV10,
    );
    expect(hostStreamRpcRegistry[STREAM_METHOD][1].versions[1].contract).toBe(
      draftsSubscribeV11,
    );
  });

  it("stays out of the unary released floor", () => {
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(STREAM_METHOD);
  });

  it("opens host-scoped, with no resume cursor at 1.0", () => {
    expect(draftsSubscribeOpenRequestSchemaV10.parse({})).toEqual({});
    expect(Object.keys(draftsSubscribeOpenRequestSchemaV10.shape)).toEqual([]);
  });

  it("is compatible with itself on the stream handshake", () => {
    const manifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    const result = checkStreamMethodCompatibility(
      hostStreamRpcRegistry,
      manifest,
      manifest,
      "host",
      STREAM_METHOD,
    );
    expect(result.ok).toBe(true);
  });
});

describe("drafts.subscribeChanges@1.0 contract", () => {
  const CHANGES_METHOD = "drafts.subscribeChanges";
  const manifest = buildStreamManifest(
    hostStreamRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );

  it("registers one stream at 1.0, off the released floor", () => {
    expect(draftsSubscribeChangesV10.method).toBe(CHANGES_METHOD);
    expect(manifest[CHANGES_METHOD]).toEqual({ major: 1, minor: 0 });
    expect(hostStreamRpcRegistry[CHANGES_METHOD][1].versions[0].contract).toBe(
      draftsSubscribeChangesV10,
    );
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(CHANGES_METHOD);
  });

  it("is refused alone by a peer that lacks it, whose other draft stream still works", () => {
    const { [CHANGES_METHOD]: _absent, ...older } = manifest;
    const compatible = (peer: typeof older, method: string): boolean =>
      checkStreamMethodCompatibility(
        hostStreamRpcRegistry,
        manifest,
        peer,
        "host",
        method,
      ).ok;

    expect(compatible(manifest, CHANGES_METHOD)).toBe(true);
    expect(compatible(older, CHANGES_METHOD)).toBe(false);
    expect(compatible(older, STREAM_METHOD)).toBe(true);
  });
});

describe("drafts.subscribe@1.0 frames", () => {
  it("parses an advisory scope frame without storeSeq", () => {
    const frame = {
      kind: "scope" as const,
      hasBinaryPayload: false as const,
      scopeId: "scp_testdraftsscopeid000001",
    };
    expect(draftsSubscribeServerFrameSchemaV10.parse(frame)).toEqual(frame);
    expect(
      draftsSubscribeServerFrameSchemaV10.safeParse({
        kind: "scope",
        hasBinaryPayload: false,
      }).success,
    ).toBe(false);
  });

  it("parses an upsert whose envelope revision matches its row", () => {
    const frame = {
      kind: "upsert" as const,
      hasBinaryPayload: false as const,
      storeSeq: 12,
      draftId: LANDING_DOCUMENT.draftId,
      revision: LANDING_DOCUMENT.revision,
      draft: LANDING_DOCUMENT,
    };
    expect(draftsSubscribeServerFrameSchemaV10.parse(frame)).toEqual(frame);
  });

  it("rejects an upsert whose envelope addresses a different draft", () => {
    const result = draftsSubscribeServerFrameSchemaV10.safeParse({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 12,
      draftId: "some-other-draft",
      revision: LANDING_DOCUMENT.revision,
      draft: LANDING_DOCUMENT,
    });
    expect(result.success).toBe(false);
  });

  it("refuses revision 0 for a deletion on both the frame and the list", () => {
    expect(
      draftsSubscribeServerFrameSchemaV10.safeParse({
        kind: "delete",
        hasBinaryPayload: false,
        storeSeq: 15,
        draftId: "draft-1",
        revision: 0,
      }).success,
    ).toBe(false);
    expect(
      draftsListResponseSchema.safeParse({
        drafts: [],
        tombstones: [{ draftId: "draft-1", revision: 0 }],
        snapshotSeq: 15,
      }).success,
    ).toBe(false);
  });

  it("rejects a composer write that omits `closed`", () => {
    const portableWithoutClosed = {
      content: LANDING_WRITE.portable.content,
      selection: LANDING_WRITE.portable.selection,
      runSettings: LANDING_WRITE.portable.runSettings,
      composerMode: LANDING_WRITE.portable.composerMode,
      blobHashes: LANDING_WRITE.portable.blobHashes,
    };
    expect(
      draftWriteSchema.safeParse({
        ...LANDING_WRITE,
        portable: portableWithoutClosed,
      }).success,
    ).toBe(false);
    // The document/reader side keeps the 1.0 default so an older head still
    // decodes as open.
    const decoded = draftDocumentSchema.parse({
      ...LANDING_DOCUMENT,
      portable: portableWithoutClosed,
    });
    expect(decoded.kind).toBe("landing");
    if (decoded.kind !== "landing") return;
    expect(decoded.portable.closed).toBe(false);
  });

  it("rejects an upsert whose envelope revision differs from its row", () => {
    const result = draftsSubscribeServerFrameSchemaV10.safeParse({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 12,
      draftId: LANDING_DOCUMENT.draftId,
      revision: LANDING_DOCUMENT.revision + 1,
      draft: LANDING_DOCUMENT,
    });
    expect(result.success).toBe(false);
  });

  it("parses a delete that carries the host revision and storeSeq", () => {
    const frame = {
      kind: "delete" as const,
      hasBinaryPayload: false as const,
      storeSeq: 15,
      draftId: "draft-1",
      revision: 4,
    };
    expect(draftsSubscribeServerFrameSchemaV10.parse(frame)).toEqual(frame);
    expect(
      draftsSubscribeServerFrameSchemaV10.safeParse({
        kind: "delete",
        hasBinaryPayload: false,
        draftId: "draft-1",
        revision: 4,
      }).success,
    ).toBe(false);
  });

  it("does not let a buffered stale delete erase a newer list row", () => {
    // Bootstrap: list returned revision 3. A delayed delete at revision 2
    // must drop; applying it unconditionally would wipe the newer snapshot
    // and then reject a later rev-3 revival as "absorbing".
    const afterList = { kind: "row" as const, revision: 3 };
    const snapshotSeq = 10;
    expect(
      draftSubscribeFrameApplies(
        afterList,
        { revision: 2, storeSeq: 8 },
        snapshotSeq,
      ),
    ).toBe(false);
    expect(
      draftSubscribeFrameApplies(
        afterList,
        { revision: 3, storeSeq: 10 },
        snapshotSeq,
      ),
    ).toBe(false);
    expect(
      draftSubscribeFrameApplies(
        afterList,
        { revision: 4, storeSeq: 11 },
        snapshotSeq,
      ),
    ).toBe(true);

    const tombstone = {
      kind: "tombstone" as const,
      revision: 4,
      storeSeq: 11,
    };
    expect(
      draftSubscribeFrameApplies(
        tombstone,
        { revision: 3, storeSeq: 10 },
        snapshotSeq,
      ),
    ).toBe(false);
    expect(
      draftSubscribeFrameApplies(
        tombstone,
        { revision: 5, storeSeq: 12 },
        snapshotSeq,
      ),
    ).toBe(true);
  });

  it("applies present-state upsert and delete under the same strictly-greater revision rule", () => {
    const snapshotSeq = 10;
    expect(
      draftSubscribeFrameApplies(
        { kind: "row", revision: 1 },
        { revision: 1, storeSeq: 11 },
        snapshotSeq,
      ),
    ).toBe(false);
    expect(
      draftSubscribeFrameApplies(
        { kind: "tombstone", revision: 2, storeSeq: 9 },
        { revision: 3, storeSeq: 11 },
        snapshotSeq,
      ),
    ).toBe(true);
  });

  it("drops a buffered pre-delete upsert against an omitted list id", () => {
    // Reviewer case: list snapshotSeq=N omits a draft deleted at rev 10.
    // Buffered upsert (rev 7, storeSeq < N) must not revive it.
    const snapshotSeq = 20;
    expect(
      draftSubscribeFrameApplies(
        { kind: "absent" },
        { revision: 7, storeSeq: 14 },
        snapshotSeq,
      ),
    ).toBe(false);
  });

  it("applies a post-snapshot create against absent", () => {
    const snapshotSeq = 20;
    expect(
      draftSubscribeFrameApplies(
        { kind: "absent" },
        { revision: 1, storeSeq: 21 },
        snapshotSeq,
      ),
    ).toBe(true);
  });

  it("applies a post-snapshot delete against absent as a tombstone", () => {
    const snapshotSeq = 20;
    expect(
      draftSubscribeFrameApplies(
        { kind: "absent" },
        { revision: 1, storeSeq: 22 },
        snapshotSeq,
      ),
    ).toBe(true);
  });

  it("drops an equal-seq frame against absent", () => {
    const snapshotSeq = 20;
    expect(
      draftSubscribeFrameApplies(
        { kind: "absent" },
        { revision: 7, storeSeq: 20 },
        snapshotSeq,
      ),
    ).toBe(false);
  });

  it("accepts a flush client frame for publication coalescing", () => {
    expect(
      draftsSubscribeClientFrameSchemaV10.parse({
        kind: "flush",
        hasBinaryPayload: false,
        draftIds: ["draft-1"],
      }),
    ).toEqual({
      kind: "flush",
      hasBinaryPayload: false,
      draftIds: ["draft-1"],
    });
    expect(
      draftsSubscribeClientFrameSchemaV10.parse({
        kind: "ping",
        hasBinaryPayload: false,
      }),
    ).toEqual({
      kind: "ping",
      hasBinaryPayload: false,
    });
    expect(
      draftsSubscribeClientFrameSchemaV10.parse({
        kind: "flush",
        hasBinaryPayload: false,
        draftIds: [],
      }),
    ).toEqual({
      kind: "flush",
      hasBinaryPayload: false,
      draftIds: [],
    });
  });
});
