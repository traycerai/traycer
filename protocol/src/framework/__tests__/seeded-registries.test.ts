import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  downgradeRecordAcrossMajors,
  getRecordSchema,
  loadRecord,
  validateVersionedRecordRegistry,
} from "@traycer/protocol/framework/index";
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import {
  chatHeadRecordV1270,
  chatShardRecordV1270,
  draftComposerHeadRecordV110,
  draftHeadRecordV100,
  epicRecordV200,
  epicRecordV300,
  epicRecordV400,
  persistenceRecordRegistry,
} from "@traycer/protocol/persistence/registry";
import {
  chatHeadRecordV1270 as chatSyncHeadContract,
  chatShardRecordV1270 as chatSyncShardContract,
  chatSyncRecordRegistry,
} from "@traycer/protocol/persistence/chat-sync-registry";
import {
  buildDeletedEpicArtifact,
  epicArtifactSchema,
} from "@traycer/protocol/persistence/epic/artifacts";
import { CHAT_SYNC_SCHEMA_VERSION } from "@traycer/protocol/persistence/chat-sync/version";

/**
 * Smoke test that the seeded record registries survive the structural
 * + JSON-Schema compatibility validators. Construction (`define*`) is
 * structural-only, so a broken seed no longer blows up on import; these
 * assertions call the full validators explicitly. The host RPC registries are
 * validated once, with every other static registry, in
 * `protocol/scripts/compat/__tests__/static-registries.test.ts`.
 *
 * The CloudData RPC registry has moved out of `protocol/` and now lives
 * beside the `CloudDataClient` HTTP client in the cloud data client
 * (internal, not in this repo). The cloud catalog
 * (`epic-light`), repo association, and workspace-association cached
 * records moved with it; this file keeps only the narrowed persistence
 * (`2.0.0` / V200 epic record) registries honest.
 */

