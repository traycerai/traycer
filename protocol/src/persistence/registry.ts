import { z } from "zod";
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  defineRecordContract,
  defineRecordDowngradePath,
  defineRecordUpgradePath,
  defineVersionedRecordRegistry,
  getRecordSchema,
  type RecordValue,
  type VersionedRecordRegistry,
} from "@traycer/protocol/framework/index";
import {
  chatHeadRecordV1270,
  chatShardRecordV1270,
} from "@traycer/protocol/persistence/chat-sync-registry";
import { draftHeadRecordSchema } from "@traycer/protocol/persistence/_internal/draft-schemas";
import { draftHeadDocumentPayloadSchemaV11 } from "@traycer/protocol/persistence/draft/document";
import {
  DRAFT_HEAD_SCHEMA_VERSION,
  DRAFT_HEAD_SCHEMA_VERSION_V11,
} from "@traycer/protocol/persistence/draft/version";
import type {
  EpicArtifact,
  MarkdownArtifactHead,
} from "@traycer/protocol/persistence/epic/artifacts";
import {
  MARKDOWN_REVISION_HEAD_PATH,
  MARKDOWN_REVISION_HEAD_SCALARS_FIELD,
} from "@traycer/protocol/persistence/epic/markdown-revision";
import {
  epicSchema,
  epicSchemaPreCancelled,
  epicSchemaPreHtml,
  epicSchemaPreReasonix,
} from "@traycer/protocol/persistence/_internal/epic-schemas";

/**
 * Traycer 3.0 persistence record protocol.
 *
 * Each entry describes the on-disk shape of a logical record type:
 *
 * - `epic` - the local on-disk epic document at V200. Legacy pre-V200
 *   shapes live as hand-rolled TS interfaces + migrations inside the host
 *   (the external Traycer Host); protocol keeps
 *   the current record authority aligned to the live V200 / 2.0.0 line
 *   instead of rebasing it to 1.0.
 * - `room-metadata` - Tiptap Cloud Yjs room metadata stored at
 *   `doc.getMap("meta")`. Lives independently of the epic record because
 *   clients read it before interpreting the rest of the room.
 * - `chat-head` / `chat-shard` - a published chat: a small mutable head on the
 *   chat's cloud row plus the immutable, content-addressed shards it names.
 *   Not Yjs shapes - the owning host serializes them and readers on other
 *   release cadences (cloud renderers, clone targets) assemble them. They share
 *   ONE version line (`chat-sync/version.ts`), because a shard embeds the
 *   sub-schemas the head's core is built from.
 * - `draft-head` - a published draft / stash / interview in the personal
 *   `drafts` scope. Same tenant envelope (`parts`) as `chat-head`; the
 *   payload is the `draft/v1` dialect. Images are blobs, so v1 names no
 *   shards and the envelope is empty.
 *
 * Cloud-catalog / task-ref / workspace-association caches are owned by
 * the cloud data client (internal, not in this repo) and are NOT versioned
 * here. Phases were folded into epics in Traycer 3.0, so there is no
 * `phase-light` record here either.
 *
 * Compatibility rules and the frozen epic-schema review workflow live in
 * `COMPATIBILITY.md` beside this registry.
 */

export const epicRecordV200 = defineRecordContract({
  name: "epic",
  schemaVersion: { major: 2, minor: 0 } as const,
  schema: epicSchemaPreReasonix,
});

export const epicRecordV300 = defineRecordContract({
  name: "epic",
  schemaVersion: { major: 3, minor: 0 } as const,
  schema: epicSchemaPreHtml,
});

const epicUpgradeV200ToV300 = defineRecordUpgradePath<
  typeof epicRecordV200,
  typeof epicRecordV300
>({
  from: epicRecordV200.schemaVersion,
  to: epicRecordV300.schemaVersion,
  upgradeRecord: (record) => epicRecordV300.schema.parse(record),
});

const epicDowngradeV300ToV200 = defineRecordDowngradePath<
  typeof epicRecordV300,
  typeof epicRecordV200
>({
  from: epicRecordV300.schemaVersion,
  to: epicRecordV200.schemaVersion,
  downgradeRecord: (record) => {
    const parsed = epicRecordV200.schema.safeParse(record);
    if (parsed.success) return { ok: true as const, value: parsed.data };
    return {
      ok: false as const,
      error: {
        code: "DOWNGRADE_UNSUPPORTED" as const,
        // Names no harness, for the same reason as the `harness-id` bridge in
        // `common/registry.ts`: 2.0 froze before Reasonix and every id added
        // after it (Antigravity, and whatever follows) fails closed here too.
        message:
          "Epic contains harness state that the 2.0 record contract cannot represent",
      },
    };
  },
});

export const epicRecordV400 = defineRecordContract({
  name: "epic",
  schemaVersion: { major: 4, minor: 0 } as const,
  schema: epicSchemaPreCancelled,
});

const epicUpgradeV300ToV400 = defineRecordUpgradePath<
  typeof epicRecordV300,
  typeof epicRecordV400
>({
  from: epicRecordV300.schemaVersion,
  to: epicRecordV400.schemaVersion,
  upgradeRecord: (record) => epicRecordV400.schema.parse(record),
});

