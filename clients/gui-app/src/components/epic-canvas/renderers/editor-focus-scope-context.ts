import { createContext, use, useEffect, useMemo, useState } from "react";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import {
  createEditorFocusScope,
  type EditorFocusHandover,
  type EditorFocusScope,
} from "./editor-focus-handover";

export const EditorFocusScopeContext = createContext<EditorFocusScope | null>(
  null,
);

export function useEditorFocusAvailable(editable: boolean): boolean {
  const presentation = use(EpicSessionPresentationContext);
  const paneFocused = usePaneFocused();
  const tileSelected = useTabBodySelected();
  return (
    editable &&
    paneFocused &&
    tileSelected &&
    (presentation === null || presentation.kind === "ready")
  );
}

export function useEditorFocusHandover(
  epicId: string,
  viewTabId: string,
  instanceId: string,
  documentId: string,
): EditorFocusHandover {
  const canvasScope = use(EditorFocusScopeContext);
  const [localScope] = useState(createEditorFocusScope);
  useEffect(() => localScope.clear, [localScope]);
  const scope = canvasScope ?? localScope;
  return useMemo(
    () =>
      scope.forTile(
        JSON.stringify([epicId, viewTabId, instanceId, documentId]),
      ),
    [scope, epicId, viewTabId, instanceId, documentId],
  );
}
