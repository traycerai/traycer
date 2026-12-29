import { onTestFinished } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  DraftDocument,
  DraftsListResponseV22,
  DraftWrite,
} from "@traycer/protocol/host/drafts/schemas";
import {
  DRAFT_LIST_OPTIONS,
  RELEASED_DRAFT_UPSERT_OPTIONS,
} from "@/lib/drafts/draft-capability";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { drivenDraftStreamClient } from "./draft-mirror-test-stream";

/** What a computer has of one account's drafts, and what it was sent. */
export interface ComputerDrafts {
  readonly hostId: string;
  readonly userId: string;
  readonly rows: Map<string, DraftDocument>;
  readonly upserts: DraftWrite[];
  readonly deletes: string[];
  /** Set on a computer that takes a save only over the revision it names. */
  readonly storeId: string | null;
  /** What the answer to a save waits for once the draft is stored. */
  answers: Promise<void>;
  onStored?: () => void;
  /** Hold the captured snapshot while the window continues to save. */
  beforeListReply?: () => Promise<void>;
  /** Include peer deletions at the sequence number delivered by the stream. */
  listedDeletes?: Pick<DraftsListResponseV22, "tombstones" | "snapshotSeq">;
  /** How long a window waits with a save. */
  readonly timing: { readonly debounceMs: number; readonly maxWaitMs: number };
}

export function computerDrafts(hostId: string, userId: string): ComputerDrafts {
  return {
    hostId,
    userId,
    rows: new Map(),
    upserts: [],
    deletes: [],
    storeId: null,
    answers: Promise.resolve(),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  };
}

/** A computer that checks each save. A window learns so from its manifest, and
 * saves only when it is told to. */
export function checkedComputerDrafts(
  hostId: string,
  userId: string,
): ComputerDrafts {
  return {
    ...computerDrafts(hostId, userId),
    storeId: crypto.randomUUID(),
    timing: { debounceMs: 60_000, maxWaitMs: 120_000 },
  };
}

export const CHECKED_DRAFT_MANIFEST = {
  "drafts.list": { major: 2, minor: 2 },
  "drafts.upsert": { major: 2, minor: 1 },
  "drafts.deleteChecked": { major: 1, minor: 0 },
} as const;

function emptyText(document: DraftDocument): number {
  return document.kind === "new-chat" &&
    isEmptyLandingDraftContent(document.portable.content)
    ? 1
    : 0;
}

function stored(
  computer: ComputerDrafts,
  write: DraftWrite,
  revision: number,
): DraftDocument {
  return {
    ...write,
    revision,
    ownerHostId: computer.hostId,
    supersedes: null,
    origin: "own",
    adoption: { state: "adopted", hostId: computer.hostId },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
  };
}

export const EMPTY_DOCUMENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

/** Puts a New bot draft of the task on the computer, as another writer would. */
export function putNewChatDraft(
  computer: ComputerDrafts,
  input: {
    readonly draftId: string;
    readonly epicId: string;
    readonly content: JsonContent;
    readonly revision: number;
  },
): void {
  const { draftId, epicId, content, revision } = input;
  computer.rows.set(
    draftId,
    stored(
      computer,
      {
        draftId,
        kind: "new-chat",
        target: { epicId, chatId: null, blockId: null },
        revision,
        supersedes: null,
        lastTouchedAt: 1,
        workspace: null,
        portable: {
          content,
          selection: null,
          runSettings: null,
          composerMode: "chat",
          blobHashes: [],
          closed: false,
        },
      },
      revision,
    ),
  );
}

/**
 * Opens a mirror session on `computer`. Its listing has the drafts with no
 * text last, and `listed` resolves once that listing is applied.
 */
export function mirrorComputer(
  mirror: typeof import("@/lib/drafts/draft-mirror-coordinator"),
  computer: ComputerDrafts,
) {
  const { hostId, userId, rows } = computer;
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {},
  });
  messenger.setHandlerAtVersion(
    "drafts.list",
    DRAFT_LIST_OPTIONS.callerVersion,
    () => {
      const snapshot = {
        drafts: [...rows.values()].sort((a, b) => emptyText(a) - emptyText(b)),
        tombstones: [],
        snapshotSeq:
          computer.storeId === null ? 0 : computer.upserts.length + 1,
        ...computer.listedDeletes,
        ...(computer.storeId !== null && { storeId: computer.storeId }),
      };
      if (computer.beforeListReply)
        return computer.beforeListReply().then(() => snapshot);
      return snapshot;
    },
  );
  messenger.setHandlerAtVersion(
    "drafts.upsert",
    RELEASED_DRAFT_UPSERT_OPTIONS.callerVersion,
    ({ draft: write }) => {
      computer.upserts.push(write);
      const revision = (rows.get(write.draftId)?.revision ?? 0) + 1;
      const draft = stored(computer, write, revision);
      rows.set(draft.draftId, draft);
      computer.onStored?.();
      return { draft };
    },
  );
  messenger.setHandlerAtVersion(
    "drafts.upsert",
    CHECKED_DRAFT_MANIFEST["drafts.upsert"],
    async ({ draft: write, expectedRevision }) => {
      const current = rows.get(write.draftId);
      const revision = current?.revision ?? 0;
      if (current !== undefined && revision !== expectedRevision)
        return { outcome: "conflict" as const, draft: current };
      computer.upserts.push(write);
      const draft = stored(computer, write, revision + 1);
      rows.set(draft.draftId, draft);
      computer.onStored?.();
      await computer.answers;
      return { draft };
    },
  );
  messenger.setHandlerAtVersion(
    "drafts.delete",
    { major: 1, minor: 0 },
    ({ draftId }) => {
      computer.deletes.push(draftId);
      return { deleted: rows.delete(draftId) };
    },
  );
  messenger.setHandlerAtVersion(
    "drafts.deleteChecked",
    { major: 1, minor: 1 },
    ({ draftId, expectedRevision, operationId, storeId }) => {
      if (storeId !== computer.storeId)
        return { operationId, status: "unavailable" as const };
      if (rows.get(draftId)?.revision !== expectedRevision)
        return { operationId, status: "conflict" as const };
      computer.deletes.push(draftId);
      rows.delete(draftId);
      return { operationId, status: "deleted" as const };
    },
  );
  const entry = { ...mockLocalHostEntry, hostId };
  const host = new HostClient({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (id) => (id === hostId ? entry : null),
    messenger,
  });
  host.setRequestContext(
    createRequestContextFixture({
      identity: { userId, username: userId, providerHandle: null },
      origin: "renderer",
    }),
  );
  const listed = Promise.withResolvers<void>();
  const stream = drivenDraftStreamClient(() => listed.resolve());
  const session = mirror.acquireDraftMirrorSession({
    hostId,
    streamClient: stream.client,
    client: host.createRequester(entry),
    timing: computer.timing,
  });
  const close = (): void => {
    mirror.releaseDraftMirrorSession(hostId);
    host.dispose();
  };
  let open = true;
  const release = (): void => {
    if (!open) return;
    open = false;
    close();
  };
  onTestFinished(release);
  return {
    session,
    listed: listed.promise,
    calls: messenger.calls,
    release,
    emitFrame: stream.emitFrame,
  };
}