const epicDowngradeV400ToV300 = defineRecordDowngradePath<
  typeof epicRecordV400,
  typeof epicRecordV300
>({
  from: epicRecordV400.schemaVersion,
  to: epicRecordV300.schemaVersion,
  downgradeRecord: (record) => {
    const parsed = epicRecordV300.schema.safeParse(record);
    if (parsed.success) return { ok: true as const, value: parsed.data };
    return {
      ok: false as const,
      error: {
        code: "DOWNGRADE_UNSUPPORTED" as const,
        message:
          "Epic contains artifact kinds the 3.0 record contract cannot represent",
      },
    };
  },
});

// The framework uses direct bridges, so latest must also reach the 2.0 line.
const epicDowngradeV400ToV200 = defineRecordDowngradePath<
  typeof epicRecordV400,
  typeof epicRecordV200
>({
  from: epicRecordV400.schemaVersion,
  to: epicRecordV200.schemaVersion,
  downgradeRecord: (record) => {
    const parsed = epicRecordV200.schema.safeParse(record);
    if (parsed.success) return { ok: true as const, value: parsed.data };
    return {
      ok: false as const,
      error: {
        code: "DOWNGRADE_UNSUPPORTED" as const,
        message:
          "Epic contains artifact kinds or harness state the 2.0 record contract cannot represent",
      },
    };
  },
});

export const epicRecordV500 = defineRecordContract({
  name: "epic",
  schemaVersion: { major: 5, minor: 0 } as const,
  schema: epicSchema,
});

const epicUpgradeV400ToV500 = defineRecordUpgradePath<
  typeof epicRecordV400,
  typeof epicRecordV500
>({
  from: epicRecordV400.schemaVersion,
  to: epicRecordV500.schemaVersion,
  upgradeRecord: (record) => epicRecordV500.schema.parse(record),
});

/**
 * Epic 4.0 and older require an assignee on a ticket and on a story, and 4.0
 * also in the scalars of a markdown head that names one of the two.
 */
function artifactsForOlderLines(
  artifacts: Readonly<Record<string, EpicArtifact>>,
): Record<string, EpicArtifact> {
  return Object.fromEntries(
    Object.entries(artifacts).map(([id, artifact]) => [
      id,
      artifactForOlderLines(artifact),
    ]),
  );
}

function artifactForOlderLines(artifact: EpicArtifact): EpicArtifact {
  switch (artifact.kind) {
    case "ticket":
    case "story":
      return {
        ...artifact,
        ...(artifact.head && { head: headForOlderLines(artifact.head) }),
        assignee: artifact.assignee ?? "",
      };
    case "spec":
    case "review":
      return {
        ...artifact,
        ...(artifact.head && { head: headForOlderLines(artifact.head) }),
      };
    case "html":
    case "canvas":
    case "file":
      return artifact;
  }
}

function headForOlderLines(head: MarkdownArtifactHead): MarkdownArtifactHead {
  const file = head.files[MARKDOWN_REVISION_HEAD_PATH];
  const scalars = file[MARKDOWN_REVISION_HEAD_SCALARS_FIELD];
  if (!("status" in scalars) || scalars.assignee !== undefined) return head;
  return {
    ...head,
    files: {
      [MARKDOWN_REVISION_HEAD_PATH]: {
        ...file,
        [MARKDOWN_REVISION_HEAD_SCALARS_FIELD]: { ...scalars, assignee: "" },
      },
    },
  };
}

const epicDowngradeV500ToV400 = defineRecordDowngradePath<
  typeof epicRecordV500,
  typeof epicRecordV400
>({
  from: epicRecordV500.schemaVersion,
  to: epicRecordV400.schemaVersion,
  downgradeRecord: (record) => {
    const parsed = epicRecordV400.schema.safeParse({
      ...record,
      artifacts: artifactsForOlderLines(record.artifacts),
    });
    if (parsed.success) return { ok: true as const, value: parsed.data };
    return {
      ok: false as const,
      error: {
        code: "DOWNGRADE_UNSUPPORTED" as const,
        message:
          "Epic contains a ticket status or revision metadata the 4.0 record contract cannot represent",
      },
    };
  },
});

const epicDowngradeV500ToV300 = defineRecordDowngradePath<
  typeof epicRecordV500,
  typeof epicRecordV300
>({
  from: epicRecordV500.schemaVersion,
  to: epicRecordV300.schemaVersion,
  downgradeRecord: (record) => {
    const parsed = epicRecordV300.schema.safeParse({
      ...record,
      artifacts: artifactsForOlderLines(record.artifacts),
    });
    if (parsed.success) return { ok: true as const, value: parsed.data };
    return {
      ok: false as const,
      error: {
        code: "DOWNGRADE_UNSUPPORTED" as const,
        message:
          "Epic contains artifact kinds or a ticket status the 3.0 record contract cannot represent",
      },
    };
  },
});

const epicDowngradeV500ToV200 = defineRecordDowngradePath<
  typeof epicRecordV500,
  typeof epicRecordV200
