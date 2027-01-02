import { chatRow } from "@/components/task-bots/chat-rows";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  CHAT_RECORD_SELECT_LIST_MINOR,
  rowsAnswerForIds,
} from "@traycer/protocol/host/epic/chat-records";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { readHostCannotTakeWrite } from "@/hooks/host/use-host-cannot-take-write";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { isEditableRole } from "@/lib/epic-permissions";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  actingPermissionRole,
  taskRefusesAccess,
} from "@/stores/epics/open-epic/task-access";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

let sequence = 0;

/**
 * A stream row can precede the first list. Ask its computer about this copy
 * for this press only. An intervening title push must win the list fence,
 * so never merge the answer into the store or depend on its title.
 */
export async function readChatRenameHome(
  handle: OpenEpicStoreHandle,
  client: HostClient<HostRpcRegistry> | null,
  epicId: string,
  { hostId, id }: { readonly hostId: string; readonly id: string },
): Promise<(() => boolean) | null> {
  const { store, userId: viewer } = handle;
  const initial = store.getState();
  const chat = chatRow(initial.chatRecords.byId, id);
  const owner = chat?.userId;
  if (!client || !viewer || !hostId || !owner || chat.docResident !== null)
    return null;
  const key = chatRecordKey(owner, hostId, id);
  if (!Object.hasOwn(initial.chatRecordRefs.byKey, key)) return null;
  const epoch = initial.chatRecordRefs.byKey[key].ownerEpoch;
  if (typeof epoch !== "number") return null;
  const generation = currentViewerGeneration();
  const sameCopy = (row: ChatProjection | null) =>
    row?.userId === owner &&
    row.hostId === hostId &&
    row.ownedByViewer &&
    !row.pendingMove &&
    row.docResident !== true;
  const sameViewer = () =>
    generation === currentViewerGeneration() &&
    useAuthStore.getState().contextMetadata?.userId === viewer &&
    sendsAsQueueOwner(client, viewer) &&
    client.getActiveHostId() === hostId;
  const current = () => {
    const state = store.getState();
    const refs = state.chatRecordRefs.byKey;
    return (
      state.epicId === epicId &&
      getOpenEpicRegistry().peek(epicId)?.store === store &&
      sameViewer() &&
      !taskRefusesAccess(state) &&
      isEditableRole(actingPermissionRole(state)) &&
      !readHostCannotTakeWrite(hostId, readLocalHostIdSnapshot) &&
      !isProvisionalRecordRow(state, id) &&
      !state.recordStandIns.pendingChatIds.includes(id) &&
      Object.hasOwn(refs, key) &&
      refs[key].ownerEpoch === epoch &&
      !refs[key].pendingMove &&
      sameCopy(chatRow(state.chatRecords.byId, id)) &&
      sameCopy(chatRow(state.chats.byId, id))
    );
  };
  if (!current()) return null;

  const provesHome = (answer: unknown) => {
    const row = rowsAnswerForIds([id], answer)?.chats.at(0);
    return (
      row?.origin === "own" &&
      row.ownerUserId === owner &&
      row.originHostId === hostId &&
      row.ownerEpoch === epoch &&
      !row.pendingMove &&
      !row.docResident &&
      row.revision > 0
    );
  };

  // Never join a list started before the press. The transport owns the
  // request deadline. End the wait even sooner if the copy goes away.
  const method = "epic.listChatRecords";
  const params = {
    epicId,
    hasDocReplica: false,
    knownRevision: null,
    select: { kind: "ids" as const, ids: [id] },
  };
  const queryKey = [
    ...hostQueryKeys.scope(hostId),
    "operation",
    "rename-home",
    ++sequence,
    method,
    params,
  ];
  const cancel = () => {
    if (!current()) void queryClient.cancelQueries({ queryKey, exact: true });
  };
  const unsubscribe = store.subscribe(cancel);
  const offHost = useSelectionAuthorityStore.subscribe(cancel);
  const offViewer = subscribeViewerGeneration(cancel);
  try {
    const answer = await queryClient.fetchQuery({
      queryKey,
      retry: false,
      gcTime: 0,
      networkMode: "always",
      queryFn: ({ signal }) =>
        client.requestWithSignalRequiringHostMethodVersion(
          method,
          params,
          signal,
          {
            method,
            version: { major: 1, minor: CHAT_RECORD_SELECT_LIST_MINOR },
          },
        ),
    });
    return provesHome(answer) ? current : null;
  } catch {
    return null;
  } finally {
    unsubscribe();
    offHost();
    offViewer();
  }
}
