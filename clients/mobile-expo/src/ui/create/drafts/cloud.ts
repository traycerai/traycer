import { queryOptions, useQuery } from "@tanstack/react-query";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftsListResponse } from "@traycer/protocol/host";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useEffect } from "react";
import { onWritePress, writePressEnded } from "@/hooks/use-write-press";
import { createHostCloudChatReadPort } from "@/lib/chats/cloud-chat-read-port";
import { readCloudDraft } from "@/lib/drafts/cloud-draft-reader";
import { DRAFT_LIST_OPTIONS } from "@/lib/drafts/draft-capability";
import { capturePoolDraftMirrorDeletion } from "@/lib/drafts/draft-inventory-actions";
import { setPoolDraftsCloudScopeId } from "@/lib/drafts/draft-mirror-coordinator";
import {
  deletePoolDraft,
  type PoolDraftRow,
  type PoolDraftSaveResult,
  savePoolDraft,
} from "@/lib/drafts/pool-drafts";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  applyLandingHostDelete,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import type { ComputerClient } from "../../../client";
import { call, type Remote } from "../../../live/directory/rpc";
import { draftRequester } from "../../drafts";
import { takePress } from "./press";

const fresh = {
  staleTime: Infinity,
  gcTime: 0,
  retry: false,
  refetchOnMount: "always",
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

function cloudOf(computer: ComputerClient): Remote {
  const cloud = computer.pool();
  if (cloud === null) throw new Error("Traycer cloud is not connected.");
  return cloud;
}

const userOf = (computer: ComputerClient) => computer.remote?.userId ?? null;

function listQuery(computer: ComputerClient) {
  return queryOptions<DraftsListResponse>({
    ...fresh,
    queryKey: [
      ...hostQueryKeys.methodScope(POOL_HOST_ID, "drafts.list"),
      userOf(computer),
    ],
    queryFn: ({ signal }) =>
      draftRequester(cloudOf(computer)).requestAsVersion(
        "drafts.list",
        {},
        { ...DRAFT_LIST_OPTIONS, signal },
      ),
  });
}

/**
 * The drafts every computer of this account published, read again each time a
 * list opens. A computer that is offline can only be heard here.
 */
export function useCloudDrafts(
  computer: ComputerClient,
  wanted: boolean,
): DraftsListResponse | undefined {
  const userId = userOf(computer);
  const { data } = useQuery(
    { ...listQuery(computer), enabled: wanted && userId !== null },
    queryClient,
  );
  const scopeId = data?.scopeId ?? null;
  const listed = data !== undefined;
  useEffect(() => {
    if (listed && userId !== null) setPoolDraftsCloudScopeId(userId, scopeId);
  }, [listed, userId, scopeId]);
  return data;
}

export function refreshCloudDrafts(computer: ComputerClient): void {
  void queryClient.invalidateQueries({
    queryKey: listQuery(computer).queryKey,
    exact: true,
  });
}

/**
 * Whether the draft's own computer takes an edit made here when it is back.
 * The list does not say, so it is read for the one draft that is open.
 */
export function useCloudDraftEditable(
  computer: ComputerClient,
  row: PoolDraftRow,
): boolean {
  const ownerUserId = userOf(computer);
  const taskId = row.poolScopeId ?? null;
  const { data } = useQuery(
    {
      ...fresh,
      queryKey: [
        ...hostQueryKeys.methodScope(POOL_HOST_ID, "epic.resolveCloudChatHead"),
        { taskId, ownerUserId, chatId: row.id },
        "draft",
      ],
      enabled: taskId !== null && ownerUserId !== null,
      queryFn: ({ signal }) => {
        if (taskId === null || ownerUserId === null)
          throw new Error("This draft has no address in Traycer cloud.");
        const cloud = cloudOf(computer);
        return readCloudDraft({
          identity: { taskId, ownerUserId, chatId: row.id },
          sha256Hex: webCryptoSha256Hex,
          port: createHostCloudChatReadPort(
            {
              request: (method, params) => call(cloud, method, params, signal),
            },
            () => !signal.aborted,
            signal,
          ),
        });
      },
    },
    queryClient,
  );
  return (
    data?.kind === "ok" &&
    data.record.kind === "draft" &&
    data.record.surfaceKind === row.poolDraft.kind &&
    data.record.hostLocal.hostId === row.ownerHostId &&
    data.record.hostLocal.handsBackPoolEdits === true
  );
}

/** Saves an edit over the published draft. The last save wins. */
export async function saveCloudDraft(
  computer: ComputerClient,
  row: PoolDraftRow,
  content: JsonContent,
): Promise<PoolDraftSaveResult> {
  const press = takePress();
  const saved = await onWritePress(press, "drafts.upsert", null, () =>
    savePoolDraft(draftRequester(cloudOf(computer)), row.poolDraft, content),
  );
  if (typeof saved === "string") return saved;
  if (!writePressEnded(press))
    queryClient.setQueryData(
      listQuery(computer).queryKey,
      (list) =>
        list && {
          ...list,
          drafts: list.drafts.map((draft) =>
            draft.draftId === saved.draftId ? saved : draft,
          ),
        },
    );
  return "saved";
}

/** False when the draft was already gone, or the sign-in ended meanwhile. */
export async function deleteCloudDraft(
  computer: ComputerClient,
  row: PoolDraftRow,
): Promise<boolean> {
  const press = takePress();
  const clearCopy =
    row.kind === "landing"
      ? () => clearLandingCopy(row)
      : capturePoolDraftMirrorDeletion(row);
  const deleted = await onWritePress(press, "drafts.delete", null, () =>
    deletePoolDraft(draftRequester(cloudOf(computer)), row.id),
  );
  if (writePressEnded(press)) return false;
  if (deleted) clearCopy?.();
  refreshCloudDrafts(computer);
  return deleted;
}

/** The phone's copy goes too, unless it holds an edit nobody has saved. */
function clearLandingCopy(row: PoolDraftRow): void {
  const copy = useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === row.id);
  if (
    copy !== undefined &&
    copy.ownerHostId === row.ownerHostId &&
    copy.generation <= copy.syncedGeneration
  )
    applyLandingHostDelete(row.id);
}
