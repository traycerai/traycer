import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { describe, expect, it } from "vitest";
import {
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import type { CloudChatReadPort } from "@traycer-clients/shared/cloud-chat/cloud-chat-reader";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";
import {
  serializeDraftHeadDocument,
  serializeDraftHeadDocumentV11,
} from "@traycer/protocol/persistence/draft/document";
import type {
  DraftComposerHeadV11,
  DraftHeadRecord,
} from "@traycer/protocol/persistence/draft/schemas";
import {
  DRAFT_HEAD_SCHEMA_VERSION,
  DRAFT_HEAD_SCHEMA_VERSION_V11,
} from "@traycer/protocol/persistence/draft/version";
import {
  readCloudDraft,
  readCloudWholeDraft,
  wholeDraftHeadDigest,
} from "@/lib/drafts/cloud-draft-reader";

const IDENTITY: CloudChatIdentity = {
  taskId: "scp_TESTDRAFTSSCOPEID000001",
  chatId: "draft-1",
  ownerUserId: "user-1",
};

const HEAD: DraftHeadRecord = {
  dialect: "draft/v1",
  schemaVersion: DRAFT_HEAD_SCHEMA_VERSION,
  kind: "stash-entry",
  lastTouchedAt: 1,
  target: { epicId: null, chatId: null, blockId: null },
  hostLocal: { hostId: "host-a", workspace: null },
  portable: {
    content: { type: "doc", content: [{ type: "paragraph" }] },
    blobHashes: [],
    createdAt: 1,
    annotations: [],
  },
};

function portWithHead(head: string, sha256: string): CloudChatReadPort {
  return {
    resolveHead: () =>
      Promise.resolve({
        chat: {
          identity: IDENTITY,
          ownerHostId: "host-a",
          createdAt: 1,
          visibility: "private",
          title: null,
          isTitleEditedByUser: false,
          parentChatId: null,
          isArchived: false,
          runSettingsSummary: null,
          metadataUpdatedAt: 1,
          headSha256: sha256,
          publishedAt: 1,
          throughRecordSeq: 1,
          isOwnedByViewer: true,
        },
        outcome: { status: "ok", head, headSha256: sha256 },
      }),
    readPart: () => {
      throw new Error("draft/v1 must not fetch parts");
    },
  };
}

describe("readCloudDraft", () => {
  it("verifies the head digest and decodes a stash-entry", async () => {
    const head = serializeDraftHeadDocument(HEAD);
    const sha256 = await webCryptoSha256Hex(utf8Bytes(head));
    const outcome = await readCloudDraft({
      identity: IDENTITY,
      port: portWithHead(head, sha256),
      sha256Hex: webCryptoSha256Hex,
    });
    expect(outcome.kind).toBe("ok");
    if (outcome.kind !== "ok") return;
    expect(outcome.record.kind).toBe("stash-entry");
  });

  it("refuses a digest mismatch before parse", async () => {
    const head = serializeDraftHeadDocument(HEAD);
    const outcome = await readCloudDraft({
      identity: IDENTITY,
      port: portWithHead(head, "ab".repeat(32)),
      sha256Hex: webCryptoSha256Hex,
    });
    expect(outcome).toMatchObject({
      kind: "corrupt",
      reason: "head-digest-mismatch",
    });
  });
});

it("opens the pool's exact 1.1 head without asking the released decoder to reinterpret it", async () => {
  const head: DraftComposerHeadV11 = {
    dialect: "draft/v1",
    schemaVersion: DRAFT_HEAD_SCHEMA_VERSION_V11,
    kind: "draft",
    surfaceKind: "landing",
    lastTouchedAt: 9,
    target: { epicId: null, chatId: null, blockId: null },
    hostLocal: { hostId: POOL_HOST_ID, workspace: null },
    portable: {
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "returned message" }],
          },
        ],
      },
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      annotations: [],
      closed: true,
    },
  };
  const stored = serializeDraftHeadDocumentV11({
    ...head,
    operationId: "c0bd48b6-a981-4a4f-9215-9610d8404a61",
    requestSha256: "ab".repeat(32),
  });
  const digest = await webCryptoSha256Hex(utf8Bytes(stored));
  const options = {
    identity: IDENTITY,
    port: portWithHead(stored, digest),
    sha256Hex: webCryptoSha256Hex,
  };
  expect(await readCloudDraft(options)).toMatchObject({
    kind: "needs-newer-app",
  });
  const portableDigest = await wholeDraftHeadDigest(head, webCryptoSha256Hex);
  expect(portableDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(await readCloudWholeDraft(options)).toEqual({
    head,
    sha256: portableDigest,
  });
  expect(
    await readCloudWholeDraft({
      ...options,
      port: portWithHead(stored, "1".repeat(64)),
    }),
  ).toBeNull();
});
