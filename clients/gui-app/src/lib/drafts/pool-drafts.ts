import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { VersionedHostRequester } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRequestAbortedError,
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
import {
  cloudTextIsLocked,
  coveredDraftState,
  type CoveredDraftState,
} from "./covered-drafts";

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

/** Asked once more as the request leaves: it can have waited behind others. */
const sentOnlyWhile = (allowed: () => boolean) => ({
  dispatchSignal: guardHostDispatch(new AbortController().signal, allowed),
});

/** `covered`: not sent, as its computer can have later text under this id. */
export type PoolDraftSaveResult =
  | "saved"
  | "update-required"
  | "gone"
  | "covered";

export async function savePoolDraft(
  client: PoolClient,
  draft: PoolDraft,
  content: JsonContent,
  /** The draft's state when its editor opened. */
  openedOn: CoveredDraftState | null,
): Promise<DraftDocument | Exclude<PoolDraftSaveResult, "saved">> {
  const { draftId, kind, target, revision, workspace, portable } = draft;
  // This text can be older than its computer's, and would replace it.
  const mayReplace = () =>
    !cloudTextIsLocked(draftId, draft.ownerHostId) &&
    coveredDraftState(draftId, draft.ownerHostId) === openedOn;
  if (!mayReplace()) return "covered";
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
      { ...RELEASED_DRAFT_UPSERT_OPTIONS, ...sentOnlyWhile(mayReplace) },
    );
    return result.draft;
  } catch (error) {
    // Refused as it left: nothing was sent, and no later try would be.
    if (
      error instanceof HostRequestAbortedError &&
      !error.mayHaveDispatched &&
      !mayReplace()
    )
      return "covered";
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
  ownerHostId: string | null,
): Promise<boolean> {
  const mayDelete = () => !cloudTextIsLocked(draftId, ownerHostId);
  if (!mayDelete()) return false;
  const { deleted } = await client.requestAsVersion(
    "drafts.delete",
    { draftId },
    {
      ...RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
      ...sentOnlyWhile(mayDelete),
    },
  );
  return deleted;
}
