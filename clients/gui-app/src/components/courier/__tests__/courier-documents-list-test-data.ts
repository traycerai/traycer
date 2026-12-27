import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type {
  ArtifactProjection,
  DeletedArtifactProjection,
} from "@/stores/epics/open-epic/types";

export const DOCUMENT_TASK_ID = "document-list-task";
export const DOCUMENT_CHAT_ID = "document-list-chat";
export const DOCUMENT_HOST_ID = "document-list-host";

export interface DocumentTaskSession {
  readonly handle: OpenEpicStoreHandle;
  readonly tabId: string;
}

export function openDocumentTask(
  artifacts: ReadonlyArray<ArtifactProjection>,
): DocumentTaskSession {
  warmEpic(DOCUMENT_TASK_ID, [
    chatProjection(DOCUMENT_CHAT_ID, {
      title: "Document bot",
      hostId: DOCUMENT_HOST_ID,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(DOCUMENT_TASK_ID);
  if (handle === null) throw new Error("document task is not warm");
  handleHostIds.set(handle, DOCUMENT_HOST_ID);
  handle.store.setState({
    artifactRecordMode: WHOLE_LIST_MODE,
    artifacts: {
      allIds: artifacts.map((artifact) => artifact.id),
      byId: Object.fromEntries(
        artifacts.map((artifact) => [artifact.id, artifact]),
      ),
    },
  });
  const tabId = useEpicCanvasStore
    .getState()
    .openEpicTab(DOCUMENT_TASK_ID, "Task");
  return { handle, tabId };
}

export function documentArtifact(
  id: string,
  kind: ArtifactProjection["kind"],
  title: string,
): ArtifactProjection {
  return {
    id,
    kind,
    title,
    folderName: id,
    parentId: null,
    artifactRoomId: null,
    createdAt: 1,
    updatedAt: 2,
    status: null,
    createdManually: false,
  };
}

export function addDeletedArtifactRecord(
  session: DocumentTaskSession,
  id: string,
  title: string,
): void {
  const deletedArtifact: DeletedArtifactProjection = {
    id,
    kind: "ticket",
    title,
    deletedAt: "2026-12-17T10:00:00.000Z",
    status: null,
  };
  session.handle.store.setState((state) => ({
    deletedArtifacts: {
      allIds: [...state.deletedArtifacts.allIds, id],
      byId: { ...state.deletedArtifacts.byId, [id]: deletedArtifact },
    },
  }));
}
