import { describe, expect, it } from "vitest";
import {
  downgradeRequestAcrossMajors,
  downgradeResponseAcrossMajors,
} from "@traycer/protocol/framework/index";
import { prepareRequestPayload } from "@traycer/protocol/host-transport/remote/rpc-codec";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  draftsListResponseSchema,
  draftsUpsertRequestSchema,
} from "@traycer/protocol/host/drafts/index";

import type { DraftOpening } from "@traycer/protocol/persistence/draft/opening";

const PORTABLE = {
  content: { type: "doc", content: [{ type: "paragraph" }] },
  selection: { from: 1, to: 1 },
  runSettings: {
    harnessId: "claude",
    model: "claude-sonnet-4",
    permissionMode: "supervised",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  },
  composerMode: "chat" as const,
  blobHashes: [] as string[],
  closed: false,
};

const OPENING = {
  messageId: "message-1",
  clientActionId: "action-1",
  thread: null,
  fork: null,
};

function composerWrite(opening: DraftOpening | null) {
  return {
    draftId: "chat-draft:chat-1",
    kind: "chat-composer" as const,
    target: { epicId: "epic-1", chatId: "chat-1", blockId: null },
    revision: 0,
    lastTouchedAt: 1_753_000_000_000,
    workspace: null,
    supersedes: null,
    portable: PORTABLE,
    opening,
  };
}

function composerDocument(draftId: string, opening: DraftOpening | null) {
  return {
    ...composerWrite(opening),
    draftId,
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
}

function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
}

it("preserves an anchor title through upsert and listing without adding it to older openings", () => {
  const titled = {
    ...OPENING,
    thread: { botChatId: "bot", anchorMessageId: "anchor", anchorAt: 1 },
    anchorTitle: "The build stopped at setup",
  };
  const request = draftsUpsertRequestSchema.parse({
    draft: composerWrite(titled),
  });
  expect(request.draft).toMatchObject({ opening: titled });

  const untitled = composerDocument("old-opening", OPENING);
  const response = draftsListResponseSchema.parse({
    scopeId: "scp_1",
    drafts: [composerDocument("titled", titled), untitled],
    tombstones: [],
    snapshotSeq: 9,
  });
  expect(response.drafts).toEqual([
    composerDocument("titled", titled),
    untitled,
  ]);
});

describe("drafts.list@2.2 downgraded to 1.0", () => {
  it("omits a row that carries an opening and keeps tombstones and snapshotSeq", () => {
    const response = draftsListResponseSchema.parse({
      scopeId: "scp_1",
      drafts: [
        composerDocument("draft-ordinary", null),
        composerDocument("draft-opening", OPENING),
      ],
      tombstones: [
        { draftId: "draft-gone", revision: 4, deletedAt: 1_753_000_000_000 },
      ],
      snapshotSeq: 9,
    });

    const downgraded = downgradeResponseAcrossMajors(
      hostRpcRegistry["drafts.list"],
      2,
      1,
      response,
    );

    expect(downgraded.ok).toBe(true);
    if (!downgraded.ok) return;
    expect(downgraded.value.drafts.map((draft) => draft.draftId)).toEqual([
      "draft-ordinary",
    ]);
    expect(downgraded.value.tombstones).toEqual(response.tombstones);
    expect(downgraded.value.snapshotSeq).toBe(9);
  });
});

describe("drafts.upsert@2.1 toward an older line", () => {
  it("refuses a write that carries an opening instead of stripping it", () => {
    const request = draftsUpsertRequestSchema.parse({
      draft: composerWrite(OPENING),
    });

    const downgraded = downgradeRequestAcrossMajors(
      hostRpcRegistry["drafts.upsert"],
      2,
      1,
      request,
    );

    expect(downgraded.ok).toBe(false);
    if (downgraded.ok) return;
    expect(downgraded.error.code).toBe("DOWNGRADE_UNSUPPORTED");
  });

  it("carries a write with a null opening down to 1.0", () => {
    const request = draftsUpsertRequestSchema.parse({
      draft: composerWrite(null),
    });

    expect(
      downgradeRequestAcrossMajors(
        hostRpcRegistry["drafts.upsert"],
        2,
        1,
        request,
      ).ok,
    ).toBe(true);
  });

  it("refuses before the same-major strip when the host is at 2.0", () => {
    const error = caught(() =>
      prepareRequestPayload(
        hostRpcRegistry["drafts.upsert"],
        { major: 2, minor: 1 },
        { major: 2, minor: 0 },
        { draft: composerWrite(OPENING) },
        "req-opening",
        "drafts.upsert",
      ),
    );

    expect(error).toBeInstanceOf(HostRpcError);
    if (error instanceof HostRpcError) {
      expect(error.code).toBe("DOWNGRADE_UNSUPPORTED");
    }
  });

  it("still sends an ordinary write to a 2.0 host", () => {
    const prepared = prepareRequestPayload(
      hostRpcRegistry["drafts.upsert"],
      { major: 2, minor: 1 },
      { major: 2, minor: 0 },
      { draft: composerWrite(null) },
      "req-ordinary",
      "drafts.upsert",
    );

    expect(prepared.onWireVersion).toEqual({ major: 2, minor: 0 });
  });
});