>({
  from: epicRecordV500.schemaVersion,
  to: epicRecordV200.schemaVersion,
  downgradeRecord: (record) => {
    const parsed = epicRecordV200.schema.safeParse({
      ...record,
      artifacts: artifactsForOlderLines(record.artifacts),
    });
    if (parsed.success) return { ok: true as const, value: parsed.data };
    return {
      ok: false as const,
      error: {
        code: "DOWNGRADE_UNSUPPORTED" as const,
        message:
          "Epic contains artifact kinds, a ticket status or harness state the 2.0 record contract cannot represent",
      },
    };
  },
});

const permissionRoleSchema = getRecordSchema(
  commonRecordRegistry,
  "permission-role",
  "latest",
);

export const roomMetadataRecordV100 = defineRecordContract({
  name: "room-metadata",
  schemaVersion: { major: 1, minor: 0 } as const,
  schema: lazySchema(() =>
    z.object({
      schemaVersion: z.string(),
      sealed: z.boolean(),
      deleted: z.boolean(),
      deletedByTraycerUserId: z.string().nullable(),
      deletedByDisplayName: z.string().nullable(),
      collaboratorRoles: z.record(z.string(), permissionRoleSchema),
      teamRoles: z.record(z.string(), permissionRoleSchema),
      createdBy: z.string(),
      // Earlier records predate the list of artifact rooms.
      artifactRoomIds: z.array(z.string()).default([]),
    }),
  ),
});

// The chat-sync contracts are owned by `chat-sync-registry.ts`, which registers
// them on their own for consumers that encode nothing else; re-exported here so
// this registry keeps offering every contract it registers.
export { chatHeadRecordV1270, chatShardRecordV1270 };

export const draftHeadRecordV100 = defineRecordContract({
  name: "draft-head",
  schemaVersion: DRAFT_HEAD_SCHEMA_VERSION,
  schema: draftHeadRecordSchema,
});

// Composer 1.1 has its own exact key so the released draft-head lookup still
// resolves the 1.0 composer, stash and interview contract.
export const draftComposerHeadRecordV110 = defineRecordContract({
  name: "draft-composer-head",
  schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
  schema: draftHeadDocumentPayloadSchemaV11,
});

// The chat-sync records, cut out of the registry literal for `.d.ts` emission
// only: with them the one literal crosses TS7056's declaration-serialization
// ceiling, so `persistenceRecordRegistry` names the two nodes by `typeof`.
// Where the cut falls carries no meaning.
const CHAT_SYNC_RECORD_DEFINITION = {
  "chat-head": {
    1: {
      latestMinor: 27,
      versions: {
        27: { contract: chatHeadRecordV1270, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "chat-shard": {
    1: {
      latestMinor: 27,
      versions: {
        27: {
          contract: chatShardRecordV1270,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
} as const;

const OTHER_RECORD_DEFINITION = {
  epic: {
    2: {
      latestMinor: 0,
      versions: {
        0: { contract: epicRecordV200, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
    3: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicRecordV300,
          upgradeFromPreviousVersion: epicUpgradeV200ToV300,
        },
      },
      downgradePathsFromLatest: { 2: epicDowngradeV300ToV200 },
    },
    4: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicRecordV400,
          upgradeFromPreviousVersion: epicUpgradeV300ToV400,
        },
      },
      downgradePathsFromLatest: {
        3: epicDowngradeV400ToV300,
        2: epicDowngradeV400ToV200,
      },
    },
    5: {
      latestMinor: 0,
      versions: {
        0: {
          contract: epicRecordV500,
          upgradeFromPreviousVersion: epicUpgradeV400ToV500,
        },
      },
      downgradePathsFromLatest: {
        4: epicDowngradeV500ToV400,
        3: epicDowngradeV500ToV300,
        2: epicDowngradeV500ToV200,
      },
    },
  },
  "room-metadata": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: roomMetadataRecordV100,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
  "draft-head": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: draftHeadRecordV100, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "draft-composer-head": {
    1: {
      latestMinor: 1,
      versions: {
        1: {
          contract: draftComposerHeadRecordV110,
          upgradeFromPreviousVersion: null,
        },
      },
      downgradePathsFromLatest: {},
    },
  },
} as const;

export const persistenceRecordRegistry: VersionedRecordRegistry<
  typeof OTHER_RECORD_DEFINITION & typeof CHAT_SYNC_RECORD_DEFINITION
> = defineVersionedRecordRegistry({
  ...OTHER_RECORD_DEFINITION,
  ...CHAT_SYNC_RECORD_DEFINITION,
});

export type PersistenceRecordRegistry = typeof persistenceRecordRegistry;

// Types via `RecordValue<>` so runtime + type stay in lock-step.

export type Epic = RecordValue<PersistenceRecordRegistry, "epic">;
export type RoomMetadata = RecordValue<
  PersistenceRecordRegistry,
  "room-metadata"
>;
export type ChatHead = RecordValue<PersistenceRecordRegistry, "chat-head">;
export type ChatShard = RecordValue<PersistenceRecordRegistry, "chat-shard">;
export type DraftHead = RecordValue<PersistenceRecordRegistry, "draft-head">;
