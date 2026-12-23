import type { VersionedHostRequester } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRpcError,
  isTransientHostRpcFailure,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument, HostRpcRegistry } from "@traycer/protocol/host";
import {
  DRAFT_LIST_OPTIONS,
  RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
  RELEASED_DRAFT_UPSERT_OPTIONS,
} from "./draft-capability";
import type { DraftInventoryRow } from "./draft-inventory";
import { blobHashesFromContent } from "./draft-write-codec";

type PoolClient = Pick<
  VersionedHostRequester<HostRpcRegistry>,
  "requestAsVersion"
>;

export type PoolDraft = Extract<
  DraftDocument,
  { kind: "landing" | "chat-composer" | "new-chat" }
>;

export type PoolDraftRow = DraftInventoryRow & {
  readonly poolDraft: PoolDraft;
};

export function isPoolDraftRow(row: DraftInventoryRow): row is PoolDraftRow {
  return row.poolDraft !== undefined;
}

async function readPoolDraft(
  client: PoolClient,
  draftId: string,
): Promise<PoolDraft | null> {
  const { drafts } = await client.requestAsVersion(
    "drafts.list",
    {},
    DRAFT_LIST_OPTIONS,
  );
  const draft = drafts.find((entry) => entry.draftId === draftId);
  return draft?.kind === "landing" ||
    draft?.kind === "chat-composer" ||
    draft?.kind === "new-chat"
    ? draft
    : null;
}

export type PoolDraftSaveResult = "saved" | "update-required" | "gone";

export async function savePoolDraft(
  client: PoolClient,
  draft: PoolDraft,
  content: JsonContent,
): Promise<DraftDocument | "update-required" | "gone"> {
  const { draftId, kind, target, revision, workspace, portable } = draft;
  try {
    const result = await client.requestAsVersion(
      "drafts.upsert",
      {
        draft: {
          draftId,
          kind,
          target,
          revision,
          workspace,
          supersedes: null,
          lastTouchedAt: Date.now(),
          portable: {
            ...portable,
            content,
            selection: null,
            blobHashes: [...blobHashesFromContent(content)],
          },
        },
      },
      RELEASED_DRAFT_UPSERT_OPTIONS,
    );
    return result.draft;
  } catch (error) {
    if (error instanceof HostRpcError && !isTransientHostRpcFailure(error)) {
      if (error.code === "update-required") return "update-required";
      // The transport drops HTTP status. A generic RPC error alone does
      // not establish that the row was deleted.
      if (
        error.code === "RPC_ERROR" &&
        (await readPoolDraft(client, draftId)) === null
      )
        return "gone";
    }
    throw error;
  }
}

export async function deletePoolDraft(
  client: PoolClient,
  draftId: string,
): Promise<boolean> {
  const { deleted } = await client.requestAsVersion(
    "drafts.delete",
    { draftId },
    RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
  );
  return deleted;
}