describe("seeded protocol registries", () => {
  it("persistence record registry validates", () => {
    expect(() =>
      validateVersionedRecordRegistry(persistenceRecordRegistry),
    ).not.toThrow();
  });

  it("chat-sync record registry validates", () => {
    expect(() =>
      validateVersionedRecordRegistry(chatSyncRecordRegistry),
    ).not.toThrow();
  });

  it("chat-sync and persistence registries resolve the same schema instances", () => {
    // The contracts are defined once in chat-sync-registry.ts and re-exported
    // / re-registered by registry.ts, so a worker that imports only the
    // narrow registry still hashes the same schema object the host uses.
    expect(getRecordSchema(chatSyncRecordRegistry, "chat-head", "latest")).toBe(
      getRecordSchema(persistenceRecordRegistry, "chat-head", "latest"),
    );
    expect(
      getRecordSchema(chatSyncRecordRegistry, "chat-shard", "latest"),
    ).toBe(getRecordSchema(persistenceRecordRegistry, "chat-shard", "latest"));
    expect(chatHeadRecordV1270).toBe(chatSyncHeadContract);
    expect(chatShardRecordV1270).toBe(chatSyncShardContract);
  });

  it("chat-sync record registry has only the two publication records", () => {
    expect(Object.keys(chatSyncRecordRegistry)).toEqual([
      "chat-head",
      "chat-shard",
    ]);
  });

  it("versions the shared Reasonix harness id as a new record major", () => {
    expect(Object.keys(commonRecordRegistry["harness-id"]).sort()).toEqual([
      "1",
      "2",
    ]);
    expect(
      loadRecord(commonRecordRegistry, "harness-id", "claude", {
        major: 1,
        minor: 0,
      }),
    ).toBe("claude");
    expect(
      downgradeRecordAcrossMajors(
        commonRecordRegistry["harness-id"],
        2,
        1,
        "claude",
      ),
    ).toEqual({ ok: true, value: "claude" });
    expect(
      downgradeRecordAcrossMajors(
        commonRecordRegistry["harness-id"],
        2,
        1,
        "reasonix",
      ),
    ).toEqual({
      ok: false,
      error: {
        code: "DOWNGRADE_UNSUPPORTED",
        message: "This harness cannot be represented by harness-id record 1.0",
      },
    });
  });

  it("versions the shared artifact kind as a new record major", () => {
    expect(
      Object.keys(commonRecordRegistry["epic-artifact-kind"]).sort(),
    ).toEqual(["1", "2"]);
    expect(
      commonRecordRegistry["epic-artifact-kind"][2].versions[
        commonRecordRegistry["epic-artifact-kind"][2].latestMinor
      ].contract.schemaVersion,
    ).toEqual({ major: 2, minor: 0 });

    for (const kind of ["spec", "ticket", "story", "review"] as const) {
      expect(
        loadRecord(commonRecordRegistry, "epic-artifact-kind", kind, {
          major: 1,
          minor: 0,
        }),
      ).toBe(kind);
      expect(
        downgradeRecordAcrossMajors(
          commonRecordRegistry["epic-artifact-kind"],
          2,
          1,
          kind,
        ),
      ).toEqual({ ok: true, value: kind });
    }

    // Every kind added after 1.0 takes the same refusal. The message stays
    // kind-neutral because naming the first new kind would misreport every
    // kind added after it. The schema checks keep the refusal honest: it only
    // means something while 2.0 accepts the kind and 1.0 rejects it.
    for (const kind of ["html", "canvas", "file"] as const) {
      expect(
        getRecordSchema(
          commonRecordRegistry,
          "epic-artifact-kind",
          "latest",
        ).safeParse(kind).success,
      ).toBe(true);
      expect(
        getRecordSchema(commonRecordRegistry, "epic-artifact-kind", {
          major: 1,
          minor: 0,
        }).safeParse(kind).success,
      ).toBe(false);
      expect(
        downgradeRecordAcrossMajors(
          commonRecordRegistry["epic-artifact-kind"],
          2,
          1,
          kind,
        ),
      ).toEqual({
        ok: false,
        error: {
          code: "DOWNGRADE_UNSUPPORTED",
          message:
            "This artifact kind cannot be represented by epic-artifact-kind record 1.0",
        },
      });
    }
  });

  it("versions the cancelled ticket status as a new record major", () => {
    for (const status of [0, 1, 2] as const) {
      expect(
        loadRecord(commonRecordRegistry, "ticket-status", status, {
          major: 1,
          minor: 0,
        }),
      ).toBe(status);
      expect(
        downgradeRecordAcrossMajors(
          commonRecordRegistry["ticket-status"],
          2,
          1,
          status,
        ),
      ).toEqual({ ok: true, value: status });
    }
    expect(
      getRecordSchema(
        commonRecordRegistry,
        "ticket-status",
        "latest",
      ).safeParse(3).success,
    ).toBe(true);
    expect(
      getRecordSchema(commonRecordRegistry, "ticket-status", {
        major: 1,
        minor: 0,
      }).safeParse(3).success,
    ).toBe(false);
    // A 1.0 reader has one closed status.
    expect(
      downgradeRecordAcrossMajors(
        commonRecordRegistry["ticket-status"],
        2,
        1,
        3,
      ),
    ).toEqual({ ok: true, value: 2 });
  });

  it("persistence owns the epic, room-metadata, chat-sync and draft-head records", () => {
    expect(Object.keys(persistenceRecordRegistry).sort()).toEqual([
      "chat-head",
      "chat-shard",
      "draft-composer-head",
      "draft-head",
      "epic",
      "room-metadata",
    ]);
    expect(Object.keys(persistenceRecordRegistry.epic).sort()).toEqual([
      "2",
      "3",
      "4",
      "5",
    ]);
    expect(
      Object.keys(persistenceRecordRegistry["room-metadata"]).sort(),
    ).toEqual(["1"]);
    expect(Object.keys(persistenceRecordRegistry["chat-head"]).sort()).toEqual([
      "1",
    ]);
    expect(Object.keys(persistenceRecordRegistry["chat-shard"]).sort()).toEqual(
      ["1"],
    );
    expect(Object.keys(persistenceRecordRegistry["draft-head"]).sort()).toEqual(
      ["1"],
    );
    expect(
      Object.keys(persistenceRecordRegistry["draft-composer-head"]).sort(),
    ).toEqual(["1"]);
    expect(
      Object.keys(
        persistenceRecordRegistry["draft-composer-head"][1].versions,
      ).sort(),
    ).toEqual(["1"]);
  });

  it("keeps the legacy draft head at 1.0 and resolves the composer head at 1.1", () => {
    expect(draftHeadRecordV100.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(draftComposerHeadRecordV110.schemaVersion).toEqual({
      major: 1,
      minor: 1,
    });
    expect(
      getRecordSchema(persistenceRecordRegistry, "draft-head", "latest"),
    ).toBe(draftHeadRecordV100.schema);
    expect(
      getRecordSchema(
        persistenceRecordRegistry,
        "draft-composer-head",
        "latest",
      ),
    ).toBe(draftComposerHeadRecordV110.schema);
  });

  it("registers both chat-sync records on one version line", () => {
    // A shard embeds the sub-schemas the head's core is built from, so every
    // change that moves one moves the other. Bound to the SAME constant object,
    // not two equal literals - see `chat-sync/version.ts`.
    // Indexed by the pinned constant rather than a hard-coded minor: this
    // assertion is about the two records sharing ONE version object, and a
    // literal here would have to be edited on every chat-sync bump - turning a
    // green run into a chore instead of a check.
    expect(
      persistenceRecordRegistry["chat-head"][1].versions[
        CHAT_SYNC_SCHEMA_VERSION.minor
      ].contract.schemaVersion,
    ).toBe(
      persistenceRecordRegistry["chat-shard"][1].versions[
        CHAT_SYNC_SCHEMA_VERSION.minor
      ].contract.schemaVersion,
    );
  });

  it("latest local epic record captures on-disk-only fields", () => {
    const epicRecordV500 =
      persistenceRecordRegistry.epic[5].versions[0].contract;
    const onDiskEpicKeys = Object.keys(epicRecordV500.schema.shape);

    expect(epicRecordV500.schemaVersion).toEqual({ major: 5, minor: 0 });

    // `artifacts` and `deletedArtifacts` are the unified on-disk
    // replacements for the four per-kind maps (specs / tickets / stories
    // / reviews) the V200 / `2.0.0` authority uses. `chats` is also
    // on-disk-only.
    for (const field of ["chats", "artifacts", "deletedArtifacts"]) {
      expect(onDiskEpicKeys).toContain(field);
    }
  });

  it("upgrades Epic 2.0 and refuses a lossy Reasonix downgrade", () => {
    const v200 = {
      id: "epic-1",
      title: "Epic",
      isTitleEditedByUser: false,
      createdAt: 1,
      updatedAt: 1,
      chats: {},
      artifacts: {},
      deletedArtifacts: {},
    };
    const upgraded = loadRecord(persistenceRecordRegistry, "epic", v200, {
      major: 2,
      minor: 0,
    });
    expect(upgraded).toMatchObject(v200);
    // `loadRecord` returns the live (seven-kind) epic. The 3.0 bridge accepts
    // only the registered 3.0 record, so re-parse against that major first.
    const upgradedAsV300 =
      persistenceRecordRegistry.epic[3].versions[0].contract.schema.parse(
        upgraded,
      );
    expect(
      downgradeRecordAcrossMajors(
        persistenceRecordRegistry.epic,
        3,
        2,
        upgradedAsV300,
      ),
    ).toMatchObject({ ok: true });

    const reasonixEpic =
      persistenceRecordRegistry.epic[3].versions[0].contract.schema.parse({
        ...v200,
        chats: {
          "chat-1": {
            parentId: null,
            id: "chat-1",
            userId: "user-1",
            hostId: "host-1",
            title: "Reasonix chat",
            createdAt: 1,
            updatedAt: 1,
            isTitleEditedByUser: false,
            messages: [],
            settings: {
              harnessId: "reasonix",
              model: "reasonix/model",
              permissionMode: "supervised",
              reasoningEffort: null,
              agentMode: "regular",
            },
          },
        },
      });
    expect(
      downgradeRecordAcrossMajors(
        persistenceRecordRegistry.epic,
        3,
        2,
        reasonixEpic,
      ),
    ).toEqual({
      ok: false,
      error: {
        code: "DOWNGRADE_UNSUPPORTED",
        message:
          "Epic contains harness state that the 2.0 record contract cannot represent",
      },
    });
  });
  describe("Epic 3.0 to 4.0 (HTML, canvas and file artifacts)", () => {
    const markdownArtifact = {
      kind: "spec" as const,
      id: "artifact-1",
      folderName: "spec-1",
      title: "Spec",
      artifactRoomId: "room-1",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
    };
    const epicV300 = {
      id: "epic-1",
      title: "Epic",
      isTitleEditedByUser: false,
      createdAt: 1,
      updatedAt: 1,
      chats: {},
      artifacts: { "artifact-1": markdownArtifact },
      deletedArtifacts: {},
    };
    const htmlArtifact = {
      kind: "html" as const,
      id: "artifact-2",
      folderName: "page-1",
      title: "Page",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
      layout: "folder" as const,
      head: { files: {}, capturedAt: 1 },
    };

    it("upgrades a stored 3.0 epic by parsing it as is", () => {
      const upgraded = loadRecord(persistenceRecordRegistry, "epic", epicV300, {
        major: 3,
        minor: 0,
      });
      expect(upgraded).toMatchObject(epicV300);
    });

    it("downgrades a 4.0 epic holding only markdown artifacts to 3.0 and 2.0", () => {
      const current =
        persistenceRecordRegistry.epic[4].versions[0].contract.schema.parse(
          epicV300,
        );
      for (const target of [3, 2] as const) {
        expect(
          downgradeRecordAcrossMajors(
            persistenceRecordRegistry.epic,
            4,
            target,
            current,
          ),
        ).toMatchObject({ ok: true });
      }
    });

    const canvasArtifact = {
      kind: "canvas" as const,
      id: "artifact-3",
      folderName: "canvas-1",
      title: "Canvas",
      artifactRoomId: "room-3",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
      layout: "folder" as const,
      head: { files: {}, capturedAt: 1 },
    };
    const fileArtifact = {
      kind: "file" as const,
      id: "artifact-4",
      folderName: "file-1",
      title: "File",
      createdAt: 1,
      updatedAt: 1,
      createdManually: false,
      parentId: null,
      layout: "file" as const,
      object: {
        sha256: "a".repeat(64),
        byteLength: 12,
        mediaType: "text/html",
        status: "published" as const,
      },
    };
    const newKindArtifacts = [
      { label: "html", id: "artifact-2", artifact: htmlArtifact },
      { label: "canvas", id: "artifact-3", artifact: canvasArtifact },
      { label: "file", id: "artifact-4", artifact: fileArtifact },
    ] as const;

    function expectRefusedAtEveryOlderMajor(
      current: z.infer<typeof epicRecordV400.schema>,
    ): void {
      for (const target of [3, 2] as const) {
        expect(
          downgradeRecordAcrossMajors(
            persistenceRecordRegistry.epic,
            4,
            target,
            current,
          ),
        ).toMatchObject({
          ok: false,
          error: { code: "DOWNGRADE_UNSUPPORTED" },
        });
      }
    }

    it.each(newKindArtifacts)(
      "refuses to downgrade a 4.0 epic holding a live $label artifact",
      ({ id, artifact }) => {
        const withNewKind =
          persistenceRecordRegistry.epic[4].versions[0].contract.schema.parse({
            ...epicV300,
            artifacts: { ...epicV300.artifacts, [id]: artifact },
          });
        expectRefusedAtEveryOlderMajor(withNewKind);
      },
    );

    // A tombstone is the only trace of a deleted artifact. An older reader
    // would drop its kind, so the revive would no longer know what to restore.
    it.each(newKindArtifacts)(
      "refuses to downgrade a 4.0 epic whose only $label content is a tombstone",
      ({ id, artifact }) => {
        const tombstone = buildDeletedEpicArtifact(
          epicArtifactSchema.parse(artifact),
          "2026-10-18T00:00:00.000Z",
        );
        const withTombstone =
          persistenceRecordRegistry.epic[4].versions[0].contract.schema.parse({
            ...epicV300,
            deletedArtifacts: { [id]: tombstone },
          });
        expect(Object.keys(withTombstone.artifacts)).toEqual(["artifact-1"]);
        expectRefusedAtEveryOlderMajor(withTombstone);
      },
    );
  });

  describe("Epic 4.0 to 5.0 (cancelled tickets)", () => {
    function olderTicket(status: number) {
      return {
        kind: "ticket" as const,
        id: "artifact-1",
        folderName: "ticket-1",
        title: "Ticket",
        artifactRoomId: "room-1",
        createdAt: 1,
        updatedAt: 1,
        createdManually: false,
        parentId: null,
        assignee: "",
        status,
      };
    }

    function epic(
      artifacts: Readonly<Record<string, object>>,
      deletedArtifacts: Readonly<Record<string, object>>,
    ) {
      return {
        id: "epic-1",
        title: "Epic",
        isTitleEditedByUser: false,
        createdAt: 1,
        updatedAt: 1,
        chats: {},
        artifacts,
        deletedArtifacts,
      };
    }

    function epicWithLiveTicket(status: number) {
      return epic({ "artifact-1": olderTicket(status) }, {});
    }

    function epicWithTombstone(status: number) {
      const tombstone = buildDeletedEpicArtifact(
        epicArtifactSchema.parse(olderTicket(2)),
        "2026-10-18T00:00:00.000Z",
      );
      return epic({}, { "artifact-1": { ...tombstone, status } });
    }

    /** A complete artifact whose markdown head's scalars name `claimed`. */
    function olderHeaded(
      kind: "ticket" | "story",
      status: number,
      claimed: { readonly assignee?: string },
    ) {
      return {
        ...olderTicket(2),
        kind,
        head: {
          files: {
            "revision.json": {
              sha256: "a".repeat(64),
              byteLength: 12,
              mediaType: "application/json",
              status: "published",
              seq: 1,
              scalars: { kind, title: "Ticket", ...claimed, status },
            },
          },
          capturedAt: 1,
        },
      };
    }

    /** A complete ticket whose markdown head's scalars say `status`. */
    function epicWithHeadScalars(status: number) {
      return epic(
        { "artifact-1": olderHeaded("ticket", status, { assignee: "" }) },
        {},
      );
    }

    const entryPlaces = [
      { place: "a live ticket", holding: epicWithLiveTicket },
      { place: "a tombstone", holding: epicWithTombstone },
    ];
    const everyPlace = [
      ...entryPlaces,
      { place: "a head's scalars", holding: epicWithHeadScalars },
    ];

    function downgradeFromV500(target: 4 | 3 | 2, stored: object) {
      return downgradeRecordAcrossMajors(
        persistenceRecordRegistry.epic,
        5,
        target,
        persistenceRecordRegistry.epic[5].versions[0].contract.schema.parse(
          stored,
        ),
      );
    }

    it("reads a stored 4.0 epic without the names its rows and head scalars hold", () => {
      const named = (id: string, kind: "ticket" | "story") => ({
        ...olderHeaded(kind, 2, { assignee: "user-1" }),
        id,
        assignee: "user-1",
      });

      const loaded = loadRecord(
        persistenceRecordRegistry,
        "epic",
        epic(
          {
            "artifact-1": named("artifact-1", "ticket"),
            "artifact-2": named("artifact-2", "story"),
          },
          {},
        ),
        { major: 4, minor: 0 },
      );

      for (const [id, kind] of [
        ["artifact-1", "ticket"],
        ["artifact-2", "story"],
      ] as const) {
        const { assignee: _assignee, ...row } = named(id, kind);
        const { head } = olderHeaded(kind, 2, {});
        expect(loaded).toHaveProperty(["artifacts", id], {
          ...row,
          layout: "folder",
          head,
        });
      }
    });

    it.each(everyPlace)(
      "downgrades a 5.0 epic to 4.0, 3.0 and 2.0 when $place holds no cancelled status",
      ({ holding }) => {
        for (const target of [4, 3, 2] as const) {
          expect(downgradeFromV500(target, holding(2))).toMatchObject({
            ok: true,
          });
        }
      },
    );

    it.each([4, 3, 2] as const)(
      "gives a ticket and a story an empty assignee in %i.0",
      (target) => {
        const { assignee: _assignee, ...unassigned } = olderTicket(2);

        const result = downgradeFromV500(
          target,
          epic(
            {
              "artifact-1": unassigned,
              "artifact-2": {
                ...unassigned,
                id: "artifact-2",
                kind: "story",
              },
            },
            {},
          ),
        );

        expect(result).toMatchObject({
          ok: true,
          value: {
            artifacts: {
              "artifact-1": { assignee: "" },
              "artifact-2": { assignee: "" },
            },
          },
        });
      },
    );

    it.each(["ticket", "story"] as const)(
      "gives a %s an empty assignee in 4.0, in the row and in its head's scalars, also in the head of a row that is a spec by now",
      (kind) => {
        const { assignee: _none, ...unassigned } = olderHeaded(kind, 2, {});
        const { status: _status, assignee: _assignee, ...row } = olderTicket(2);

        const result = downgradeFromV500(
          4,
          epic(
            {
              "artifact-1": unassigned,
              // The row's kind can change before a version with it is saved.
              "artifact-2": {
                ...row,
                id: "artifact-2",
                kind: "spec",
                head: unassigned.head,
              },
            },
            {},
          ),
        );

        const withEmpty = olderHeaded(kind, 2, { assignee: "" }).head;
        const artifacts = {
          "artifact-1": { assignee: "", head: withEmpty },
          "artifact-2": { head: withEmpty },
        };
        expect(result).toMatchObject({ ok: true, value: { artifacts } });
        if (!result.ok) throw new Error(result.error.code);
        // The filled record is a valid 4.0 one, and coming back up it still
        // names the same revision: hash, byte length and sequence.
        expect(
          loadRecord(persistenceRecordRegistry, "epic", result.value, {
            major: 4,
            minor: 0,
          }),
        ).toMatchObject({
          artifacts: {
            "artifact-1": { head: unassigned.head },
            "artifact-2": { head: unassigned.head },
          },
        });
      },
    );

    it.each(entryPlaces)(
      "refuses to downgrade a 5.0 epic to 4.0, 3.0 or 2.0 when $place is cancelled",
      ({ holding }) => {
        for (const target of [4, 3, 2] as const) {
          expect(downgradeFromV500(target, holding(3))).toMatchObject({
            ok: false,
            error: { code: "DOWNGRADE_UNSUPPORTED" },
          });
        }
      },
    );

    it("refuses to downgrade a 5.0 epic to 4.0 when a head's scalars are cancelled", () => {
      expect(downgradeFromV500(4, epicWithHeadScalars(3))).toMatchObject({
        ok: false,
        error: { code: "DOWNGRADE_UNSUPPORTED" },
      });
    });

    // 3.0 and 2.0 carry no markdown head, so the head's status goes with it.
    it.each([3, 2] as const)(
      "downgrades a 5.0 epic whose only cancelled status is a head's to %i.0 without the head",
      (target) => {
        const downgraded = downgradeFromV500(target, epicWithHeadScalars(3));
        if (!downgraded.ok) throw new Error("expected the downgrade");
        expect(downgraded.value.artifacts["artifact-1"]).toEqual(
          olderTicket(2),
        );
      },
    );

    it.each([epicRecordV200, epicRecordV300, epicRecordV400])(
      "the frozen record of epic major $schemaVersion.major refuses a cancelled status",
      ({ schema, schemaVersion }) => {
        const places = schemaVersion.major === 4 ? everyPlace : entryPlaces;
        for (const { place, holding } of places) {
          expect({ place, ok: schema.safeParse(holding(2)).success }).toEqual({
            place,
            ok: true,
          });
          expect({ place, ok: schema.safeParse(holding(3)).success }).toEqual({
            place,
            ok: false,
          });
        }
      },
    );
  });
});
